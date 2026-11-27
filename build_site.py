"""生成可公开部署的纯静态网站 → dist/

    python build_site.py

dist/ 里只有：页面（static/）、题库（去掉导入来源等字段）、题目用到的图片。
个人数据（history.json、vocab.json、各种备份）一概不放 —— 网站上每个用户的记录
存在 Cloudflare D1 里（见 worker/index.js 和 app.js 的 CLOUD 模式）。

部署到 https://sat.chenxu.org（配置见 wrangler.jsonc）：
    npx wrangler deploy
"""
import json
import os
import re
import shutil

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(ROOT, "dist")
KEEP = ("id", "test", "domain", "skill", "difficulty", "format", "stem", "prompt", "choices", "answer", "answers", "rationale")


def figures_used(obj, found):
    """题目里引用的图片：stem 里的 {"type": "img", "src": "figures/x.png"}，以及 HTML 里的 src="/figures/x.png"。"""
    if isinstance(obj, str):
        found.update(re.findall(r'src="/?figures/([^"/]+)"', obj))
    elif isinstance(obj, dict):
        if obj.get("type") == "img":
            found.add(os.path.basename(obj["src"]))
        for v in obj.values():
            figures_used(v, found)
    elif isinstance(obj, list):
        for v in obj:
            figures_used(v, found)


def main():
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(os.path.join(OUT, "static"))
    os.makedirs(os.path.join(OUT, "data"))
    os.makedirs(os.path.join(OUT, "figures"))

    # 页面：index.html 放到根目录并标记为静态模式
    with open(os.path.join(ROOT, "static", "index.html"), encoding="utf-8") as f:
        page = f.read()
    marker = '<meta name="sat-mode" content="cloud">'
    page = page.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n' + marker, 1)
    assert marker in page, "index.html 里没找到 <meta charset>，无法标记静态模式"
    with open(os.path.join(OUT, "index.html"), "w", encoding="utf-8") as f:
        f.write(page)
    for name in ("app.js", "style.css"):
        shutil.copy2(os.path.join(ROOT, "static", name), os.path.join(OUT, "static", name))

    # 题库：只留做题需要的字段
    with open(os.path.join(DATA, "bank.json"), encoding="utf-8") as f:
        bank = json.load(f)
    qs = {qid: {k: q[k] for k in KEEP if k in q} for qid, q in bank["questions"].items()}
    with open(os.path.join(OUT, "data", "bank.json"), "w", encoding="utf-8") as f:
        json.dump({"questions": qs, "imports": []}, f, ensure_ascii=False, separators=(",", ":"))

    # 图片：只复制题目里实际用到的
    used = set()
    figures_used(qs, used)
    missing = []
    for name in sorted(used):
        src = os.path.join(DATA, "figures", name)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(OUT, "figures", name))
        else:
            missing.append(name)

    # 静态资源缓存：图片和题库内容不变，可以长缓存；页面脚本每次检查是否有更新
    with open(os.path.join(OUT, "_headers"), "w", encoding="utf-8") as f:
        f.write("/figures/*\n  Cache-Control: private, max-age=604800\n"
                "/static/*\n  Cache-Control: public, max-age=0, must-revalidate\n"
                "/data/*\n  Cache-Control: private, max-age=3600\n")

    size = sum(os.path.getsize(os.path.join(d, n)) for d, _, ns in os.walk(OUT) for n in ns)
    print(f"dist/ 已生成：{len(qs)} 道题，{len(used) - len(missing)} 张图片，共 {size / 1e6:.1f} MB")
    if missing:
        print(f"⚠ 有 {len(missing)} 张图片题目里引用了但文件不存在：{missing[:5]}")


if __name__ == "__main__":
    main()
