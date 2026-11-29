# SAT Practice

自己用的 SAT 刷题工具：把 College Board Question Bank 导出的 PDF 解析成题库，在浏览器里练习、记录作答、整理错题和生词。

- **本地版**：`python app.py`，数据存在本机 `data/` 下
- **网站版**：<https://sat.chenxu.org>（Cloudflare Worker + D1），账号登录，每个人的记录存在云端

题库目前共 **3534** 题：阅读写作 1450 题，数学 2084 题。

## 功能

- 按板块 / 题型 / 难度筛题练习，计时，记录每次作答
- 标记题目、按轮次（session）回顾
- 生词本：做题时随手记单词，关联到对应题目
- 数学题支持四选一（mc）和学生填空（spr，多个等价答案都算对）
- 导出错题：生成一个独立的 HTML 文件（图片内嵌），可以直接发给老师，也可以转成 PDF
- 网站版：用户名密码登录；管理员多一个 Students 页面，能看每个学生的做题记录

## 目录结构

```
app.py                  本地服务（http.server），也可以在命令行导入 PDF
pdf_parser.py           解析阅读写作 PDF（文字 + 图表截图）
math_parser.py          解析数学 PDF（公式是矢量路径，按区域截图）
build_site.py           生成网站静态文件 → dist/（不带任何个人数据）
add_user.py             给网站添加用户 / 重设密码（PBKDF2 哈希后写入 D1）
export_mistakes.py      错题导出成 HTML
export_math_answers.py  数学填空题答案汇总 → 数学填空题答案.md
html_to_pdf.js          HTML 转 PDF（playwright-core + 本机 Chrome）
static/                 前端页面：index.html / app.js / style.css
worker/                 Cloudflare Worker（index.js）和 D1 表结构（schema.sql）
wrangler.jsonc          网站部署配置
data/bank.json          题库
data/figures/           题目里的图表、数学公式截图
```

## 本地使用

需要 Python 3 和 PyMuPDF：

```bash
pip install pymupdf
python app.py                    # 启动并自动打开浏览器
python app.py import a.pdf b.pdf # 从命令行导入 PDF
```

Windows 上也可以直接双击 `启动 SAT 练习.bat`。

PDF 要用 Question Bank 导出的**带答案和解析**的版本。重复导入同一道题时，按 Question ID 更新，不会出现重复。

作答记录 `data/history.json` 和生词本 `data/vocab.json` 第一次使用时自动生成。这两个文件已加入 `.gitignore`，不会进版本库。

## 网站部署

```bash
python build_site.py            # 生成 dist/
npx wrangler deploy             # 部署到 Cloudflare

python add_user.py Alvin        # 添加用户 / 改密码（交互输入密码）
python add_user.py Chen --admin # 管理员账号
python add_user.py Alvin --local  # 写到本地测试库（npx wrangler dev 用）
```

- 页面外壳公开；题库 `/data/*` 和图片 `/figures/*` 要登录后才能访问
- 登录成功后发 HttpOnly cookie，有效期 30 天；15 分钟内输错 10 次密码会暂时锁定
- 每个用户的记录（作答 + 生词本）在 D1 里存成一份 JSON
- 数据库里只存密码哈希，不存明文

## 导出

```bash
python export_mistakes.py               # 错题 → 桌面 SAT错题整理_YYYYMMDD.html
node html_to_pdf.js in.html out.pdf     # 需要 npm i playwright-core
python export_math_answers.py           # 数学填空题答案汇总
```

## 说明

题目内容版权归 College Board 所有，这里只用于个人学习。
