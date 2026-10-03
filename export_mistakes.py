"""把做错过的题整理成一个独立的 HTML 文件（图片内嵌），方便直接发给老师。

    python export_mistakes.py [输出路径]

默认输出到桌面：SAT错题整理_YYYYMMDD.html
"""
import base64
import collections
import html
import json
import os
import re
import sys
import time

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")

DOMAINS = [
    ("Craft and Structure", "写作技巧与结构", ["Words in Context", "Text Structure and Purpose", "Cross-Text Connections"]),
    ("Information and Ideas", "信息与观点", ["Central Ideas and Details", "Command of Evidence", "Inferences"]),
    ("Standard English Conventions", "标准英语规范", ["Boundaries", "Form, Structure, and Sense"]),
    ("Expression of Ideas", "观点表达", ["Transitions", "Rhetorical Synthesis"]),
]
DOMAIN_CN = {d: cn for d, cn, _ in DOMAINS}
SKILL_ORDER = [s for _, _, ss in DOMAINS for s in ss]
DIFFS = ["Easy", "Medium", "Hard"]
DIFF_CN = {"Easy": "简单", "Medium": "中等", "Hard": "困难"}
esc = html.escape


def words(h):
    return len(re.sub(r"<[^>]+>", " ", h).split())


def target_sec(q):
    """和网站一致的建议用时：25 秒 + 0.37 秒/词 + 图表 10 秒，取整到 5 秒，40–150 秒。"""
    w = sum(words(b["html"]) for b in q["stem"] if b["type"] == "p") + words(q["prompt"]) \
        + sum(words(c) for c in q["choices"].values())
    t = 25 + 0.37 * w + (10 if any(b["type"] == "img" for b in q["stem"]) else 0)
    return min(150, max(40, round(t / 5) * 5))


def fmt_sec(s):
    return f"{s // 60}:{s % 60:02d}"


def fmt_ts(ts):
    t = time.localtime(ts)
    return f"{t.tm_mon}/{t.tm_mday} {t.tm_hour:02d}:{t.tm_min:02d}"


def split_rationale(paras):
    seg, cur = {"intro": []}, "intro"
    for p in paras:
        for part in re.split(r"(?=Choice [A-D] is (?:the best answer|incorrect))", p):
            m = re.match(r"^Choice ([A-D]) is", part)
            if m:
                cur = m.group(1)
            if part.strip():
                seg.setdefault(cur, []).append(part.strip())
    return seg


def fig_data_uri(src):
    path = os.path.join(DATA, src)  # src 形如 figures/xxxx.png
    with open(path, "rb") as f:
        return "data:image/png;base64," + base64.b64encode(f.read()).decode()


def main(out_path, keep=None, title="SAT 读写 · 错题整理"):
    """keep(attempt, question) -> bool：只用满足条件的作答记录（例如只要今天的某个板块）。"""
    bank = json.load(open(os.path.join(DATA, "bank.json"), encoding="utf-8"))["questions"]
    hist = json.load(open(os.path.join(DATA, "history.json"), encoding="utf-8"))
    # 目前只支持读写题（数学题是截图，独立文件里需要另行内嵌图片）
    attempts = [a for a in hist["attempts"] if a["qid"] in bank and bank[a["qid"]].get("test") != "Math"
                and (keep is None or keep(a, bank[a["qid"]]))]

    by_q = collections.defaultdict(list)
    for a in attempts:
        by_q[a["qid"]].append(a)
    first = {qid: L[0] for qid, L in by_q.items()}

    # ---------- 总览统计（首做） ----------
    cell = collections.defaultdict(lambda: [0, 0])
    for qid, a in first.items():
        q = bank[qid]
        for key in [(q["domain"], q["difficulty"]), (q["domain"], "ALL"), ("ALL", q["difficulty"]), ("ALL", "ALL")]:
            cell[key][1] += 1
            cell[key][0] += a["correct"]

    def pct_cell(key):
        c, n = cell[key]
        if not n:
            return '<td class="n muted">—</td>'
        p = round(100 * c / n)
        cls = "good" if p >= 85 else "mid" if p >= 65 else "bad"
        return f'<td class="n {cls}"><b>{p}%</b><small>{c}/{n}</small></td>'

    rows = "".join(
        f"<tr><th>{esc(d)}<small>{cn}</small></th>{''.join(pct_cell((d, f)) for f in DIFFS)}{pct_cell((d, 'ALL'))}</tr>"
        for d, cn, _ in DOMAINS)
    rows += f"<tr class='total'><th>合计</th>{''.join(pct_cell(('ALL', f)) for f in DIFFS)}{pct_cell(('ALL', 'ALL'))}</tr>"

    # 错题集合：做错过至少一次
    wrong_ids = [qid for qid, L in by_q.items() if any(not a["correct"] for a in L)]
    still = {qid for qid in wrong_ids if not by_q[qid][-1]["correct"]}
    order = {d: i for i, (d, _, _) in enumerate(DOMAINS)}
    wrong_ids.sort(key=lambda qid: (order.get(bank[qid]["domain"], 9),
                                    SKILL_ORDER.index(bank[qid]["skill"]) if bank[qid]["skill"] in SKILL_ORDER else 99,
                                    DIFFS.index(bank[qid]["difficulty"]) if bank[qid]["difficulty"] in DIFFS else 1))

    # 错题按题型统计
    by_skill = collections.Counter(bank[q]["skill"] for q in wrong_ids)
    skill_rows = "".join(
        f"<tr><td>{esc(s)}</td><td class='n'>{by_skill[s]}</td>"
        f"<td class='n'>{sum(1 for q in wrong_ids if bank[q]['skill'] == s and q in still)}</td></tr>"
        for s in sorted(by_skill, key=lambda s: -by_skill[s]))

    # 难题用时：首做对 vs 错
    def median(xs):
        xs = sorted(xs)
        return xs[len(xs) // 2] if xs else 0
    hard_first = [(a, bank[q]) for q, a in first.items() if bank[q]["difficulty"] == "Hard"]
    r_right = median([a["seconds"] / target_sec(q) for a, q in hard_first if a["correct"]])
    r_wrong = median([a["seconds"] / target_sec(q) for a, q in hard_first if not a["correct"]])

    span = f"{fmt_ts(attempts[0]['ts']).split()[0]} – {fmt_ts(attempts[-1]['ts']).split()[0]}" if attempts else ""

    # ---------- 每道错题 ----------
    cards = []
    for i, qid in enumerate(wrong_ids, 1):
        q, L = bank[qid], by_q[qid]
        tgt = target_sec(q)
        chosen_wrong = {a["choice"] for a in L if not a["correct"]}
        status = "still" if qid in still else "fixed"
        stem = "".join(
            f'<img src="{fig_data_uri(b["src"])}" alt="figure">' if b["type"] == "img" else f"<p>{b['html']}</p>"
            for b in q["stem"])
        choices = "".join(
            f'<li class="{"right" if L_ == q["answer"] else "wrong" if L_ in chosen_wrong else ""}">'
            f'<span class="L">{L_}</span><span class="T">{q["choices"][L_]}</span>'
            f'{"<em>正确答案</em>" if L_ == q["answer"] else "<em>学生选过</em>" if L_ in chosen_wrong else ""}</li>'
            for L_ in "ABCD" if L_ in q["choices"])
        hist_line = " → ".join(
            f'<span class="{"ok" if a["correct"] else "no"}">{fmt_ts(a["ts"])} 选 {a["choice"]} {"✓" if a["correct"] else "✗"}'
            f'<small>（{fmt_sec(a["seconds"])} / 建议 {fmt_sec(tgt)}）</small></span>' for a in L)
        seg = split_rationale(q["rationale"])
        expl = ""
        if seg.get("intro"):
            expl += f'<div class="ex"><b>解析</b>{" ".join(seg["intro"])}</div>'
        if q["answer"] in seg:
            expl += f'<div class="ex best"><b>为什么选 {q["answer"]}</b>{" ".join(seg[q["answer"]])}</div>'
        for c in sorted(chosen_wrong):
            if c in seg:
                expl += f'<div class="ex mine"><b>学生选的 {c} 为什么错</b>{" ".join(seg[c])}</div>'
        others = [c for c in "ABCD" if c != q["answer"] and c not in chosen_wrong and c in seg]
        for c in others:
            expl += f'<div class="ex"><b>选项 {c}</b>{" ".join(seg[c])}</div>'
        cards.append(f"""
<article class="q" data-domain="{esc(q['domain'])}" data-diff="{esc(q['difficulty'])}" data-status="{status}">
  <header>
    <span class="num">{i}</span>
    <span class="tag">{esc(DOMAIN_CN.get(q['domain'], q['domain']))}</span>
    <span class="tag">{esc(q['skill'])}</span>
    <span class="tag d-{esc(q['difficulty'])}">{esc(q['difficulty'])}</span>
    <code>{esc(qid)}</code>
    <span class="st {status}">{"仍错" if status == "still" else "重做已改对"}</span>
  </header>
  <div class="hist">作答记录：{hist_line}</div>
  <div class="body">
    <div class="passage">{stem}</div>
    <div class="ans">
      <p class="prompt">{q['prompt']}</p>
      <ol class="choices">{choices}</ol>
    </div>
  </div>
  <details class="rat"><summary>官方解析</summary>{expl}</details>
  <div class="note">老师批注：</div>
</article>""")

    n_wrong, n_still = len(wrong_ids), len(still)
    obs_html = f"""<section class="card">
  <h2>从记录里看到的情况</h2>
  <ul class="obs">
    <li>主要差距在 <b>Hard</b>：首做正确率 {pct_txt(cell[('ALL', 'Hard')])}，Easy {pct_txt(cell[('ALL', 'Easy')])}、Medium {pct_txt(cell[('ALL', 'Medium')])}。</li>
    <li>Hard 题用时：答对的题中位数用时是建议用时的 <b>{round(r_right * 100)}%</b>，答错的只有 <b>{round(r_wrong * 100)}%</b>——做错的难题往往是答得偏快。</li>
    <li>Words in Context 的难题错误多为<b>不认识正确选项的词</b>（学生另有单词本在积累）。</li>
    <li>阅读类难题（中心思想 / 推断 / 结构 / 双文本）的错误选项，官方解析最常见的理由是"原文没有这么说"，即<b>过度推断</b>。</li>
    <li>建议用时是按题目字数估算的（整场平均约 71 秒/题），不是官方数字。</li>
  </ul>
</section>""" if keep is None else ""
    all_c, all_n = cell[("ALL", "ALL")]
    doc = f"""<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
<style>
:root {{ --ink:#1d2230; --muted:#6b7080; --line:#e2e0d8; --bg:#f6f5f1; --panel:#fff; --accent:#2b4acb; --accent-soft:#e7ecfc;
  --ok:#17804a; --ok-soft:#e3f4ea; --bad:#c0392b; --bad-soft:#fbe7e4; --warn:#b7791f; --warn-soft:#fcf1dc;
  --serif:Georgia,"Times New Roman","Songti SC",serif; --sans:"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:var(--bg); color:var(--ink); font:15px/1.55 var(--sans); }}
main {{ max-width:1100px; margin:0 auto; padding:28px 16px 60px; }}
h1 {{ font-size:24px; margin:0 0 4px; }} h2 {{ font-size:17px; margin:0 0 12px; }}
.muted {{ color:var(--muted); }}
.card {{ background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:18px 20px; margin:16px 0; }}
.kpis {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:10px; }}
.kpi {{ border:1px solid var(--line); border-radius:10px; padding:10px 14px; }}
.kpi .v {{ font-size:24px; font-weight:700; font-variant-numeric:tabular-nums; }} .kpi .k {{ font-size:12px; color:var(--muted); }}
table {{ width:100%; border-collapse:collapse; font-size:14px; }}
th, td {{ padding:8px 10px; border-bottom:1px solid var(--line); text-align:left; }}
th small, td small {{ display:block; font-weight:400; color:var(--muted); font-size:11px; }}
thead th {{ font-size:12px; color:var(--muted); }}
td.n {{ text-align:center; font-variant-numeric:tabular-nums; }}
td.good b {{ color:var(--ok); }} td.mid b {{ color:var(--warn); }} td.bad b {{ color:var(--bad); }}
tr.total th, tr.total td {{ border-top:2px solid var(--line); }}
.two {{ display:grid; grid-template-columns:1.4fr 1fr; gap:16px; }}
ul.obs {{ margin:0; padding-left:20px; }} ul.obs li {{ margin:4px 0; }}
.filters {{ position:sticky; top:0; z-index:5; background:var(--bg); padding:10px 0; display:flex; gap:8px; flex-wrap:wrap; align-items:center; }}
.filters select {{ padding:6px 10px; border:1px solid var(--line); border-radius:8px; background:var(--panel); font:inherit; }}
.filters button {{ padding:6px 12px; border:1px solid var(--line); border-radius:8px; background:var(--panel); font:inherit; cursor:pointer; }}
#count {{ margin-left:auto; color:var(--muted); font-size:13px; }}
article.q {{ background:var(--panel); border:1px solid var(--line); border-radius:12px; margin:14px 0; overflow:hidden; }}
article.q header {{ display:flex; gap:6px; align-items:center; flex-wrap:wrap; padding:10px 16px; border-bottom:1px solid var(--line); }}
.num {{ font-weight:700; color:var(--muted); margin-right:4px; }}
.tag {{ font-size:12px; padding:2px 9px; border-radius:99px; background:var(--accent-soft); color:var(--accent); }}
.d-Easy {{ background:var(--ok-soft); color:var(--ok); }} .d-Medium {{ background:var(--warn-soft); color:var(--warn); }} .d-Hard {{ background:var(--bad-soft); color:var(--bad); }}
code {{ font-size:12px; color:var(--muted); }}
.st {{ margin-left:auto; font-size:12px; font-weight:600; padding:2px 10px; border-radius:6px; }}
.st.still {{ background:var(--bad-soft); color:var(--bad); }} .st.fixed {{ background:var(--ok-soft); color:var(--ok); }}
.hist {{ font-size:12.5px; padding:6px 16px; color:var(--muted); border-bottom:1px solid var(--line); }}
.hist .ok {{ color:var(--ok); }} .hist .no {{ color:var(--bad); }} .hist small {{ display:inline; color:var(--muted); }}
.body {{ display:grid; grid-template-columns:1fr 1fr; }}
.passage {{ padding:16px 20px; border-right:1px solid var(--line); font:16px/1.7 var(--serif); }}
.passage p {{ margin:0 0 10px; }} .passage img {{ max-width:100%; display:block; margin:0 auto 12px; }}
.ans {{ padding:16px 20px; }}
.prompt {{ font:16px/1.6 var(--serif); margin:0 0 12px; }}
ol.choices {{ list-style:none; margin:0; padding:0; display:grid; gap:8px; }}
ol.choices li {{ display:flex; gap:10px; align-items:flex-start; border:1.5px solid var(--line); border-radius:9px; padding:8px 12px; font:15px/1.5 var(--serif); }}
ol.choices .L {{ flex:none; width:24px; height:24px; border-radius:50%; border:1.5px solid currentColor; display:grid; place-items:center; font:600 12px var(--sans); }}
ol.choices .T {{ flex:1; }}
ol.choices em {{ flex:none; font:600 11px var(--sans); font-style:normal; align-self:center; }}
ol.choices li.right {{ border-color:var(--ok); background:var(--ok-soft); }} ol.choices li.right .L {{ background:var(--ok); border-color:var(--ok); color:#fff; }} ol.choices li.right em {{ color:var(--ok); }}
ol.choices li.wrong {{ border-color:var(--bad); background:var(--bad-soft); }} ol.choices li.wrong .L {{ background:var(--bad); border-color:var(--bad); color:#fff; }} ol.choices li.wrong em {{ color:var(--bad); }}
details.rat {{ border-top:1px solid var(--line); padding:8px 16px; }}
details.rat summary {{ cursor:pointer; color:var(--accent); font-size:13px; font-weight:600; }}
.ex {{ font:14.5px/1.65 var(--serif); padding:8px 12px; border-left:3px solid var(--line); border-radius:6px; margin:8px 0; }}
.ex b {{ display:block; font:600 12px var(--sans); color:var(--muted); margin-bottom:2px; }}
.ex.best {{ border-left-color:var(--ok); background:var(--ok-soft); }} .ex.mine {{ border-left-color:var(--bad); background:var(--bad-soft); }}
.note {{ display:none; }}
@media (max-width:760px) {{ .body, .two {{ grid-template-columns:1fr; }} .passage {{ border-right:0; border-bottom:1px solid var(--line); }} }}
@media print {{
  * {{ -webkit-print-color-adjust:exact; print-color-adjust:exact; }}
  body {{ background:#fff; font-size:12px; }} main {{ padding:0; max-width:none; }}
  .filters {{ display:none; }}
  /* 一道题允许跨页（否则长题整题挪页，留下大片空白）；只保证题头、题干+选项、每段解析不被拆开 */
  .card, article.q {{ border-color:#bbb; margin:10px 0; }}
  .card {{ padding:12px 14px; break-inside:avoid; }}
  .two {{ grid-template-columns:1.3fr 1fr; gap:10px; }}
  .kpis {{ grid-template-columns:repeat(5,1fr); }} .kpi .v {{ font-size:18px; }}
  th, td {{ padding:4px 8px; }}
  article.q header, .hist {{ break-after:avoid; padding-top:6px; padding-bottom:6px; }}
  .body {{ break-inside:avoid; }}
  .passage img {{ max-height:85mm; width:auto; max-width:100%; }}  /* 图表别撑满一页，否则整题被挤到下一页 */
  .passage, .ans {{ padding:10px 14px; font-size:13px; }}
  .prompt, ol.choices li {{ font-size:13px; }} ol.choices {{ gap:5px; }} ol.choices li {{ padding:5px 10px; }}
  .ex {{ break-inside:avoid; font-size:12px; padding:5px 10px; margin:5px 0; }}
  details.rat {{ padding:4px 14px; }}
  article.q[hidden] {{ display:none; }}
  details.rat summary {{ display:none; }}
  .note {{ display:block; border-top:1px dashed #bbb; padding:4px 14px 28px; font-size:10px; color:#888; break-before:avoid; }}
}}
</style></head>
<body><main>
<h1>{esc(title)}</h1>
<div class="muted">学生练习记录 {span} · 生成于 {time.strftime('%Y-%m-%d %H:%M')} · 题目与官方解析来自 College Board SAT Suite Question Bank</div>

<section class="card">
  <div class="kpis">
    <div class="kpi"><div class="k">做过的题（首做）</div><div class="v">{all_n}</div></div>
    <div class="kpi"><div class="k">首做正确率</div><div class="v">{round(100 * all_c / all_n) if all_n else 0}%</div></div>
    <div class="kpi"><div class="k">做错过的题</div><div class="v">{n_wrong}</div></div>
    <div class="kpi"><div class="k">仍然错（最近一次还错）</div><div class="v" style="color:var(--bad)">{n_still}</div></div>
    <div class="kpi"><div class="k">重做已改对</div><div class="v" style="color:var(--ok)">{n_wrong - n_still}</div></div>
  </div>
</section>

<section class="two">
  <div class="card">
    <h2>首做正确率：板块 × 难度</h2>
    <table><thead><tr><th>板块</th><th>Easy</th><th>Medium</th><th>Hard</th><th>整体</th></tr></thead><tbody>{rows}</tbody></table>
  </div>
  <div class="card">
    <h2>错题按题型</h2>
    <table><thead><tr><th>题型</th><th>做错过</th><th>仍错</th></tr></thead><tbody>{skill_rows}</tbody></table>
  </div>
</section>

{obs_html}

<div class="filters">
  <select id="f-domain"><option value="">全部板块</option>{''.join(f'<option value="{esc(d)}">{esc(d)}（{cn}）</option>' for d, cn, _ in DOMAINS)}</select>
  <select id="f-diff"><option value="">全部难度</option>{''.join(f'<option>{f}</option>' for f in DIFFS)}</select>
  <select id="f-status"><option value="">全部</option><option value="still">只看仍错</option><option value="fixed">只看已改对</option></select>
  <button id="expand">展开全部解析</button>
  <button onclick="window.print()">打印</button>
  <span id="count"></span>
</div>

{''.join(cards)}
</main>
<script>
const qs = [...document.querySelectorAll("article.q")];
function apply() {{
  const d = document.getElementById("f-domain").value, f = document.getElementById("f-diff").value, s = document.getElementById("f-status").value;
  let n = 0;
  for (const q of qs) {{
    const show = (!d || q.dataset.domain === d) && (!f || q.dataset.diff === f) && (!s || q.dataset.status === s);
    q.hidden = !show; if (show) n++;
  }}
  document.getElementById("count").textContent = `显示 ${{n}} / ${{qs.length}} 题`;
}}
["f-domain", "f-diff", "f-status"].forEach((id) => document.getElementById(id).onchange = apply);
document.getElementById("expand").onclick = (e) => {{
  const all = document.querySelectorAll("details.rat"), open = ![...all].every((x) => x.open);
  all.forEach((x) => x.open = open); e.target.textContent = open ? "收起全部解析" : "展开全部解析";
}};
// 打印时自动展开全部解析，打印完恢复原状
let openBefore = null;  // 只在第一次 beforeprint 记录原状（有的浏览器会触发多次）
window.addEventListener("beforeprint", () => {{
  const all = [...document.querySelectorAll("details.rat")];
  if (!openBefore) openBefore = all.map((x) => x.open);
  all.forEach((x) => x.open = true);
}});
window.addEventListener("afterprint", () => {{
  if (!openBefore) return;
  document.querySelectorAll("details.rat").forEach((x, i) => x.open = openBefore[i]);
  openBefore = null;
}});
apply();
</script>
</body></html>"""
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(doc)
    return n_wrong, n_still


def pct_txt(c_n):
    c, n = c_n
    return f"{round(100 * c / n)}%（{c}/{n}）" if n else "—"


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.expanduser("~"), "Desktop", f"SAT错题整理_{time.strftime('%Y%m%d')}.html")
    n, s = main(out)
    print(f"已生成 {out}：{n} 道错题（仍错 {s}），{os.path.getsize(out) // 1024} KB")
