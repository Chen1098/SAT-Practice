// sat.chenxu.org 的服务端（Cloudflare Worker + D1）
//
// - 页面外壳（/、/static/*）公开；题库 /data/* 和图片 /figures/* 需要登录
// - 登录：用户名 + 密码（PBKDF2 哈希，见 add_user.py），成功后发 HttpOnly cookie
// - 每个用户的全部记录（history + vocab）存成一份 JSON：GET / PUT /api/data
//   具体怎么记录作答、轮次、单词本，仍由前端 app.js 的 localApi 处理（和本地版 app.py 同样的规则）

const SESSION_DAYS = 30;
const PBKDF2_ITER = 100000;          // Workers 的 PBKDF2 上限就是 100000
const MAX_FAILS = 10, FAIL_WINDOW = 15 * 60;   // 15 分钟内输错 10 次 → 暂时锁定
const MAX_DATA = 5 * 1024 * 1024;

const now = () => Math.floor(Date.now() / 1000);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const json = (obj, status = 200, headers = {}) => new Response(JSON.stringify(obj), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
});
const isPublic = (p) => p === "/" || p === "/index.html" || p.startsWith("/static/");

async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}
async function pbkdf2(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITER }, key, 256));
}
function sameString(a, b) {   // 常数时间比较
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
function cookieToken(req) {
  const m = (req.headers.get("Cookie") || "").match(/(?:^|;\s*)sid=([0-9a-f]{64})/);
  return m ? m[1] : null;
}
const sessionCookie = (token, maxAge) =>
  `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

async function currentUser(req, env) {
  const token = cookieToken(req);
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT s.username, u.display, u.is_admin FROM sessions s JOIN users u ON u.username = s.username WHERE s.token_hash = ? AND s.expires > ?",
  ).bind(await sha256(token), now()).first();
  return row ? { username: row.username, display: row.display, admin: !!row.is_admin } : null;
}

async function login(req, env) {
  const body = await req.json().catch(() => ({}));
  const username = String(body.username || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!username || !password) return json({ error: "Enter your username and password" }, 400);

  const t = now();
  const fails = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_failures WHERE username = ? AND ts > ?")
    .bind(username, t - FAIL_WINDOW).first("n");
  if (fails >= MAX_FAILS) return json({ error: "Too many failed attempts. Try again in 15 minutes." }, 429);

  const user = await env.DB.prepare("SELECT display, salt, hash, is_admin FROM users WHERE username = ?").bind(username).first();
  // 用户不存在时也算一次哈希，响应时间不暴露用户名是否存在
  const hash = await pbkdf2(password, user ? user.salt : "00".repeat(16));
  if (!user || !sameString(hash, user.hash)) {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO login_failures (username, ts) VALUES (?, ?)").bind(username, t),
      env.DB.prepare("DELETE FROM login_failures WHERE ts < ?").bind(t - 86400),
    ]);
    return json({ error: "Wrong username or password" }, 401);
  }

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const maxAge = SESSION_DAYS * 86400;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions (token_hash, username, expires) VALUES (?, ?, ?)").bind(await sha256(token), username, t + maxAge),
    env.DB.prepare("DELETE FROM sessions WHERE expires < ?").bind(t),
    env.DB.prepare("DELETE FROM login_failures WHERE username = ?").bind(username),
  ]);
  return json({ user: user.display, admin: !!user.is_admin }, 200, { "Set-Cookie": sessionCookie(token, maxAge) });
}

async function api(req, env, path) {
  if (path === "/api/login" && req.method === "POST") return login(req, env);
  if (path === "/api/logout" && req.method === "POST") {
    const token = cookieToken(req);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "Set-Cookie": sessionCookie("", 0) });
  }

  const user = await currentUser(req, env);
  if (!user) return json({ error: "Please sign in" }, 401);

  if (path === "/api/me" && req.method === "GET") return json({ user: user.display, admin: user.admin });

  // 管理员：查看所有用户的概况和某个用户的完整记录（只读）
  if (path.startsWith("/api/admin/")) {
    if (!user.admin) return json({ error: "Admins only" }, 403);
    // 创建账号 / 重设密码
    if ((path === "/api/admin/users" || path === "/api/admin/password") && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const display = String(body.username || "").trim();
      const password = String(body.password || "");
      if (!/^[A-Za-z0-9_.-]{1,32}$/.test(display)) return json({ error: "Username: 1–32 letters, digits, _ . or -" }, 400);
      if (password.length < 4) return json({ error: "Password must be at least 4 characters" }, 400);
      const username = display.toLowerCase();
      const exists = await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first();
      const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await pbkdf2(password, salt);
      if (path === "/api/admin/users") {
        if (exists) return json({ error: `“${display}” already exists` }, 409);
        await env.DB.prepare("INSERT INTO users (username, display, salt, hash, created, is_admin) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(username, display, salt, hash, now(), body.admin ? 1 : 0).run();
      } else {
        if (!exists) return json({ error: "No such user" }, 404);
        await env.DB.batch([   // 改密码后旧的登录全部失效
          env.DB.prepare("UPDATE users SET salt = ?, hash = ? WHERE username = ?").bind(salt, hash, username),
          env.DB.prepare("DELETE FROM sessions WHERE username = ?").bind(username),
        ]);
      }
      return json({ ok: true });
    }
    if (req.method !== "GET") return json({ error: "Not found" }, 404);
    if (path === "/api/admin/users") {
      const { results } = await env.DB.prepare(
        "SELECT u.username, u.display, u.is_admin, d.data FROM users u LEFT JOIN userdata d ON d.username = u.username ORDER BY u.display COLLATE NOCASE",
      ).all();
      const weekAgo = now() - 7 * 86400;
      return json({ users: results.map((r) => {
        let a = [];
        try { a = JSON.parse(r.data || "{}").history?.attempts || []; } catch {}
        return {
          username: r.username, display: r.display, admin: !!r.is_admin,
          answers: a.length, correct: a.filter((x) => x.correct).length, questions: new Set(a.map((x) => x.qid)).size,
          week: a.filter((x) => x.ts > weekAgo).length, last: a.reduce((m, x) => Math.max(m, x.ts || 0), 0),
        };
      }) });
    }
    if (path === "/api/admin/data") {
      const name = (new URL(req.url).searchParams.get("user") || "").toLowerCase();
      const row = await env.DB.prepare(
        "SELECT u.display, d.data FROM users u LEFT JOIN userdata d ON d.username = u.username WHERE u.username = ?",
      ).bind(name).first();
      if (!row) return json({ error: "No such user" }, 404);
      return json({ user: row.display, data: JSON.parse(row.data || "{}") });
    }
    return json({ error: "Not found" }, 404);
  }
  if (path === "/api/data" && req.method === "GET") {
    const data = await env.DB.prepare("SELECT data FROM userdata WHERE username = ?").bind(user.username).first("data");
    return new Response(data || "{}", { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
  }
  if (path === "/api/data" && req.method === "PUT") {
    const text = await req.text();
    if (text.length > MAX_DATA) return json({ error: "Data too large" }, 413);
    let obj;
    try { obj = JSON.parse(text); } catch { return json({ error: "Invalid JSON" }, 400); }
    if (!obj || typeof obj !== "object" || typeof obj.history !== "object" || typeof obj.vocab !== "object") {
      return json({ error: "Invalid data" }, 400);
    }
    await env.DB.prepare(
      "INSERT INTO userdata (username, data, updated) VALUES (?, ?, ?) ON CONFLICT(username) DO UPDATE SET data = excluded.data, updated = excluded.updated",
    ).bind(user.username, text, now()).run();
    return json({ ok: true });
  }
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    try {
      if (path.startsWith("/api/")) return await api(req, env, path);
      if (!isPublic(path) && !(await currentUser(req, env))) {
        return new Response("Please sign in", { status: 401, headers: { "Cache-Control": "no-store" } });
      }
      return env.ASSETS.fetch(req);
    } catch (e) {
      console.error(e);
      return json({ error: "Server error" }, 500);
    }
  },
};
