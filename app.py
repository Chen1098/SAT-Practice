"""SAT 练习本地服务。

    python app.py                 启动并打开浏览器
    python app.py import a.pdf    命令行导入 PDF（可多个）

数据全部在 data/ 下：bank.json（题库）、history.json（作答记录）、figures/（图表截图）。
"""
import json
import os
import sys
import tempfile
import threading
import time
import urllib.parse
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from pdf_parser import parse_pdf

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
FIG_DIR = os.path.join(DATA, "figures")
BANK = os.path.join(DATA, "bank.json")
HIST = os.path.join(DATA, "history.json")
VOCAB = os.path.join(DATA, "vocab.json")
PORT = 18765
_lock = threading.Lock()


def _load(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def _save(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def load_bank():
    return _load(BANK, {"questions": {}, "imports": []})


def load_hist():
    hist = _load(HIST, {"attempts": [], "flags": []})
    hist.setdefault("sessions", [])
    if any("sid" not in a for a in hist["attempts"]):
        _group_legacy(hist)
        _save(HIST, hist)
    return hist


def _group_legacy(hist):
    """早期记录没有练习轮次 ID：按时间推断分组。
    上一题提交到这一题开始之间空了 2 分钟以上 → 新一轮；"重做做过的题" 和 "做新题" 之间切换 → 新一轮（错题重练）。"""
    seen, prev, cur = set(), None, None
    for a in hist["attempts"]:
        if "sid" in a:  # 已经有轮次的记录，打断推断分组
            seen.add(a["qid"])
            prev, cur = a, None
            continue
        repeat = a["qid"] in seen
        idle = a["ts"] - a["seconds"] - prev["ts"] if prev else 0
        if cur is None or idle > 120 or repeat != cur["_repeat"]:
            cur = {"id": f"legacy-{a['ts']}", "title": "Redo wrong answers" if repeat else "Practice",
                   "started": a["ts"] - a["seconds"], "qids": [], "inferred": True, "_repeat": repeat}
            hist["sessions"].append(cur)
        cur["qids"].append(a["qid"])
        a["sid"] = cur["id"]
        seen.add(a["qid"])
        prev = a
    for sess in hist["sessions"]:
        sess.pop("_repeat", None)


def import_pdf(path, name=None):
    name = name or os.path.basename(path)
    qs, skipped = parse_pdf(path, FIG_DIR)
    with _lock:
        bank = load_bank()
        new = updated = 0
        for q in qs:
            q["source"] = name
            if q["id"] in bank["questions"]:
                q["added"] = bank["questions"][q["id"]].get("added")
                updated += 1
            else:
                q["added"] = time.strftime("%Y-%m-%d %H:%M")
                new += 1
            bank["questions"][q["id"]] = q
        bank["imports"].append({"file": name, "time": time.strftime("%Y-%m-%d %H:%M"),
                                "new": new, "updated": updated, "skipped": len(skipped)})
        _save(BANK, bank)
    return {"new": new, "updated": updated, "skipped": len(skipped), "total": len(bank["questions"])}


def vocab_op(data):
    """单词本：add（同一个词已存在则更新释义）/ update / delete。返回完整列表。"""
    with _lock:
        vocab = _load(VOCAB, {"words": []})
        words = vocab["words"]
        now = time.strftime("%Y-%m-%d %H:%M")
        act = data.get("action")
        if act == "add":
            word = " ".join(str(data.get("word", "")).split())
            if not word:
                raise ValueError("The word can't be empty")
            old = next((w for w in words if w["word"].lower() == word.lower()), None)
            fields = {k: str(data.get(k, "")).strip() for k in ("meaning", "note")}
            if old:  # 已有这个词：新释义不重复就接在后面，备注有新内容就替换
                m = fields["meaning"]
                if m and m not in old["meaning"]:
                    old["meaning"] = f'{old["meaning"]}; {m}' if old["meaning"] else m
                if fields["note"]:
                    old["note"] = fields["note"]
                old["updated"] = now
                result = "updated"
            else:
                words.append({"id": f"w{int(time.time() * 1000)}", "word": word, **fields,
                              "qid": data.get("qid", ""), "added": now, "updated": now})
                result = "added"
        elif act == "update":
            w = next(w for w in words if w["id"] == data["id"])
            for k in ("word", "meaning", "note"):
                if k in data:
                    w[k] = " ".join(str(data[k]).split()) if k == "word" else str(data[k]).strip()
            w["updated"] = now
            result = "updated"
        elif act == "delete":
            vocab["words"] = [w for w in words if w["id"] != data["id"]]
            result = "deleted"
        else:
            raise ValueError("Unknown action")
        _save(VOCAB, vocab)
        return {"result": result, "vocab": vocab}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/":
            self.path = "/static/index.html"
        elif path.startswith("/figures/"):
            self.path = "/data" + path
        elif path == "/api/state":
            return self._json({"bank": load_bank(), "history": load_hist(), "vocab": _load(VOCAB, {"words": []})})
        elif not path.startswith("/static/"):
            return self.send_error(404)
        return super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n)
        try:
            if path == "/api/import":
                name = urllib.parse.unquote(self.headers.get("X-Filename", "upload.pdf"))
                fd, tmp = tempfile.mkstemp(suffix=".pdf")
                with os.fdopen(fd, "wb") as f:
                    f.write(body)
                try:
                    return self._json(import_pdf(tmp, name))
                finally:
                    os.remove(tmp)
            data = json.loads(body or b"{}")
            if path == "/api/vocab":
                return self._json(vocab_op(data))
            with _lock:
                hist = load_hist()
                if path == "/api/attempt":
                    hist["attempts"].append({
                        "qid": data["qid"], "choice": data["choice"], "correct": bool(data["correct"]),
                        "seconds": int(data.get("seconds", 0)), "ts": int(time.time()),
                        "sid": data.get("sid", ""),
                    })
                elif path == "/api/session":  # 新开一轮练习（同 id 则更新）
                    sess = {"id": data["id"], "title": data["title"], "started": int(time.time()),
                            "qids": data["qids"]}
                    old = next((x for x in hist["sessions"] if x["id"] == sess["id"]), None)
                    if old:
                        old["qids"] = data["qids"]
                    else:
                        hist["sessions"].append(sess)
                elif path == "/api/flag":
                    flags = set(hist["flags"])
                    (flags.add if data["flagged"] else flags.discard)(data["qid"])
                    hist["flags"] = sorted(flags)
                else:
                    return self.send_error(404)
                _save(HIST, hist)
            return self._json({"ok": True})
        except Exception as e:  # 把错误原因返回给页面显示
            return self._json({"error": f"{type(e).__name__}: {e}"}, 500)


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "import":
        for p in sys.argv[2:]:
            print(p, import_pdf(p))
        return
    url = f"http://127.0.0.1:{PORT}/"
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:  # 已经在运行
        webbrowser.open(url)
        return
    print(f"SAT 练习已启动：{url}  （关闭此窗口即退出）")
    threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    srv.serve_forever()


if __name__ == "__main__":
    main()
