"""数学题解析。

College Board 导出的数学 PDF 里，公式和数字是 MathJax 转出来的矢量路径，不是文字，
所以题干、选项、解析都按区域截成图片：用文字标签（Question / Answer / A. B. C. D. /
Correct Answer / Rationale）定位区域，把区域内的文字、矢量图形、图片合起来求紧凑边界后渲染。

题型：
    mc  — 四选一（choices = {A: '<img …>', …}，answer = 'B'）
    spr — 学生填空（choices = {}，answers = ['0.25', '1/4']，answer = answers[0]）
"""
import os
import re

import fitz

ZOOM = 2.2
SHOW = 1.6 / ZOOM  # 显示宽度 = 像素宽 × SHOW：PDF 里 9pt 的字显示成约 14px，和网站正文协调
PAD = 3


def _elements(page, cache):
    """页面上所有可见元素的矩形：文字 span、矢量路径、图片。"""
    if page.number not in cache:
        rects = []
        for b in page.get_text("dict")["blocks"]:
            for l in b.get("lines", []):
                for s in l["spans"]:
                    if s["text"].strip():
                        rects.append(fitz.Rect(s["bbox"]))
        rects += [fitz.Rect(d["rect"]) for d in page.get_drawings()]
        rects += [fitz.Rect(i["bbox"]) for i in page.get_image_info()]
        cache[page.number] = [r for r in rects if not r.is_empty or r.width or r.height]
    return cache[page.number]


def _crop(page, y0, y1, cache, x_min=None, extra=()):
    """区域 [y0, y1) 内（按元素中心判断）所有元素的并集；x_min 用来去掉选项前面的 "A." 标号。"""
    box = None
    for r in extra:
        box = fitz.Rect(r) if box is None else box | r
    for r in _elements(page, cache):
        cy = (r.y0 + r.y1) / 2
        if not (y0 <= cy < y1):
            continue
        if x_min is not None and (r.x0 + r.x1) / 2 < x_min:
            continue
        box = fitz.Rect(r) if box is None else box | r
    if box is None or box.width < 1 or box.height < 1:
        return None
    x0 = box.x0 - PAD
    if x_min is not None:  # 选项是纯文字时（"A. I and II"）整行是一个 span，左边界要切在点号后面
        x0 = max(x0, x_min)
    return fitz.Rect(x0, box.y0 - PAD, box.x1 + PAD, box.y1 + PAD) & page.rect


def _numeric_tokens(text):
    """"3/2 and 1.5" / ".5, 1/2" → ['3/2', '1.5']，只保留数字写法。"""
    toks = re.split(r",\s*(?:and\s+)?|\s+and\s+|\s+or\s+", text)
    toks = [t.strip().rstrip(".") for t in toks]
    return [t for t in toks if re.fullmatch(r"-?\d*\.?\d+(?:/\d+)?", t)]


def _save(page, clip, path):
    pix = page.get_pixmap(matrix=fitz.Matrix(ZOOM, ZOOM), clip=clip, alpha=False)
    pix.save(path)
    return round(pix.width * SHOW)


def parse_math_group(grp, fig_dir, qid, meta, q_label):
    """grp: [(page, lines)]，lines 来自 pdf_parser._page_lines。"""
    cache = {}
    # 把整组的行按 (页序号, y) 排成一条流，找出各个标签
    flow = []
    for pi, (page, lines) in enumerate(grp):
        for ln in lines:
            flow.append((pi, ln))
    marks = []  # (kind, pi, ln)
    seen_q = False
    for pi, ln in flow:
        t = ln["text"].strip()
        if ln is q_label:
            marks.append(("question", pi, ln)); seen_q = True
        elif not seen_q:
            continue
        elif t == "Answer":
            marks.append(("answer", pi, ln))
        elif re.match(r"^[A-D]\.(\s|$)", t) and not any(m[0] in ("correct", "rationale") for m in marks):
            marks.append(("choice:" + t[0], pi, ln))
        elif t.startswith("Correct Answer:"):
            marks.append(("correct", pi, ln))
        elif t == "Rationale":
            marks.append(("rationale", pi, ln))

    kinds = [m[0] for m in marks]
    if "rationale" not in kinds:
        return None
    choice_marks = [m for m in marks if m[0].startswith("choice:")]
    if "correct" in kinds:
        correct_ln = next(m[2] for m in marks if m[0] == "correct")
        key = correct_ln["text"].split(":", 1)[1].strip()
    else:
        # 早期格式没有 "Correct Answer:" 行：选择题看 "Choice X is correct"，
        # 填空题看解析末尾 "Note that 3/2 and 1.5 are examples of ways to enter a correct answer."
        ri = kinds.index("rationale")
        rat_text = " ".join(ln["text"] for pi, ln in flow
                            if (pi, ln["rect"].y0) > (marks[ri][1], marks[ri][2]["rect"].y0))
        rat_text = " ".join(rat_text.split())
        m = re.search(r"Choice ([A-D]) is (?:correct|the best answer)", rat_text)
        n = re.search(r"Note that (.+?) (?:is an example|are examples|is the only|are both|is a correct)", rat_text)
        if len(choice_marks) == 4 and m:
            key = m.group(1)
        elif n and _numeric_tokens(n.group(1)):
            key = ", ".join(_numeric_tokens(n.group(1)))
        elif re.search(r"The correct answer is (-?\d*\.?\d+(?:/\d+)?)(?![\d/])", rat_text) and len(choice_marks) != 4:
            key = re.search(r"The correct answer is (-?\d*\.?\d+(?:/\d+)?)(?![\d/])", rat_text).group(1)
        else:
            return None
    fmt = "mc" if re.fullmatch(r"[A-D]", key) and len(choice_marks) == 4 else "spr"

    def span(i_start, i_end, x_min=None, top_from_label_bottom=True, extra=()):
        """从 marks[i_start] 到 marks[i_end]（不含）之间的内容，可能跨页 → 每页一个裁剪框。"""
        ps, ls = marks[i_start][1], marks[i_start][2]
        if i_end < len(marks):
            pe, le = marks[i_end][1], marks[i_end][2]
            end_y = le["rect"].y0 - 1
        else:
            pe, end_y = len(grp) - 1, None
        clips = []
        for pi in range(ps, pe + 1):
            page = grp[pi][0]
            y0 = (ls["rect"].y1 if top_from_label_bottom else ls["rect"].y0 - 1) if pi == ps else 0
            y1 = end_y if (pi == pe and end_y is not None) else page.rect.height
            c = _crop(page, y0, y1, cache, x_min=x_min if pi == ps else None, extra=extra if pi == ps else ())
            if c is not None:
                clips.append((page, c))
        return clips

    def save_all(clips, stem_name):
        out = []
        for k, (page, clip) in enumerate(clips):
            name = f"m_{qid}_{stem_name}{k}.png"
            w = _save(page, clip, os.path.join(fig_dir, name))
            out.append((f"figures/{name}", w))
        return out

    idx = {m[0]: i for i, m in enumerate(marks)}
    # 题干：Question 之后到 Answer（选择题）或 Correct Answer（填空题）之前
    # 题干结束于第一个后续标签（Answer / Correct Answer / Rationale）
    stem_end = next(i for i, m in enumerate(marks) if i > idx["question"] and m[0] in ("answer", "correct", "rationale"))
    stem_imgs = save_all(span(idx["question"], stem_end), "stem")
    if not stem_imgs:
        return None

    choices = {}
    if fmt == "mc":
        for L in "ABCD":
            i = idx["choice:" + L]
            lab = marks[i][2]
            dot = next((c for c in lab["chars"] if c["c"] == "."), None)
            x_min = (dot["bbox"][2] + 0.5) if dot else lab["rect"].x0 + 12
            # 选项本身是文字时（"C. 2"），"2" 和 "C." 在同一个 span 里，单独把点号后面的字符框进来
            after = [fitz.Rect(c["bbox"]) for c in lab["chars"] if dot and c["bbox"][0] >= dot["bbox"][2] and not c["c"].isspace()]
            clips = span(i, i + 1, x_min=x_min, top_from_label_bottom=False, extra=after)
            imgs = save_all(clips, f"choice{L}_")
            if not imgs:
                return None
            choices[L] = "".join(f'<img class="mimg" src="/{s}" style="width:{w}px" alt="{L}">' for s, w in imgs)

    rat_imgs = save_all(span(idx["rationale"], len(marks)), "rat")
    answers = [a.strip().replace("−", "-").replace("–", "-") for a in key.split(",") if a.strip()]
    return {
        "id": qid,
        "test": "Math",
        "domain": meta["Domain"],
        "skill": meta["Skill"],
        "difficulty": meta["Difficulty"],
        "format": fmt,
        "stem": [{"type": "img", "src": s, "w": w} for s, w in stem_imgs],
        "prompt": "",
        "choices": choices,
        "answer": answers[0] if fmt == "spr" else key,
        "answers": answers if fmt == "spr" else [key],
        "rationale": [f'<img class="mimg" src="/{s}" style="width:{w}px" alt="rationale">' for s, w in rat_imgs],
    }
