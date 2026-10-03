"""把 College Board Question Bank 导出的 PDF（带答案和解析的版本）解析成题目列表。

每道题的结构：
    Question ID: xxxxxxxx
    Assessment | Test | Domain | Skill | Difficulty   (表头 + 一行值)
    Question   → 题干（可能含图表/表格）+ 提问句
    Answer     → A. / B. / C. / D.
    Correct Answer: X
    Rationale  → 解析
"""
import html
import os
import re

import fitz  # PyMuPDF

HEADER_COLS = ["Assessment", "Test", "Domain", "Skill", "Difficulty"]
SECTION_LABELS = {"Question", "Answer", "Rationale"}
LINE_GAP = 14.6       # 正常行距约 14.5pt
PARA_GAP = 20         # 超过这个间距视为新段落
FIG_ZOOM = 2.5
# 官方板块/题型名。导出的 PDF 偶尔大小写不一致（如 "Cross-text Connections"），统一成这里的写法
CANONICAL = {n.lower(): n for n in [
    "Information and Ideas", "Craft and Structure", "Expression of Ideas", "Standard English Conventions",
    "Central Ideas and Details", "Command of Evidence", "Inferences", "Words in Context",
    "Text Structure and Purpose", "Cross-Text Connections", "Rhetorical Synthesis", "Transitions",
    "Boundaries", "Form, Structure, and Sense", "Easy", "Medium", "Hard",
]}


def _page_lines(page):
    """把页面上的 span 按 y 坐标聚成视觉上的行（弯引号等符号是单独字体，会被 fitz 拆成别的 line）。"""
    raw = page.get_text("rawdict", flags=fitz.TEXT_INHIBIT_SPACES | fitz.TEXT_PRESERVE_WHITESPACE)
    spans = []
    for b in raw["blocks"]:
        for l in b.get("lines", []):
            for s in l["spans"]:
                chars = [c for c in s["chars"]]
                if not chars:
                    continue
                spans.append({"bbox": fitz.Rect(s["bbox"]), "chars": chars})
    # 按基线聚类：同一视觉行的 span 的 y 中心差 < 4pt
    spans.sort(key=lambda s: (round((s["bbox"].y0 + s["bbox"].y1) / 2), s["bbox"].x0))
    lines = []
    for s in spans:
        cy = (s["bbox"].y0 + s["bbox"].y1) / 2
        for ln in lines:
            if abs(ln["cy"] - cy) < 4:
                ln["spans"].append(s)
                ln["rect"] |= s["bbox"]
                break
        else:
            lines.append({"cy": cy, "spans": [s], "rect": fitz.Rect(s["bbox"])})
    out = []
    for ln in lines:
        ln["spans"].sort(key=lambda s: s["bbox"].x0)
        chars = []
        for s in ln["spans"]:
            if chars:
                gap = s["bbox"].x0 - chars[-1]["bbox"][2]
                if gap > 2.0 and not chars[-1]["c"].isspace() and not s["chars"][0]["c"].isspace():
                    chars.append({"c": " ", "bbox": (chars[-1]["bbox"][2], 0, s["bbox"].x0, 0)})
            chars.extend(s["chars"])
        text = "".join(c["c"] for c in chars).replace("\xa0", " ")
        if not text.strip():
            continue
        out.append({"page": page.number, "rect": ln["rect"], "chars": chars, "spans": ln["spans"],
                    "text": text.rstrip(), "u": set()})
    out.sort(key=lambda l: (l["rect"].y0, l["rect"].x0))
    return out


def _mark_underlines(lines, drawings):
    """细横线正好在某行文字下方 → 是下划线，把被覆盖的字符记下来。返回没被认作下划线的 drawing。"""
    rest = []
    for d in drawings:
        r = d["rect"]
        hit = False
        if r.height <= 1.6 and r.width > 6:
            for ln in lines:
                if not (0 <= r.y0 - ln["rect"].y1 + 2 <= 5):
                    continue
                idx = [i for i, c in enumerate(ln["chars"])
                       if c["bbox"][0] >= r.x0 - 1.5 and c["bbox"][2] <= r.x1 + 1.5]
                covered = sum(ln["chars"][i]["bbox"][2] - ln["chars"][i]["bbox"][0] for i in idx)
                if idx and covered >= 0.7 * r.width:
                    ln["u"].update(idx)
                    hit = True
                    break
        if not hit:
            rest.append(d)
    return rest


def _mark_bullets(lines, drawings):
    """笔记题（Rhetorical Synthesis）的项目符号是画出来的小实心圆点：在对应行首补上 "• "，不再当成图表。"""
    rest = []
    for d in drawings:
        r = d["rect"]
        if r.width < 5 and r.height < 5 and d.get("fill") is not None and any(it[0] == "c" for it in d["items"]):
            cy = (r.y0 + r.y1) / 2
            ln = next((l for l in lines if l["rect"].y0 - 2 <= cy <= l["rect"].y1 + 2
                       and 0 <= l["rect"].x0 - r.x1 <= 20), None)
            if ln is not None:
                if not ln["text"].lstrip().startswith("•"):
                    ln["chars"] = [{"c": "•", "bbox": tuple(r)}, {"c": " ", "bbox": (r.x1, r.y0, r.x1, r.y1)}] + ln["chars"]
                    ln["text"] = "• " + ln["text"]
                continue
        rest.append(d)
    return rest


def _line_html(ln):
    out, in_u = [], False
    for i, c in enumerate(ln["chars"]):
        if c["c"].isspace():  # 空格两边都有下划线才连起来
            u = (i - 1) in ln["u"] and (i + 1) in ln["u"]
        else:
            u = i in ln["u"]
        if u and not in_u:
            out.append("<u>")
        elif not u and in_u:
            out.append("</u>")
        in_u = u
        out.append(html.escape(c["c"].replace("\xa0", " ")))
    if in_u:
        out.append("</u>")
    return "".join(out).rstrip()


def _first_word_width(ln):
    w = 0
    for c in ln["chars"]:
        if c["c"].isspace() and w:
            break
        w += c["bbox"][2] - c["bbox"][0]
    return w


def _paragraphs(lines, right_margin):
    """行 → 段落（html 字符串列表）。

    另起段：行距变大、项目符号/Text 1/Choice X 开头、缩进变化（引导语 ↔ 缩进的原文）、右对齐的版权行。
    段内：上一行没排满且下一行首词本来放得下 → 刻意换行（诗歌）用 <br>，否则普通折行用空格。
    """
    if not lines:
        return []
    left = min(l["rect"].x0 for l in lines)
    groups, prev = [], None
    for ln in lines:
        t = ln["text"].strip()
        new_para = prev is None
        if prev is not None:
            same_page = prev["page"] == ln["page"]
            gap = ln["rect"].y0 - prev["rect"].y0 if same_page else LINE_GAP
            at_left = lambda l: l["rect"].x0 <= left + 3
            if (gap > PARA_GAP or t.startswith(("•", "Text 1", "Text 2"))
                    or re.match(r"^Choice [A-D] is (the best answer|incorrect)", t)
                    or at_left(prev) != at_left(ln)
                    or ln["rect"].x0 > prev["rect"].x0 + 150):
                new_para = True
        if new_para:
            groups.append([])
        groups[-1].append(ln)
        prev = ln

    paras = []
    for g in groups:
        rm = max(l["rect"].x1 for l in g)  # 本段自己的右边界
        brk = [False] + [g[i - 1]["rect"].x1 + _first_word_width(g[i]) + 6 < rm and g[i - 1]["rect"].x1 < rm - 40
                         for i in range(1, len(g))]
        caps = sum(1 for l in g[1:] if re.match(r"^[\W_]*[A-Z]", l["text"].strip()))
        narrow = rm < 0.75 * right_margin  # 整段都远没排满页宽
        if len(g) >= 3 and (any(brk) or narrow) and (caps >= 0.6 * (len(g) - 1) or rm < 0.6 * right_margin):
            brk = [True] * len(g)  # 诗歌：每行都换行
        elif not (len(g) >= 3 and sum(brk) >= 2):
            brk = [False] * len(g)  # 普通散文：偶发的短行只是长单词折行
        cur = []
        for i, ln in enumerate(g):
            h = _line_html(ln).strip()
            if i:
                cur.append("<br>" if brk[i] and not cur[-1].endswith("-") else " ")
            cur.append(h)
        p = "".join(cur).strip().replace("</u> <u>", " ")  # 跨行的下划线连成一段
        if p:
            paras.append(p)
    return paras


def _plain(h):
    return html.unescape(re.sub(r"<[^>]+>", "", h.replace("<br>", "\n")))


def parse_pdf(path, fig_dir):
    """返回 (questions, skipped)。skipped 是没有答案的题目 ID（只含题目、不含答案的 PDF）。"""
    os.makedirs(fig_dir, exist_ok=True)
    doc = fitz.open(path)
    # 按 "Question ID:" 把页面分组
    groups = []
    for page in doc:
        lines = _page_lines(page)
        if lines and lines[0]["text"].startswith("Question ID:"):
            groups.append([])
        if groups:
            groups[-1].append((page, lines))

    questions, skipped = [], []
    for grp in groups:
        q = _parse_group(doc, grp, fig_dir)
        if q is None:
            continue
        if q.get("answer"):
            questions.append(q)
        else:
            skipped.append(q["id"])
    return questions, skipped


def _parse_group(doc, grp, fig_dir):
    first_page, first_lines = grp[0]
    qid = first_lines[0]["text"].split(":", 1)[1].strip()
    right_margin = max(l["rect"].x1 for _, ls in grp for l in ls)

    # ---- 表头：按列标签的 x 坐标分配值 ----
    lab_line = next(l for l in first_lines if l["text"].startswith("Assessment"))
    q_label = next((l for l in first_lines if l["text"].strip() == "Question"), None)
    if q_label is None:
        return None
    col_x = []
    for name in HEADER_COLS:
        s = next(sp for sp in lab_line["spans"] if "".join(c["c"] for c in sp["chars"]).strip() == name)
        col_x.append(s["bbox"].x0)
    meta = {k: [] for k in HEADER_COLS}
    for ln in first_lines:
        if lab_line["rect"].y1 < ln["rect"].y0 < q_label["rect"].y0:
            for sp in ln["spans"]:
                txt = "".join(c["c"] for c in sp["chars"]).strip()
                if not txt:
                    continue
                col = max(i for i, x in enumerate(col_x) if sp["bbox"].x0 >= x - 3)
                meta[HEADER_COLS[col]].append(txt)
    meta = {k: " ".join(v) for k, v in meta.items()}
    meta = {k: CANONICAL.get(re.sub(r"\s+", " ", v).lower(), v) for k, v in meta.items()}
    if meta.get("Test") == "Math":  # 数学题公式是矢量图形，走截图解析
        from math_parser import parse_math_group
        return parse_math_group(grp, fig_dir, qid, meta, q_label)

    # ---- 下划线 + 图表（只看第一页题干区域里、表头表格以外的 drawing）----
    q_top = q_label["rect"].y1
    ans_label = next((l for l in first_lines if l["text"].strip() == "Answer"), None)
    q_bottom = ans_label["rect"].y0 if ans_label else first_page.rect.height
    drawings = [d for d in first_page.get_drawings() if q_top < d["rect"].y0 and d["rect"].y1 < q_bottom]
    for page, lines in grp:
        ds = drawings if page.number == first_page.number else page.get_drawings()
        rest = _mark_underlines(lines, _mark_bullets(lines, ds))
        if page.number == first_page.number:
            drawings = rest

    fig_rect, fig_lines = None, set()
    if drawings:
        fig_rect = fitz.Rect(drawings[0]["rect"])
        for d in drawings[1:]:
            fig_rect |= d["rect"]
        stem_lines = [l for l in first_lines if q_top < l["rect"].y0 < q_bottom]
        left_margin = min(l["rect"].x0 for l in first_lines)
        changed = True
        while changed:  # 把图内文字、紧贴图的标题/图例并进来
            changed = False
            for i, l in enumerate(stem_lines):
                if i in fig_lines:
                    continue
                r = l["rect"]
                inside = fig_rect.intersects(r)
                indented = r.x0 > left_margin + 12  # 居中的图表标题/图例；正文都从左边距起头
                gap = 45 if indented else 22
                near = (r.y1 > fig_rect.y0 - gap and r.y0 < fig_rect.y1 + gap
                        and (r.width < 0.6 * right_margin or indented))
                if inside or near:
                    fig_lines.add(i)
                    fig_rect |= r
                    changed = True
        fig_lines = {id(stem_lines[i]) for i in fig_lines}
        clip = fitz.Rect(fig_rect.x0 - 6, fig_rect.y0 - 6, fig_rect.x1 + 6, fig_rect.y1 + 6) & first_page.rect
        pix = first_page.get_pixmap(matrix=fitz.Matrix(FIG_ZOOM, FIG_ZOOM), clip=clip)
        pix.save(os.path.join(fig_dir, f"{qid}.png"))

    # ---- 按区段收集行 ----
    sections = {"Question": [], "Answer": [], "Rationale": []}
    correct, cur = None, None
    for page, lines in grp:
        for ln in lines:
            t = ln["text"].strip()
            if t in SECTION_LABELS:
                cur = t
                continue
            m = re.match(r"^Correct Answer:\s*([A-D])", t)
            if m:
                correct, cur = m.group(1), None
                continue
            if cur and id(ln) not in fig_lines:
                sections[cur].append(ln)

    # 题干：图片按位置插入段落之间
    stem_paras = _paragraphs(sections["Question"], right_margin)
    stem = [{"type": "p", "html": p} for p in stem_paras]
    prompt = ""
    if stem:
        prompt = stem.pop()["html"]  # 最后一段是提问句
    if fig_rect is not None:
        before = sum(1 for l in sections["Question"] if l["page"] == first_page.number and l["rect"].y0 < fig_rect.y0)
        # 数一下图前面有多少段
        paras_before = len(_paragraphs(sections["Question"][:before], right_margin)) if before else 0
        stem.insert(min(paras_before, len(stem)), {"type": "img", "src": f"figures/{qid}.png"})

    # 选项
    choices, cur_letter = {}, None
    buf = {}
    for ln in sections["Answer"]:
        t = ln["text"].strip()
        m = re.match(r"^([A-D])\.\s", t)
        expected = "ABCD"[len(buf)] if len(buf) < 4 else None
        if m and m.group(1) == expected:
            cur_letter = m.group(1)
            buf[cur_letter] = [ln]
        elif (cur_letter and expected and buf[cur_letter][0]["rect"].x0 + 25 < ln["rect"].x0
              and not re.match(r"^[A-D]\.", t)):
            # 导出 bug：个别题的最后一个选项丢了 "D." 标号，被排成上一项下面缩进的小圆点子项
            cur_letter = expected
            buf[cur_letter] = [ln]
        elif cur_letter:
            buf[cur_letter].append(ln)
    for k, ls in buf.items():
        h = " ".join(_line_html(l).strip() for l in ls)
        choices[k] = re.sub(r"^[A-D]\.\s*", "", h).strip()

    rationale = _paragraphs(sections["Rationale"], right_margin)

    return {
        "id": qid,
        "test": meta["Test"],
        "domain": meta["Domain"],
        "skill": meta["Skill"],
        "difficulty": meta["Difficulty"],
        "stem": stem,
        "prompt": prompt,
        "choices": choices,
        "answer": correct,
        "rationale": rationale,
    }


if __name__ == "__main__":
    import json
    import sys
    sys.stdout.reconfigure(encoding="utf-8")
    qs, sk = parse_pdf(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "figures_test")
    print(json.dumps(qs, ensure_ascii=False, indent=1))
    print("parsed", len(qs), "skipped", len(sk), file=sys.stderr)
