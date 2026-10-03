"""整理数学填空题（SPR）需要输入的答案 → 数学填空题答案.md（项目目录下）。

    python export_math_answers.py
"""
import collections
import json
import os
import re
import time

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(ROOT, "数学填空题答案.md")

DOMAINS = [
    ("Algebra", "代数"),
    ("Advanced Math", "高级数学"),
    ("Problem-Solving and Data Analysis", "解题与数据分析"),
    ("Geometry and Trigonometry", "几何与三角"),
]


def kind(a):
    return "分数" if "/" in a else "小数" if "." in a else "整数"


# 输入框没有「正数 5 位 / 负数 6 位」那种硬上限 —— 按那个筛会把
# -1000/99999 这种完全可能出现的正确答案误判成填不进去。只留一个很宽松的
# 上限，纯粹用来发现异常长的脏数据。
MAX_LEN = 10


def too_long(a):
    return len(a) > MAX_LEN


def main():
    bank = json.load(open(os.path.join(ROOT, "data", "bank.json"), encoding="utf-8"))["questions"]
    spr = [q for q in bank.values() if q.get("test") == "Math" and q.get("format") == "spr"]

    forms = collections.Counter()
    for q in spr:
        neg = any(a.startswith("-") for a in q["answers"])
        forms[("负数" if neg else "正数", " / ".join(sorted({kind(a) for a in q["answers"]})))] += 1
    multi = sum(len(q["answers"]) > 1 for q in spr)
    nonnum = [a for q in spr for a in q["answers"] if not re.fullmatch(r"-?\d*\.?\d+(?:/\d+)?", a)]
    long_n = sum(too_long(a) for q in spr for a in q["answers"])
    all_forms = [a for q in spr for a in q["answers"]]
    charset = "".join(sorted(set("".join(all_forms))))
    longest = max(all_forms, key=len)

    L = ["# SAT 数学 · 填空题需要输入的答案\n"]
    L.append(f"> 题库里共 **{len(spr)} 道填空题**（student-produced response），生成于 {time.strftime('%Y-%m-%d %H:%M')}。\n")
    L.append("## 输入的都是什么\n")
    L.append(f"- **全部是数字**：没有 x、y、z，没有公式、单位或文字（不是数字的答案：{len(nonnum)} 个）。")
    L.append(f"- **没有任何特殊数学符号**：用到的字符只有 `{charset}` —— "
             "没有次幂、根号、log、π、科学计数法这些填不进输入框的东西。")
    L.append("- 只有三种写法：**整数**（`403`、`-12`）、**小数**（`.75`、`16.25`）、**分数**（`7/2`、`-14/15`）。")
    L.append(f"- **{multi} 道题有多种写法都算对**（例如 `.5` 或 `1/2`），填其中一种即可。")
    L.append(f"- 最长的写法是 `{longest}`（{len(longest)} 个字符）。")
    if long_n:
        L.append(f"- ⚠ 标记的写法超过了 {MAX_LEN} 个字符，长得可疑，建议人工核对一下是不是脏数据。")
    L.append("\n| 答案形式 | 题数 |\n|---|---|")
    for (sign, k), n in forms.most_common():
        L.append(f"| {sign} · {k} | {n} |")
    L.append("\n**输入规则**：填这个数本身，**不要为了凑短改写它** —— `45.125`、`-1000/99999` 这种长答案照填。"
             "除不尽的小数在第 4 位截断或四舍五入都算对（2/3 → `2/3`、`.6666`、`.6667`）；"
             "带分数 3½ 要写成 `7/2` 或 `3.5`；不能输入 `%` `,` `$`。\n")

    L.append("## 每道题的答案\n")
    for dom, cn in DOMAINS:
        qs = [q for q in spr if q["domain"] == dom]
        if not qs:
            continue
        L.append(f"### {dom}（{cn}）· {len(qs)} 道\n")
        L.append("| # | 题号 | 题型 | 难度 | 输入 |\n|---|---|---|---|---|")
        for i, q in enumerate(sorted(qs, key=lambda q: q["skill"]), 1):
            ans = " 或 ".join(f"`{a}`" + (" ⚠" if too_long(a) else "") for a in q["answers"])
            L.append(f"| {i} | `{q['id']}` | {q['skill']} | {q['difficulty']} | {ans} |")
        L.append("")
    open(OUT, "w", encoding="utf-8").write("\n".join(L))
    return OUT, len(spr)


if __name__ == "__main__":
    out, n = main()
    print(f"已生成 {out}：{n} 道填空题")
