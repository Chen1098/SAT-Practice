// SAT 读写练习前端
const RW_DOMAINS = [
  { name: "Information and Ideas", cn: "Info & Ideas",
    skills: ["Central Ideas and Details", "Command of Evidence", "Inferences"] },
  { name: "Craft and Structure", cn: "Craft & Structure",
    skills: ["Words in Context", "Text Structure and Purpose", "Cross-Text Connections"] },
  { name: "Expression of Ideas", cn: "Expression",
    skills: ["Rhetorical Synthesis", "Transitions"] },
  { name: "Standard English Conventions", cn: "Conventions",
    skills: ["Boundaries", "Form, Structure, and Sense"] },
];
const SKILL_CN = {};  // 题型副标题（英文界面不显示）
// 考试节奏：每个模块 27 题 32 分钟 → 平均每题约 71 秒。
// 但题目长短差很多（Words in Context ~70 词，双文本 ~240 词），所以按阅读量分配：
//   建议秒数 = 25 秒（读题、判断、检查）+ 0.37 秒/词 × (原文+问题+选项词数) + 图表 10 秒
// 系数是估算的：按官方各板块占比估计真实模块平均约 120 词/题，代入正好 ≈ 71 秒，
// 即整场总时间仍对得上 32 分钟。结果取整到 5 秒，限制在 40–150 秒。
const AVG_SEC = Math.round((32 * 60) / 27);
const wordCount = (h) => h.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
function targetSec(q) {
  if (isMath(q)) return MATH_SEC;
  const words = q.stem.reduce((n, b) => n + (b.type === "p" ? wordCount(b.html) : 0), 0)
    + wordCount(q.prompt) + Object.values(q.choices).reduce((n, c) => n + wordCount(c), 0);
  const fig = q.stem.some((b) => b.type === "img") ? 10 : 0;
  const t = 25 + 0.37 * words + fig;
  return Math.min(150, Math.max(40, Math.round(t / 5) * 5));
}
// ---------- 数学 ----------
// 官方 Assessment Framework：Algebra ≈35%、Advanced Math ≈35%、Problem-Solving and Data Analysis ≈15%、
// Geometry and Trigonometry ≈15%；每模块 22 题 35 分钟（平均约 95 秒/题）；模块内四个板块混排、整体由易到难。
const MATH_DOMAINS = [
  { name: "Algebra", cn: "Algebra", skills: ["Linear equations in one variable", "Linear functions", "Linear equations in two variables",
      "Systems of two linear equations in two variables", "Linear inequalities in one or two variables"] },
  { name: "Advanced Math", cn: "Adv. Math", skills: ["Nonlinear functions",
      "Nonlinear equations in one variable and systems of equations in two variables", "Equivalent expressions"] },
  { name: "Problem-Solving and Data Analysis", cn: "Data Analysis", skills: ["Ratios, rates, proportional relationships, and units",
      "Percentages", "One-variable data: Distributions and measures of center and spread", "Two-variable data: Models and scatterplots",
      "Probability and conditional probability", "Inference from sample statistics and margin of error",
      "Evaluating statistical claims: Observational studies and experiments"] },
  { name: "Geometry and Trigonometry", cn: "Geometry & Trig", skills: ["Area and volume", "Lines, angles, and triangles",
      "Right triangles and trigonometry", "Circles"] },
];

const MATH_SEC = Math.round((35 * 60) / 22);
const isMath = (q) => q.test === "Math";
let SUBJ = (() => { try { return localStorage.getItem("sat-subj") || "rw"; } catch { return "rw"; } })();
const inSubject = (q) => !!q && isMath(q) === (SUBJ === "math");
let DOMAINS = RW_DOMAINS;
const DIFFS = ["Easy", "Medium", "Hard"];
const DIFF_CN = { Easy: "", Medium: "", Hard: "" };

let bank = { questions: {}, imports: [] };
let hist = { attempts: [], flags: [] };
let session = null;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pct = (c, n) => (n ? Math.round((100 * c) / n) : 0);
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const accColor = (a) => (a >= 80 ? "var(--ok)" : a >= 60 ? "var(--warn)" : "var(--bad)");

// 两种运行方式：
//   本地（python app.py）：数据存在 data/*.json，通过 /api/* 读写
//   网站 sat.chenxu.org（build_site.py 生成，页面带 <meta name="sat-mode" content="cloud">）：
//     要先登录；题库从 /data/bank.json 读；每个用户的作答记录/标记/单词本是一份 JSON，
//     通过 worker/index.js 的 GET/PUT /api/data 存在 Cloudflare D1。
//     localApi 按 app.py 的同样逻辑处理这些请求，所以下面的页面代码两种方式通用。
const CLOUD = document.querySelector('meta[name="sat-mode"]')?.content === "cloud";
let LOCAL = null;   // 网站模式下当前用户的全部记录：{ history, vocab }
let BANK_CACHE = null;

const emptyHist = () => ({ attempts: [], flags: [], sessions: [] });
async function localLoad() {
  const r = await fetch("/api/data");
  if (r.status === 401) { showLogin(); throw new Error("Please sign in"); }
  if (!r.ok) throw new Error("Couldn't load your data (HTTP " + r.status + ")");
  const d = await r.json();
  d.history = { ...emptyHist(), ...(d.history || {}) };
  d.vocab = { words: [], ...(d.vocab || {}) };
  return d;
}
// 每次改动后把整份记录存回服务器；按顺序一个接一个发，避免旧的覆盖新的
let saveChain = Promise.resolve();
function localSave() {
  const body = JSON.stringify(LOCAL);
  saveChain = saveChain.catch(() => {}).then(async () => {
    const r = await fetch("/api/data", { method: "PUT", headers: { "Content-Type": "application/json" }, body });
    if (r.status === 401) { showLogin(); throw new Error("You were signed out. Please sign in again."); }
    if (!r.ok) throw new Error("Couldn't save to the server (HTTP " + r.status + ")");
  });
  return saveChain;
}
const nowStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

function localVocabOp(data) {  // 和 app.py 的 vocab_op 同样的规则
  const words = LOCAL.vocab.words, now = nowStr();
  let result;
  if (data.action === "add") {
    const word = String(data.word || "").split(/\s+/).filter(Boolean).join(" ");
    if (!word) throw new Error("The word can't be empty");
    const meaning = String(data.meaning || "").trim(), note = String(data.note || "").trim();
    const old = words.find((w) => w.word.toLowerCase() === word.toLowerCase());
    if (old) {
      if (meaning && !old.meaning.includes(meaning)) old.meaning = old.meaning ? `${old.meaning}; ${meaning}` : meaning;
      if (note) old.note = note;
      old.updated = now; result = "updated";
    } else {
      words.push({ id: "w" + Date.now(), word, meaning, note, qid: data.qid || "", added: now, updated: now });
      result = "added";
    }
  } else if (data.action === "update") {
    const w = words.find((x) => x.id === data.id);
    if (!w) throw new Error("Word not found");
    for (const k of ["word", "meaning", "note"]) {
      if (k in data) w[k] = k === "word" ? String(data[k]).split(/\s+/).filter(Boolean).join(" ") : String(data[k]).trim();
    }
    w.updated = now; result = "updated";
  } else if (data.action === "delete") {
    LOCAL.vocab.words = words.filter((w) => w.id !== data.id); result = "deleted";
  } else throw new Error("Unknown action");
  return { result, vocab: structuredClone(LOCAL.vocab) };
}

async function localApi(path, data) {
  if (VIEWING && path !== "/api/state") throw new Error(`You're viewing ${VIEWING}'s records (read-only). Go back to your own account to practice.`);
  LOCAL ||= await localLoad();
  if (path === "/api/state") {
    if (!BANK_CACHE) {
      const r = await fetch("/data/bank.json");
      if (!r.ok) throw new Error("Couldn't load the question bank (HTTP " + r.status + ")");
      BANK_CACHE = await r.json();
    }
    return { bank: BANK_CACHE, history: structuredClone(LOCAL.history), vocab: structuredClone(LOCAL.vocab) };
  }
  if (path === "/api/vocab") { const res = localVocabOp(data); await localSave(); return res; }
  const h = LOCAL.history;
  if (path === "/api/attempt") {
    h.attempts.push({ qid: data.qid, choice: data.choice, correct: !!data.correct,
      seconds: data.seconds | 0, ts: Date.now() / 1000 | 0, sid: data.sid || "" });
  } else if (path === "/api/session") {
    const old = h.sessions.find((x) => x.id === data.id);
    if (old) old.qids = data.qids;
    else h.sessions.push({ id: data.id, title: data.title, started: Date.now() / 1000 | 0, qids: data.qids });
  } else if (path === "/api/flag") {
    const flags = new Set(h.flags);
    data.flagged ? flags.add(data.qid) : flags.delete(data.qid);
    h.flags = [...flags].sort();
  } else throw new Error("Unknown request " + path);
  await localSave();
  return { ok: true };
}

async function api(path, body) {
  if (CLOUD) return localApi(path, body);
  const r = await fetch(path, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j;
}

async function reload() {
  const s = await api("/api/state");
  bank = s.bank; hist = s.history; vocab = s.vocab || { words: [] };
}

// ---------- 派生数据 ----------
function allQ() { return Object.values(bank.questions).filter(inSubject); }
function attemptsByQ() {
  const m = {};
  for (const a of hist.attempts) (m[a.qid] ||= []).push(a);
  return m;
}
function qStatus(qid, byQ) {
  const as = byQ[qid];
  if (!as) return "new";
  return as[as.length - 1].correct ? "right" : "wrong";
}
function skillStats() {
  const byQ = attemptsByQ();
  const st = {};
  const get = (k) => (st[k] ||= { n: 0, c: 0, sec: 0, qs: 0, done: 0, first: 0, firstC: 0 });
  for (const q of allQ()) {
    for (const k of [q.skill, "D:" + q.domain, "F:" + q.difficulty, "ALL"]) {
      const s = get(k); s.qs++;
      const as = byQ[q.id];
      if (as) {
        s.done++; s.first++; if (as[0].correct) s.firstC++;
        for (const a of as) { s.n++; if (a.correct) s.c++; s.sec += a.seconds; }
      }
    }
  }
  return st;
}
function weakest(st, k = 3) {
  const list = [];
  for (const d of DOMAINS) for (const sk of d.skills) {
    const s = st[sk];
    if (s && s.n) list.push({ skill: sk, domain: d.name, ...s, score: (s.c + 1) / (s.n + 2) });
  }
  // bank 里出现的非官方 skill 名也算上
  for (const [sk, s] of Object.entries(st)) {
    if (sk.includes(":") || sk === "ALL" || list.some((x) => x.skill === sk) || !s.n) continue;
    if (DOMAINS.some((d) => d.skills.includes(sk))) continue;
    list.push({ skill: sk, domain: "", ...s, score: (s.c + 1) / (s.n + 2) });
  }
  return list.sort((a, b) => a.score - b.score).slice(0, k);
}

// ---------- 导航 ----------
function show(view) {
  document.querySelectorAll(".view").forEach((v) => v.classList.add("hidden"));
  $("#view-" + view).classList.remove("hidden");
  document.querySelectorAll("#nav button").forEach((b) => b.classList.toggle("on", b.dataset.view === view));
  window.scrollTo(0, 0);
  if (view === "home") renderHome();
  if (view === "stats") renderStats();
  if (view === "history") renderHistory();
  if (view === "bank") renderBank();
  if (view === "admin") renderAdmin();
}
document.querySelectorAll("#nav button").forEach((b) => b.addEventListener("click", () => {
  if (session && !session.finished && !confirm("You're in the middle of a session. Leave anyway? (Submitted answers are kept.)")) return;
  session = null; stopTimer(); show(b.dataset.view);
}));

// ---------- 首页 ----------
function renderHome() {
  const st = skillStats();
  const all = st.ALL || { qs: 0, n: 0, c: 0, done: 0 };
  const byQ = attemptsByQ();
  const wrongIds = allQ().filter((q) => qStatus(q.id, byQ) === "wrong").map((q) => q.id);
  const weak = weakest(st, 1)[0];
  $("#hero").innerHTML = `
    <div class="tile"><div class="k">Question bank</div><div class="v">${all.qs}</div><div class="s">questions</div></div>
    <div class="tile"><div class="k">Attempted</div><div class="v">${all.done}</div><div class="s">${all.n} answers total</div></div>
    <div class="tile"><div class="k">Accuracy</div><div class="v" style="color:${all.n ? accColor(pct(all.c, all.n)) : "inherit"}">${all.n ? pct(all.c, all.n) + "%" : "—"}</div>
      <div class="s">First-try accuracy ${all.first ? pct(all.firstC, all.first) + "%" : "—"}</div></div>
    <div class="tile ${wrongIds.length ? "act" : ""}" id="t-wrong"><div class="k">Wrong answers to redo</div><div class="v" style="color:${wrongIds.length ? "var(--bad)" : "inherit"}">${wrongIds.length}</div>
      <div class="s">${wrongIds.length ? "Click to redo them →" : "None"}</div></div>
    <div class="tile ${weak ? "act" : ""}" id="t-weak"><div class="k">Weakest skill</div>
      <div class="v" style="font-size:16px;line-height:1.3;margin:6px 0 4px">${weak ? esc(weak.skill) : "—"}</div>
      <div class="s">${weak ? `${pct(weak.c, weak.n)}% correct (${weak.c}/${weak.n}) · Click to drill →` : "Shows up after a few questions"}</div></div>`;
  if (wrongIds.length) $("#t-wrong").onclick = () => startSession(wrongIds, "Redo wrong answers");
  if (weak) $("#t-weak").onclick = () => practiceSkill(weak.skill);

  // 下拉框
  const dSel = $("#f-domain"), keepD = dSel.value;
  const domainsInBank = new Set(allQ().map((q) => q.domain));
  dSel.innerHTML = `<option value="">All domains</option>` + DOMAINS.map((d) =>
    `<option value="${esc(d.name)}" ${domainsInBank.has(d.name) ? "" : "disabled"}>${esc(d.name)}${domainsInBank.has(d.name) ? "" : " · no questions yet"}</option>`).join("")
    + [...domainsInBank].filter((d) => !DOMAINS.some((x) => x.name === d)).map((d) => `<option>${esc(d)}</option>`).join("");
  dSel.value = keepD;
  fillSkills();
  updateAvail();
  renderRecent();
}
function fillSkills() {
  const d = $("#f-domain").value, keep = $("#f-skill").value;
  const inBank = {};
  for (const q of allQ()) if (!d || q.domain === d) inBank[q.skill] = (inBank[q.skill] || 0) + 1;
  $("#f-skill").innerHTML = `<option value="">All skills</option>` + Object.keys(inBank).sort()
    .map((s) => `<option value="${esc(s)}">${esc(s)} (${inBank[s]})</option>`).join("");
  $("#f-skill").value = inBank[keep] ? keep : "";
}
function filtered() {
  const d = $("#f-domain").value, sk = $("#f-skill").value, df = $("#f-diff").value, stt = $("#f-status").value;
  const byQ = attemptsByQ(), flags = new Set(hist.flags);
  return allQ().filter((q) => {
    if (d && q.domain !== d) return false;
    if (sk && q.skill !== sk) return false;
    if (df && q.difficulty !== df) return false;
    const s = qStatus(q.id, byQ);
    if (stt === "new") return s === "new";
    if (stt === "wrong") return s === "wrong";
    if (stt === "everwrong") return (byQ[q.id] || []).some((a) => !a.correct);
    if (stt === "flag") return flags.has(q.id);
    return true;
  });
}
// ---------- 按 SAT 真实比例组题 ----------
// 官方各板块占比（College Board 公布）：Craft and Structure ≈28%、Information and Ideas ≈26%、
// Standard English Conventions ≈26%、Expression of Ideas ≈20%；一个 27 题模块约 8/7/7/5 题。
// 难度比例官方没公布（考试是自适应的），这里按 Easy/Medium/Hard 各约 1/3 均衡抽取。
const RW_SHARE = {
  "Craft and Structure": 0.28, "Information and Ideas": 0.26,
  "Standard English Conventions": 0.26, "Expression of Ideas": 0.20,
};
// 考试里的排列：Craft and Structure → Information and Ideas → Standard English Conventions → Expression of Ideas，
// 同一题型内由易到难
const RW_ORDER = ["Craft and Structure", "Information and Ideas", "Standard English Conventions", "Expression of Ideas"];
const RW_SKILL_ORDER = DOMAINS.find((d) => d.name === "Craft and Structure").skills
  .concat(DOMAINS.find((d) => d.name === "Information and Ideas").skills, ["Boundaries", "Form, Structure, and Sense", "Transitions", "Rhetorical Synthesis"]);

const MATH_SHARE = { "Algebra": 0.35, "Advanced Math": 0.35, "Problem-Solving and Data Analysis": 0.15, "Geometry and Trigonometry": 0.15 };
let DOMAIN_SHARE = RW_SHARE, EXAM_ORDER = RW_ORDER, SKILL_ORDER = RW_SKILL_ORDER;
// 切换科目：板块、比例、顺序、模块题数都跟着换
function applySubject() {
  const m = SUBJ === "math";
  DOMAINS = m ? MATH_DOMAINS : RW_DOMAINS;
  DOMAIN_SHARE = m ? MATH_SHARE : RW_SHARE;
  EXAM_ORDER = DOMAINS.map((d) => d.name);
  SKILL_ORDER = m ? MATH_DOMAINS.flatMap((d) => d.skills) : RW_SKILL_ORDER;
  const per = m ? 22 : 27;
  $("#f-count").innerHTML = `<option>5</option><option selected>10</option><option>20</option>`
    + `<option value="${per}">${per} (one module)</option><option value="${per * 2}">${per * 2} (full test)</option><option value="999">All</option>`;
  $("#btn-module").textContent = `Simulate a module (${per} Qs)`;
  $("#f-domain").value = ""; $("#f-skill").value = "";
  document.querySelectorAll("#subj button").forEach((b) => b.classList.toggle("on", b.dataset.s === SUBJ));
  document.body.dataset.subj = SUBJ;
}
document.querySelectorAll("#subj button").forEach((b) => (b.onclick = () => {
  if (b.dataset.s === SUBJ) return;
  if (session && !session.finished && !confirm("You're in the middle of a session. Switch subjects anyway? (Submitted answers are kept.)")) return;
  session = null; stopTimer();
  SUBJ = b.dataset.s;
  try { localStorage.setItem("sat-subj", SUBJ); } catch {}
  applySubject();
  const cur = document.querySelector("#nav button.on")?.dataset.view;
  show(["stats", "history", "bank", "admin"].includes(cur) ? cur : "home");
}));

// 最大余数法：按权重把 n 分成整数份
function apportion(n, weights) {
  const keys = Object.keys(weights), tot = keys.reduce((t, k) => t + weights[k], 0);
  if (!tot) return {};
  const raw = keys.map((k) => ({ k, v: (n * weights[k]) / tot }));
  const out = Object.fromEntries(raw.map((r) => [r.k, Math.floor(r.v)]));
  let left = n - Object.values(out).reduce((a, b) => a + b, 0);
  raw.sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)));
  for (const r of raw) { if (left <= 0) break; out[r.k]++; left--; }
  return out;
}
// 从题池里按比例抽 n 题。某一格题不够时：先用同板块其他难度补，再用其他板块补，并如实报告。
function buildSet(pool, n, mix, prefer = () => 0) {
  n = Math.min(n, pool.length);
  if (mix !== "sat") return { ids: shuffle(pool.map((q) => q.id)).slice(0, n), notes: [] };
  const byDom = {};
  for (const q of pool) (byDom[q.domain] ||= []).push(q);
  const doms = Object.keys(byDom);
  const quota = apportion(n, Object.fromEntries(doms.map((d) => [d, DOMAIN_SHARE[d] ?? 0.2])));
  const picked = new Set(), notes = [];
  // prefer(q) 越小越优先（例如没做过的排前面），同优先级内随机
  const take = (arr, k) => {
    const got = shuffle(arr.filter((q) => !picked.has(q.id))).sort((a, b) => prefer(a) - prefer(b)).slice(0, k);
    got.forEach((q) => picked.add(q.id));
    return got.length;
  };
  // 难度在整套题层面均衡：先算总目标（各 1/3），每个板块的余数分给整体上还最缺的难度
  const diffsInPool = DIFFS.filter((f) => pool.some((q) => q.difficulty === f));
  const diffGoal = apportion(n, Object.fromEntries(diffsInPool.map((f) => [f, 1])));
  const diffGiven = Object.fromEntries(diffsInPool.map((f) => [f, 0]));
  let deficit = 0;
  for (const d of doms) {
    const want = quota[d];
    const byDiff = {};
    for (const q of byDom[d]) (byDiff[q.difficulty] ||= []).push(q);
    const fs = diffsInPool.filter((f) => byDiff[f]);
    const dq = Object.fromEntries(fs.map((f) => [f, Math.floor(want / fs.length)]));
    for (let r = want - Object.values(dq).reduce((a, b) => a + b, 0); r > 0; r--) {
      const f = [...fs].sort((a, b) => (diffGoal[b] - diffGiven[b] - dq[b]) - (diffGoal[a] - diffGiven[a] - dq[a]))[0];
      dq[f]++;
    }
    fs.forEach((f) => (diffGiven[f] += dq[f]));
    let got = 0;
    for (const f of fs) got += take(byDiff[f], dq[f]);
    got += take(byDom[d], want - got);           // 同板块其他难度补
    if (got < want) { notes.push(`${d}: only ${got} available (${want} by proportion)`); deficit += want - got; }
  }
  if (deficit) take(pool, deficit);               // 其他板块补足题数
  return { ids: [...picked], notes };
}
function examSort(ids) {
  const rank = { Easy: 0, Medium: 1, Hard: 2 };
  if (SUBJ === "math") {  // 数学：板块混排，整体由易到难
    return ids.map((id) => bank.questions[id]).sort((a, b) => (rank[a.difficulty] ?? 1) - (rank[b.difficulty] ?? 1)).map((q) => q.id);
  }
  // 官方 Assessment Framework：各板块内先按题型再由易到难；唯独 Standard English Conventions 不分题型，整体由易到难
  const key = (q) => [EXAM_ORDER.indexOf(q.domain),
    q.domain === "Standard English Conventions" ? 0 : SKILL_ORDER.indexOf(q.skill), rank[q.difficulty] ?? 1];
  return ids.map((id) => bank.questions[id]).sort((a, b) => {
    const x = key(a), y = key(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  }).map((q) => q.id);
}
function breakdown(ids) {
  const dom = {}, diff = {};
  for (const id of ids) { const q = bank.questions[id]; dom[q.domain] = (dom[q.domain] || 0) + 1; diff[q.difficulty] = (diff[q.difficulty] || 0) + 1; }
  const short = Object.fromEntries(DOMAINS.map((d) => [d.name, d.cn]));
  return `Domains: ${EXAM_ORDER.filter((d) => dom[d]).map((d) => `${esc(short[d] || d)} <b>${dom[d]}</b>`).join(" · ")}`
    + `<br>Difficulty: ${DIFFS.filter((f) => diff[f]).map((f) => `${f} <b>${diff[f]}</b>`).join(" · ")}`;
}
let planned = null;
function updateAvail() {
  const pool = filtered();
  $("#f-avail").textContent = `${pool.length} matching questions`;
  $("#btn-start").disabled = !pool.length;
  if (!pool.length) { planned = null; $("#f-plan").innerHTML = "No questions match these filters."; return; }
  planned = buildSet(pool, +$("#f-count").value, $("#f-mix").value);
  $("#f-plan").innerHTML = `This set: <b>${planned.ids.length}</b> questions — ${breakdown(planned.ids)}`
    + planned.notes.map((t) => `<br><span class="warn">⚠ ${esc(t)}; the rest are filled from other domains</span>`).join("")
    + (() => {  // 整个板块在题库里一道题都没有：比例只能在现有板块之间分，明确告诉用户
      if ($("#f-mix").value !== "sat" || $("#f-domain").value) return "";
      const have = new Set(allQ().map((q) => q.domain)), absent = DOMAINS.filter((d) => !have.has(d.name));
      return absent.length ? `<br><span class="warn">⚠ No ${absent.map((d) => esc(d.name)).join(", ")} questions in the bank yet; that share goes to the other domains for now</span>` : "";
    })();
}
["#f-domain", "#f-skill", "#f-diff", "#f-status", "#f-count", "#f-mix"].forEach((s) => $(s).addEventListener("change", () => {
  if (s === "#f-domain") fillSkills();
  updateAvail();
}));
$("#btn-start").onclick = () => {
  if (!planned) return;
  const ids = $("#f-order").value === "exam" ? examSort(planned.ids) : shuffle([...planned.ids]);
  startSession(ids, $("#f-mix").value === "sat" ? "SAT-proportion practice" : "Random practice");
};
// 模拟一个模块（读写 27 题 / 数学 22 题）：按比例、考试顺序；优先没做过的，不够再用做过的补
$("#btn-module").onclick = () => {
  const byQ = attemptsByQ(), per = SUBJ === "math" ? 22 : 27;
  const set = buildSet(allQ(), per, "sat", (q) => (qStatus(q.id, byQ) === "new" ? 0 : 1));
  startSession(examSort(set.ids), `${SUBJ === "math" ? "Math" : "R&W"} module simulation (${per} Qs)`);
};
function practiceSkill(skill) {
  // 优先：没做过的 → 做错的 → 其余，最多 10 道
  const byQ = attemptsByQ();
  const qs = allQ().filter((q) => q.skill === skill);
  const rank = { new: 0, wrong: 1, right: 2 };
  const ids = shuffle(qs).sort((a, b) => rank[qStatus(a.id, byQ)] - rank[qStatus(b.id, byQ)]).slice(0, 10).map((q) => q.id);
  startSession(ids, "Drill: " + skill);
}

// ---------- 做题 ----------
let timerId = null;
function stopTimer() { clearInterval(timerId); timerId = null; }
// 倒计时：从建议用时往下数，归零后只变红并显示超出时间，不做任何处理
function tick() {
  if (!session) return stopTimer();
  const used = Math.floor((Date.now() - session.cur.t0) / 1000);
  const target = session.cur.target;
  const left = target - used;
  const el = $("#q-timer");
  el.textContent = left >= 0 ? fmtTime(left) : "+" + fmtTime(-left);
  el.classList.toggle("warn", left >= 0 && left <= 15);
  el.classList.toggle("over", left < 0);
  $("#q-tbar").style.width = Math.max(0, (100 * left) / target) + "%";
}
function paceNote(sec, target) {
  const d = sec - target;
  return Math.abs(d) <= 5 ? "right on pace" : d > 0 ? `${d}s slower than suggested` : `${-d}s faster than suggested`;
}

// sid 不传 = 新开一轮；传入已有轮次 = 继续做这一轮剩下的题
function startSession(ids, title, sid) {
  if (!ids.length) return;
  if (VIEWING) { alert(`You're viewing ${VIEWING}'s records (read-only). Click “Back to my account” to practice.`); return; }
  if (!sid) {
    sid = "s" + Date.now();
    hist.sessions.push({ id: sid, title, started: Date.now() / 1000 | 0, qids: ids });
    api("/api/session", { id: sid, title, qids: ids }).catch((e) => alert("Couldn't save the session: " + e.message));
  }
  session = { sid, ids, title, i: 0, results: [], finished: false };
  show("quiz");
  renderQ();
}

function renderQ() {
  const q = bank.questions[session.ids[session.i]];
  session.cur = { sel: null, struck: new Set(), submitted: false, t0: Date.now(), target: targetSec(q) };
  $("#q-tlab").textContent = "Target " + fmtTime(session.cur.target);
  const flagged = hist.flags.includes(q.id);
  $("#q-meta").innerHTML = `<span class="tag">${esc(q.domain)}</span><span class="tag">${esc(q.skill)}</span><span class="tag ${esc(q.difficulty)}">${esc(q.difficulty)}</span>`;
  $("#q-flag").classList.toggle("on", flagged);
  $("#q-prog").style.width = pct(session.i, session.ids.length) + "%";
  $("#q-num").textContent = `${session.i + 1} / ${session.ids.length}`;
  $("#q-stem").innerHTML = stemHtml(q);
  $("#q-prompt").innerHTML = q.prompt;
  $("#q-choices").innerHTML = "ABCD".split("").filter((L) => q.choices[L] !== undefined).map((L) =>
    `<li class="choice" data-l="${L}"><span class="L">${L}</span><span class="T">${q.choices[L]}</span></li>`).join("");
  $("#q-choices").classList.remove("done");
  const spr = q.format === "spr";
  $(".split").classList.toggle("single", isMath(q));
  $("#q-choices").classList.toggle("hidden", spr);
  $("#q-spr").classList.toggle("hidden", !spr);
  $("#q-hint").textContent = spr ? "Type your answer and press Enter" : "Press A–D to choose · Enter to submit / next · Right-click a choice to cross it out";
  if (spr) {
    const inp = $("#q-spr-in");
    inp.value = ""; inp.disabled = false; inp.className = "";
    $("#q-spr-msg").textContent = "";
    setTimeout(() => inp.focus(), 0);
  }
  document.querySelectorAll(".choice").forEach((li) => {
    li.onclick = () => select(li.dataset.l);
    li.oncontextmenu = (e) => { e.preventDefault(); strike(li.dataset.l); };
  });
  $("#q-submit").disabled = true;
  $("#q-submit").classList.remove("hidden");
  $("#q-next").classList.add("hidden");
  $("#q-result").classList.add("hidden");
  stopTimer();
  tick();
  timerId = setInterval(tick, 250);
  window.scrollTo(0, 0);
}
function select(L) {
  const c = session.cur;
  if (c.submitted || bank.questions[session.ids[session.i]].format === "spr") return;
  c.sel = L; c.struck.delete(L);
  document.querySelectorAll(".choice").forEach((li) => {
    li.classList.toggle("sel", li.dataset.l === L);
    li.classList.toggle("x", c.struck.has(li.dataset.l));
  });
  $("#q-submit").disabled = false;
}
function strike(L) {
  const c = session.cur;
  if (c.submitted) return;
  c.struck.has(L) ? c.struck.delete(L) : c.struck.add(L);
  if (c.sel === L) { c.sel = null; $("#q-submit").disabled = true; }
  document.querySelectorAll(".choice").forEach((li) => {
    li.classList.toggle("x", c.struck.has(li.dataset.l));
    li.classList.toggle("sel", li.dataset.l === c.sel);
  });
}

function splitRationale(paras) {
  // 解析按 "Choice X is the best answer / is incorrect" 切成每个选项一段
  const seg = { intro: [] }; let cur = "intro";
  for (const p of paras) {
    const parts = p.split(/(?=Choice [A-D] is (?:the best answer|incorrect))/);
    for (const part of parts) {
      const m = part.match(/^Choice ([A-D]) is/);
      if (m) cur = m[1];
      (seg[cur] ||= []).push(part.trim());
    }
  }
  return seg;
}

// 判定 + 解析（做题时和回看时共用）
function explainHtml(q, choice, seconds, target) {
  if (q.format === "spr") {
    const ok = sprCorrect(choice, q.answers);
    return `
    <div class="verdict ${ok ? "ok" : "bad"}">${ok ? "✓ Correct" : "✗ Incorrect"} — you entered <code>${esc(choice)}</code>; correct answer: ${q.answers.map((a) => `<code>${esc(a)}</code>`).join(" or ")}
      <span class="muted" style="font-size:13px;font-weight:400"> · time ${fmtTime(seconds)}, target ${fmtTime(target)} (${paceNote(seconds, target)})</span></div>
    <div class="expl"><span class="lab">Explanation</span>${q.rationale.join(" ")}</div>`;
  }
  const correct = choice === q.answer;
  const seg = splitRationale(q.rationale);
  const block = (L, cls, lab) => seg[L] ? `<div class="expl ${cls}"><span class="lab">${lab}</span>${seg[L].join(" ")}</div>` : "";
  const others = "ABCD".split("").filter((L) => L !== q.answer && L !== choice);
  return `
    <div class="verdict ${correct ? "ok" : "bad"}">${correct ? "✓ Correct" : `✗ Incorrect — the answer is ${q.answer}`}
      <span class="muted" style="font-size:13px;font-weight:400"> · time ${fmtTime(seconds)}, target ${fmtTime(target)} (${paceNote(seconds, target)})</span></div>
    ${seg.intro.length ? `<div class="expl"><span class="lab">Explanation</span>${seg.intro.join(" ")}</div>` : ""}
    ${block(q.answer, "best", `Why ${q.answer} is right`)}
    ${correct ? "" : block(choice, "mine", `Why your choice ${choice} is wrong`)}
    ${others.some((L) => seg[L]) ? `<details class="others"><summary>Why the other choices are wrong (${others.join(", ")})</summary>${others.map((L) => block(L, "", `Choice ${L}`)).join("")}</details>` : ""}`;
}
const stemHtml = (q) => q.stem.map((b) => b.type === "img"
  ? `<img src="/${esc(b.src)}" ${b.w ? `class="mstem" style="width:${b.w}px"` : ""} alt="figure">` : `<p>${b.html}</p>`).join("");

// ---------- 填空题（SPR）：按官方 Bluebook 规则 ----------
// 正数最多 5 个字符、负数最多 6 个（含负号）；不能有 % $ 逗号；带分数要写成假分数或小数；
// 和答案在数值上相等即正确（3.50 = 7/2 = 3.5），但 0.666 ≠ .6666，与官方"不接受"的写法一致。
function parseNum(s) {
  let m = s.match(/^(-?)(\d+)\/(\d+)$/);
  if (m) return +m[3] ? { n: (m[1] ? -1 : 1) * +m[2], d: +m[3] } : null;
  m = s.match(/^(-?)(\d*)\.?(\d*)$/);
  if (!m || !(m[2] + m[3]) || (s.includes(".") === false && m[3])) return null;
  const frac = m[3] || "";
  return { n: (m[1] ? -1 : 1) * +((m[2] || "0") + frac), d: 10 ** frac.length };
}
function sprProblem(s) {
  if (!s) return "Enter an answer first";
  if (/[%$,]/.test(s)) return "Don't enter symbols like %, $, or commas";
  if (/\s/.test(s)) return "No spaces. Enter a mixed number (like 3 1/2) as 7/2 or 3.5";
  if (s.length > (s.startsWith("-") ? 6 : 5)) return "Too long: up to 5 characters for a positive answer, 6 for a negative one (including the sign). If a fraction doesn't fit, use a decimal truncated or rounded at the 4th digit";
  if (!parseNum(s)) return "Invalid format: use an integer, decimal, or fraction (e.g. -12, .75, 7/2)";
  return "";
}
function sprCorrect(s, keys) {
  const u = parseNum(s);
  return !!u && keys.some((k) => { const v = parseNum(k.replace(/^\+/, "")); return v && u.n * v.d === v.n * u.d; });
}
$("#q-spr-in").addEventListener("input", (e) => {
  const s = e.target.value.trim().replace(/[−–]/g, "-");
  $("#q-spr-msg").textContent = s ? sprProblem(s) : "";
  $("#q-submit").disabled = !s || !!sprProblem(s);
});
$("#q-spr-in").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  session && session.cur.submitted ? next() : submit();
});

async function submit() {
  const c = session.cur, q = bank.questions[session.ids[session.i]];
  if (q.format === "spr" && !c.submitted) {
    const s = $("#q-spr-in").value.trim().replace(/[−–]/g, "-");
    const err = sprProblem(s);
    if (err) { $("#q-spr-msg").textContent = err; return; }
    c.sel = s;
  }
  if (!c.sel || c.submitted) return;
  c.submitted = true; stopTimer();
  const seconds = Math.round((Date.now() - c.t0) / 1000);
  const correct = q.format === "spr" ? sprCorrect(c.sel, q.answers) : c.sel === q.answer;
  session.results.push({ qid: q.id, choice: c.sel, correct, seconds, target: c.target });
  try { await api("/api/attempt", { qid: q.id, choice: c.sel, correct, seconds, sid: session.sid }); hist.attempts.push({ qid: q.id, choice: c.sel, correct, seconds, sid: session.sid, ts: Date.now() / 1000 | 0 }); }
  catch (e) { alert("Couldn't save your answer: " + e.message); }

  $("#q-choices").classList.add("done");
  if (q.format === "spr") { $("#q-spr-in").disabled = true; $("#q-spr-in").className = correct ? "right" : "wrong"; }
  document.querySelectorAll(".choice").forEach((li) => {
    li.classList.remove("sel", "x");
    if (li.dataset.l === q.answer) li.classList.add("right");
    else if (li.dataset.l === c.sel) li.classList.add("wrong");
  });
  $("#q-result").innerHTML = explainHtml(q, c.sel, seconds, c.target);
  annotateVisible();
  $("#q-result").classList.remove("hidden");
  $("#q-submit").classList.add("hidden");
  $("#q-next").classList.remove("hidden");
  $("#q-next").textContent = session.i + 1 < session.ids.length ? "Next →" : "See results";
  $("#q-next").focus();
}
function next() {
  if (session.i + 1 < session.ids.length) { session.i++; renderQ(); }
  else finish();
}
function finish() {
  stopTimer();
  session.finished = true;
  openReview(session.sid);
}

$("#q-submit").onclick = submit;
$("#q-next").onclick = next;
$("#q-exit").onclick = () => {
  if (!session.results.length) { session = null; stopTimer(); show("home"); return; }
  finish();
};
$("#q-flag").onclick = async () => {
  const qid = session.ids[session.i];
  const on = !hist.flags.includes(qid);
  await api("/api/flag", { qid, flagged: on });
  hist.flags = on ? [...hist.flags, qid] : hist.flags.filter((x) => x !== qid);
  $("#q-flag").classList.toggle("on", on);
};
document.addEventListener("keydown", (e) => {
  if ($("#view-quiz").classList.contains("hidden") || !session || e.ctrlKey || e.metaKey || e.altKey) return;
  if (["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  const k = e.key.toUpperCase();
  const map = { A: "A", B: "B", C: "C", D: "D", 1: "A", 2: "B", 3: "C", 4: "D" };
  if (map[k]) { select(map[k]); e.preventDefault(); }
  else if (k === "ENTER") { e.preventDefault(); session.cur.submitted ? next() : submit(); }
  else if (k === "F") $("#q-flag").click();
});

// ---------- 统计 ----------
function barRow(name, sub, s, extra = "") {
  if (!s || !s.n) return `<div class="bar empty"><div class="name">${name}<small>${sub}</small></div><div class="track"></div><div class="num">${s && s.qs ? `not attempted (${s.qs} Qs)` : "none in bank"}</div></div>`;
  const a = pct(s.c, s.n);
  return `<div class="bar"><div class="name">${name}<small>${sub}</small></div>
    <div class="track"><div class="fill" style="width:${a}%;background:${accColor(a)}"></div></div>
    <div class="num"><b>${a}%</b> · ${s.c}/${s.n}${extra}</div></div>`;
}
function renderStats() {
  const st = skillStats();
  const all = st.ALL;
  if (!all || !all.n) {
    $("#view-stats").innerHTML = `<div class="card"><h2>Weak Areas</h2><p class="muted">No answers yet. Do a few questions first.</p></div>`;
    return;
  }
  const weak = weakest(st, 3);
  // 近 14 天
  const days = [];
  const today = new Date(); today.setHours(0, 0, 0, 0);
  for (let i = 13; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); days.push({ d, n: 0, c: 0 }); }
  for (const a of hist.attempts) {
    if (!inSubject(bank.questions[a.qid])) continue;
    const t = new Date(a.ts * 1000); t.setHours(0, 0, 0, 0);
    const x = days.find((y) => y.d.getTime() === t.getTime());
    if (x) { x.n++; if (a.correct) x.c++; }
  }
  const maxN = Math.max(1, ...days.map((x) => x.n));

  $("#view-stats").innerHTML = `
    <div class="card">
      <h2>Skills that need the most work</h2>
      <div class="weak">${weak.map((w) => `<div class="weakc" style="border-left-color:${accColor(pct(w.c, w.n))}">
        <div class="t">${esc(w.skill)}</div>
        <div class="d">${esc(w.domain || "")}</div>
        <div><b style="color:${accColor(pct(w.c, w.n))}">${pct(w.c, w.n)}%</b> correct (${w.c}/${w.n}) · avg ${Math.round(w.sec / w.n)}s</div>
        <div style="margin-top:8px"><button class="link" data-skill="${esc(w.skill)}">Drill this skill →</button></div></div>`).join("")}</div>
      <p class="muted" style="font-size:12px;margin:12px 0 0">Ranked by smoothed accuracy (correct+1)/(answered+2), so one or two misses don't make a skill look weakest.</p>
    </div>

    <div class="card">
      <h2>Domains</h2>
      <div class="bars">${DOMAINS.map((d) => barRow(esc(d.name), "", st["D:" + d.name])).join("")}</div>
    </div>

    <div class="card">
      <h2>Skills</h2>
      ${DOMAINS.map((d) => `<h3>${esc(d.name)}</h3>
        <div class="bars">${d.skills.map((sk) => { const s = st[sk]; return barRow(esc(sk), SKILL_CN[sk] || "", s, s && s.n ? ` · ${Math.round(s.sec / s.n)}s` : ""); }).join("")}</div>`).join("")}
    </div>

    <div class="card">
      <h2>By difficulty</h2>
      <div class="bars">${DIFFS.map((f) => barRow(f, DIFF_CN[f], st["F:" + f])).join("")}</div>
    </div>

    <div class="card">
      <h2>Questions per day (last 14 days)</h2>
      <div class="days">${days.map((x) => `<div class="${x.n ? "" : "zero"}" style="height:${(100 * x.n) / maxN}%" title="${x.d.getMonth() + 1}/${x.d.getDate()}: ${x.n} answered, ${x.c} correct"></div>`).join("")}</div>
      <div class="dayl">${days.map((x) => `<span>${x.d.getDate()}</span>`).join("")}</div>
    </div>`;
  document.querySelectorAll("[data-skill]").forEach((b) => (b.onclick = () => practiceSkill(b.dataset.skill)));
}

// ---------- 练习记录 ----------
const pad2 = (n) => String(n).padStart(2, "0");
const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtWhen(ts) {
  const d = new Date(ts * 1000);
  return `${WEEK[d.getDay()]}, ${MONTH[d.getMonth()]} ${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
// 汇总一轮：同一轮里同一题做了多次只算第一次
function sessionInfo(sess) {
  const seen = new Set(), rows = [];
  for (const a of hist.attempts) {
    if (a.sid !== sess.id || seen.has(a.qid) || !bank.questions[a.qid]) continue;
    seen.add(a.qid);
    rows.push({ ...a, q: bank.questions[a.qid], target: targetSec(bank.questions[a.qid]) });
  }
  const c = rows.filter((r) => r.correct).length;
  return {
    sess, rows, c, n: rows.length,
    secs: rows.reduce((t, r) => t + r.seconds, 0), target: rows.reduce((t, r) => t + r.target, 0),
    remaining: sess.qids.filter((id) => !seen.has(id) && bank.questions[id]),
    start: rows.length ? rows[0].ts - rows[0].seconds : sess.started,
    end: rows.length ? rows[rows.length - 1].ts : sess.started,
    skills: [...new Set(rows.map((r) => r.q.skill))],
  };
}
function sessionList() {
  return (hist.sessions || []).map(sessionInfo).filter((x) => x.n && inSubject(x.rows[0].q)).sort((a, b) => b.end - a.end);
}
function sessRow(x) {
  const a = pct(x.c, x.n);
  const dots = x.rows.map((r) => `<i class="${r.correct ? "" : "x"}" title="${r.qid}"></i>`).join("")
    + x.remaining.map(() => `<i class="n"></i>`).join("");
  return `<div class="sess" data-sid="${esc(x.sess.id)}">
    <div class="when">${fmtWhen(x.start)}<small>${x.sess.inferred ? "early record · grouped by time" : ""}</small></div>
    <div class="what"><b>${esc(x.sess.title)}</b>${x.remaining.length ? `<span class="pill warn">unfinished ${x.n}/${x.sess.qids.length}</span>` : ""}
      <small>${x.skills.map(esc).join(" · ")}</small><div class="dots">${dots}</div></div>
    <div class="acc" style="color:${accColor(a)}">${a}%<small>${x.c} / ${x.n} correct</small></div>
    <div class="tm">Time ${fmtTime(x.secs)}<br>Target ${fmtTime(x.target)}</div>
    <div class="arr">›</div></div>`;
}
function bindSessRows(root) {
  root.querySelectorAll("[data-sid]").forEach((el) => (el.onclick = () => openReview(el.dataset.sid)));
}
function renderRecent() {
  const list = sessionList().slice(0, 5);
  $("#recent").innerHTML = `<div class="row"><h2>Recent Sessions</h2>${list.length ? `<button class="link" id="to-hist">All history →</button>` : ""}</div>`
    + (list.length ? list.map(sessRow).join("") : `<p class="muted" style="margin:10px 0 0">No sessions yet. Every session you do shows up here; click one to review each question.</p>`);
  bindSessRows($("#recent"));
  if (list.length) $("#to-hist").onclick = () => show("history");
}

let histTab = "sessions";
document.querySelectorAll("#h-tabs button").forEach((b) => (b.onclick = () => { histTab = b.dataset.tab; renderHistory(); }));
function renderHistory() {
  document.querySelectorAll("#h-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === histTab));
  $("#h-sessions").classList.toggle("hidden", histTab !== "sessions");
  $("#h-attempts").classList.toggle("hidden", histTab !== "attempts");
  if (histTab === "sessions") {
    const list = sessionList();
    $("#h-sessions").innerHTML = list.length ? list.map(sessRow).join("") : `<p class="muted">No records yet.</p>`;
    bindSessRows($("#h-sessions"));
    return;
  }
  const onlyWrong = $("#h-wrong").checked;
  const list = [...hist.attempts].reverse().filter((a) => inSubject(bank.questions[a.qid]) && (!onlyWrong || !a.correct));
  if (!list.length) { $("#h-list").innerHTML = `<p class="muted">No records yet.</p>`; return; }
  $("#h-list").innerHTML = `<table><tr><th>When</th><th>Question</th><th>Skill</th><th>Difficulty</th><th>Answer</th><th>Time</th><th></th></tr>
    ${list.slice(0, 500).map((a) => {
      const q = bank.questions[a.qid] || { skill: "?", difficulty: "?", answer: "?" };
      return `<tr><td class="n">${fmtWhen(a.ts)}</td>
        <td><code>${a.qid}</code></td><td>${esc(q.skill)}</td><td>${q.difficulty}</td>
        <td class="${a.correct ? "ok" : "bad"}">${esc(a.choice)} ${a.correct ? "✓" : "✗ (" + q.answer + ")"}</td><td class="n">${fmtTime(a.seconds)}</td>
        <td>${a.sid ? `<button class="link" data-open="${esc(a.sid)}">Session</button> · ` : ""}${bank.questions[a.qid] ? `<button class="link" data-redo="${a.qid}">Redo</button>` : ""}</td></tr>`;
    }).join("")}</table>`;
  document.querySelectorAll("[data-redo]").forEach((b) => (b.onclick = () => startSession([b.dataset.redo], "Redo one question")));
  document.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => openReview(b.dataset.open)));
}
$("#h-wrong").onchange = renderHistory;

// 回看一轮练习：概况 + 每道题可展开看原题、你的选择、正确答案和解析
function openReview(sid) {
  const sess = hist.sessions.find((s) => s.id === sid);
  if (!sess) return;
  const x = sessionInfo(sess);
  if (!x.n) { session = null; show("home"); return; }
  const wrong = x.rows.filter((r) => !r.correct).map((r) => r.qid);
  const bySkill = {};
  for (const r of x.rows) { (bySkill[r.q.skill] ||= [0, 0]); bySkill[r.q.skill][1]++; if (r.correct) bySkill[r.q.skill][0]++; }
  const choiceList = (q, mine) => q.format === "spr"
    ? `<li class="choice ${sprCorrect(mine, q.answers) ? "right" : "wrong"}"><span class="T">You entered <b>${esc(mine)}</b> · correct answer ${q.answers.map(esc).join(" or ")}</span></li>`
    : "ABCD".split("").filter((L) => q.choices[L] !== undefined).map((L) =>
    `<li class="choice ${L === q.answer ? "right" : L === mine ? "wrong" : ""}"><span class="L">${L}</span><span class="T">${q.choices[L]}</span></li>`).join("");
  $("#view-summary").innerHTML = `
    <div class="card">
      <div class="row"><h2>${esc(sess.title)} · ${fmtWhen(x.start)}</h2>
        <button class="ghost" id="r-back">← All history</button></div>
      ${sess.inferred ? `<p class="muted" style="font-size:13px;margin:8px 0 0">Early record: sessions weren't tracked yet, so these answers were grouped automatically by time gaps.</p>` : ""}
      <div class="hero" style="margin-top:14px">
        <div class="tile"><div class="k">Score</div><div class="v" style="color:${accColor(pct(x.c, x.n))}">${x.c} / ${x.n}</div>
          <div class="s">${pct(x.c, x.n)}% correct${x.remaining.length ? ` · ${x.remaining.length} not done yet` : ""}</div></div>
        <div class="tile"><div class="k">Total time</div><div class="v">${fmtTime(x.secs)}</div><div class="s">Target ${fmtTime(x.target)} (${paceNote(x.secs, x.target)})</div></div>
      </div>
      <table><tr><th>Skill</th><th>Correct / Total</th></tr>
      ${Object.entries(bySkill).map(([k, [a, n]]) => `<tr><td>${esc(k)}</td><td class="n ${a === n ? "ok" : "bad"}">${a} / ${n}</td></tr>`).join("")}</table>
      <div class="actions" style="margin-top:16px">
        ${x.remaining.length ? `<button class="primary" id="r-cont">Finish the remaining ${x.remaining.length}</button>` : ""}
        ${wrong.length ? `<button class="${x.remaining.length ? "ghost" : "primary"}" id="r-redo">Redo wrong answers (${wrong.length})</button>` : ""}
        <button class="ghost" id="r-home">Back to home</button>
      </div>
    </div>
    <div class="card">
      <div class="row"><h2>Question-by-question review</h2><button class="link" id="r-all">Expand all</button></div>
      <p class="muted" style="font-size:13px;margin:6px 0 14px">Open any question to see the question, your answer, the correct answer, and the explanation.</p>
      ${x.rows.map((r, i) => `<details class="rq">
        <summary><span class="num">${i + 1}</span>
          <span>${esc(r.q.skill)} <span class="tag ${esc(r.q.difficulty)}">${r.q.difficulty}</span> <code class="muted">${r.qid}</code></span>
          <span class="tmc n ${r.seconds > r.target ? "bad" : "muted"}">${fmtTime(r.seconds)} / ${fmtTime(r.target)}</span>
          <span class="mark ${r.correct ? "ok" : "bad"}">${esc(r.choice)} ${r.correct ? "✓" : "✗"}</span></summary>
        <div class="rq-body">
          <article class="passage">${stemHtml(r.q)}</article>
          <div class="answer-pane"><p class="prompt" style="margin-top:0">${r.q.prompt}</p>
            <ol class="choices done">${choiceList(r.q, r.choice)}</ol>
            <div class="result">${explainHtml(r.q, r.choice, r.seconds, r.target)}</div>
            <div class="actions"><button class="ghost" data-redo1="${r.qid}">Redo this question</button></div></div>
        </div></details>`).join("")}
    </div>`;
  session = null; stopTimer();
  show("summary");
  annotateVisible();
  $("#r-back").onclick = () => show("history");
  $("#r-home").onclick = () => show("home");
  if (x.remaining.length) $("#r-cont").onclick = () => startSession(x.remaining, sess.title, sess.id);
  if (wrong.length) $("#r-redo").onclick = () => startSession(shuffle(wrong), "Redo wrong answers");
  $("#r-all").onclick = (e) => {
    const all = [...document.querySelectorAll("details.rq")], open = !all.every((d) => d.open);
    all.forEach((d) => (d.open = open));
    e.target.textContent = open ? "Collapse all" : "Expand all";
  };
  document.querySelectorAll("[data-redo1]").forEach((b) => (b.onclick = () => startSession([b.dataset.redo1], "Redo one question")));
}

// ---------- 题库 / 导入 ----------
function renderBank() {
  const qs = allQ();
  const cnt = {};
  for (const q of qs) { const k = q.domain + "|" + q.skill; (cnt[k] ||= { Easy: 0, Medium: 0, Hard: 0 })[q.difficulty]++; }
  $("#bank-summary").innerHTML = `<table><tr><th>Domain</th><th>Skill</th><th>Easy</th><th>Medium</th><th>Hard</th><th>Total</th></tr>
    ${DOMAINS.flatMap((d) => d.skills.map((sk) => {
      const c = cnt[d.name + "|" + sk] || { Easy: 0, Medium: 0, Hard: 0 };
      const t = c.Easy + c.Medium + c.Hard;
      return `<tr class="${t ? "" : "muted"}"><td>${esc(d.name)}</td><td>${esc(sk)}</td><td class="n">${c.Easy}</td><td class="n">${c.Medium}</td><td class="n">${c.Hard}</td><td class="n"><b>${t}</b></td></tr>`;
    })).join("")}
    <tr><td colspan="5"><b>Total</b></td><td class="n"><b>${qs.length}</b></td></tr></table>`;
  if (CLOUD) { renderMyData(); return; }
  $("#bank-imports").innerHTML = bank.imports.length ? `<table><tr><th>When</th><th>File</th><th>New</th><th>Updated</th><th>Skipped (no answer)</th></tr>
    ${[...bank.imports].reverse().map((i) => `<tr><td>${i.time}</td><td>${esc(i.file)}</td><td class="n">${i.new}</td><td class="n">${i.updated}</td><td class="n">${i.skipped}</td></tr>`).join("")}</table>`
    : `<p class="muted">Nothing imported yet.</p>`;
}
async function importFiles(files) {
  for (const f of files) {
    const div = document.createElement("div");
    div.className = "log"; div.textContent = `Importing ${f.name} …`;
    $("#imp-log").prepend(div);
    try {
      const r = await fetch("/api/import", { method: "POST", headers: { "X-Filename": encodeURIComponent(f.name) }, body: f });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      div.className = "log " + (j.new + j.updated ? "ok" : "bad");
      div.textContent = `${f.name}: ${j.new} new, ${j.updated} updated` + (j.skipped ? `, ${j.skipped} skipped (no answers in the PDF; export with answers and rationales checked)` : "") + `. ${j.total} questions in the bank.`;
    } catch (e) {
      div.className = "log bad"; div.textContent = `${f.name} failed to import: ${e.message}`;
    }
  }
  await reload();
  renderBank();
}
$("#file").onchange = (e) => { importFiles([...e.target.files]); e.target.value = ""; };
const drop = $("#drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault(); drop.classList.remove("over");
  importFiles([...e.dataTransfer.files].filter((f) => f.name.toLowerCase().endsWith(".pdf")));
});

// ---------- 我的数据（仅公开网站）：备份 / 恢复 / 清空浏览器里的记录 ----------
function renderMyData() {
  const L = LOCAL, h = L.history;
  $("#my-summary").textContent = h.attempts.length || L.vocab.words.length || h.flags.length
    ? `In your account: ${h.attempts.length} answers (${new Set(h.attempts.map((a) => a.qid)).size} questions) · ${h.sessions.length} sessions · ${h.flags.length} flagged · ${L.vocab.words.length} words`
    : "Nothing saved in your account yet.";
}
function myLog(text, ok) {
  const div = document.createElement("div");
  div.className = "log " + (ok ? "ok" : "bad"); div.textContent = text;
  $("#my-log").prepend(div);
}
// 只保留形状正确的记录，防止导入格式不对的文件把页面弄坏
function cleanHistory(h) {
  const str = (v) => (typeof v === "string" ? v : String(v ?? ""));
  const out = emptyHist();
  for (const a of Array.isArray(h?.attempts) ? h.attempts : []) {
    if (!a || !a.qid) continue;
    out.attempts.push({ qid: str(a.qid), choice: str(a.choice), correct: !!a.correct,
      seconds: Math.max(0, a.seconds | 0), ts: a.ts | 0, sid: str(a.sid) });
  }
  out.flags = (Array.isArray(h?.flags) ? h.flags : []).map(str);
  for (const s of Array.isArray(h?.sessions) ? h.sessions : []) {
    if (!s || !s.id) continue;
    out.sessions.push({ id: str(s.id), title: str(s.title), started: s.started | 0,
      qids: (Array.isArray(s.qids) ? s.qids : []).map(str), ...(s.inferred ? { inferred: true } : {}) });
  }
  return out;
}
function cleanVocab(v) {
  const str = (x) => (typeof x === "string" ? x : String(x ?? ""));
  return { words: (Array.isArray(v?.words) ? v.words : []).filter((w) => w && w.word).map((w, i) => ({
    id: str(w.id || "w" + Date.now() + i), word: str(w.word), meaning: str(w.meaning), note: str(w.note),
    qid: str(w.qid), added: str(w.added || nowStr()), updated: str(w.updated || w.added || nowStr()) })) };
}
$("#my-export").onclick = () => {
  const L = LOCAL;
  download(`SAT-practice-backup_${today()}.json`,
    JSON.stringify({ app: "sat-practice", version: 1, exported: nowStr(), history: L.history, vocab: L.vocab }), "application/json");
};
// 接受三种文件：本站导出的备份；本地版的 data/history.json；本地版的 data/vocab.json
$("#my-import").onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (VIEWING) return myLog("Go back to your own account first.", false);
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    const h = j.history || (j.attempts ? j : null), v = j.vocab || (j.words ? j : null);
    if (!h && !v) throw new Error("This isn't an SAT Practice backup file");
    const what = [h && "answer history", v && "word list"].filter(Boolean).join(" and ");
    if (!confirm(`Replace the ${what} in your account with the one in ${f.name}?`)) return;
    if (h) LOCAL.history = cleanHistory(h);
    if (v) LOCAL.vocab = cleanVocab(v);
    await localSave();
    await reload();
    renderBank(); renderVocab();
    myLog(`Imported ${f.name}: ` + [h && `${LOCAL.history.attempts.length} answers`, v && `${LOCAL.vocab.words.length} words`].filter(Boolean).join(", "), true);
  } catch (err) { myLog(`${f.name} failed to import: ${err.message}`, false); }
};
$("#my-clear").onclick = async () => {
  if (VIEWING) return myLog("Go back to your own account first.", false);
  if (!confirm("Delete all answers, flags, and words saved in your account? This can't be undone (export a backup first).")) return;
  LOCAL = { history: emptyHist(), vocab: { words: [] } };
  await localSave();
  await reload();
  renderBank(); renderVocab();
  myLog("Cleared.", true);
};
if (CLOUD) {
  $("#card-mydata").classList.remove("hidden");
  $("#card-import").classList.add("hidden");
  $("#card-imports").classList.add("hidden");
  document.querySelector('#nav button[data-view="bank"]').textContent = "Question Bank / My Data";
}


// ---------- 单词本（左侧抽屉） ----------
let vocab = { words: [] };
let vocabQuery = "";
const drawer = $("#vocab");

function openVocab(prefill) {
  drawer.classList.add("open");
  $("#vocab-tab").classList.add("hidden");
  renderVocab();
  if (prefill) {
    $("#v-word").value = prefill;
    $("#v-meaning").value = "";
    $("#v-note").value = "";
    const old = vocab.words.find((w) => w.word.toLowerCase() === prefill.toLowerCase());
    if (old) { $("#v-meaning").value = old.meaning; $("#v-note").value = old.note || ""; }
    $("#v-meaning").focus();
  } else {
    $("#v-word").focus();
  }
}
function closeVocab() {
  drawer.classList.remove("open");
  $("#vocab-tab").classList.remove("hidden");
  document.activeElement?.blur();
}
$("#vocab-tab").onclick = () => openVocab();
$("#v-close").onclick = closeVocab;

async function vocabOp(body) {
  const r = await api("/api/vocab", body);
  vocab = r.vocab;
  renderVocab();
  annotateVisible();
  return r.result;
}
$("#v-form").onsubmit = async (e) => {
  e.preventDefault();
  const word = $("#v-word").value.trim(), meaning = $("#v-meaning").value.trim();
  if (!word) return $("#v-word").focus();
  if (!meaning) return $("#v-meaning").focus();
  const qid = session && session.ids ? session.ids[session.i] : "";
  try {
    const res = await vocabOp({ action: "add", word, meaning, note: $("#v-note").value.trim(), qid });
    $("#v-msg").textContent = res === "added" ? `Added “${word}”` : `“${word}” was already in your list; the new meaning was merged in`;
    $("#v-form").reset();
    $("#v-word").focus();
  } catch (err) { $("#v-msg").textContent = "Couldn't save: " + err.message; }
};
$("#v-search").oninput = (e) => { vocabQuery = e.target.value.trim().toLowerCase(); renderVocab(); };

// 导出：有搜索词时只导出搜索结果，否则导出全部（按添加顺序）
function vocabForExport() {
  return vocab.words.filter((w) => !vocabQuery || (w.word + " " + w.meaning + " " + (w.note || "")).toLowerCase().includes(vocabQuery));
}
function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const today = () => { const d = new Date(); return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`; };
$("#v-exp-csv").onclick = () => {
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["Word", "Meaning", "Note", "Source question", "Added"], ...vocabForExport().map((w) => [w.word, w.meaning, w.note, w.qid, w.added])];
  // 开头加 BOM，Excel 打开中文不乱码
  download(`SAT-words_${today()}.csv`, "\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n"), "text/csv;charset=utf-8");
};
$("#v-exp-txt").onclick = () => {
  const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
  download(`SAT-words_${today()}.txt`, vocabForExport().map((w) => `${clean(w.word)}\t${clean(w.meaning)}`).join("\r\n"), "text/plain;charset=utf-8");
};

function renderVocab() {
  const all = [...vocab.words].reverse();
  const list = vocabQuery ? all.filter((w) => (w.word + " " + w.meaning + " " + (w.note || "")).toLowerCase().includes(vocabQuery)) : all;
  $("#v-count").textContent = vocab.words.length;
  $("#v-exp-scope").textContent = vocabQuery ? ` (${list.length} search results)` : ` (all ${vocab.words.length})`;
  $("#v-list").innerHTML = list.length ? list.map((w) => `
    <li data-id="${w.id}">
      <div class="vw"><b>${esc(w.word)}</b><span class="vm">${esc(w.meaning)}</span></div>
      ${w.note ? `<div class="vn">${esc(w.note)}</div>` : ""}
      <div class="vmeta">${esc(w.added.slice(5))}${w.qid ? ` · from question <code>${esc(w.qid)}</code>` : ""}
        <span class="vact"><button class="link" data-edit>Edit</button> <button class="link" data-del>Delete</button></span></div>
    </li>`).join("")
    : `<li class="empty">${vocab.words.length ? "No matching words" : "No words yet.<br>Type one above, or select a word in a question and click “+ Words”."}</li>`;
  $("#v-list").querySelectorAll("li[data-id]").forEach((li) => {
    const w = vocab.words.find((x) => x.id === li.dataset.id);
    li.querySelector("[data-del]").onclick = async () => {
      if (!confirm(`Delete “${w.word}” from your word list?`)) return;
      await vocabOp({ action: "delete", id: w.id });
    };
    li.querySelector("[data-edit]").onclick = () => {
      li.innerHTML = `<form class="vedit">
        <input name="word" value="${esc(w.word)}" placeholder="English">
        <input name="meaning" value="${esc(w.meaning)}" placeholder="Meaning">
        <input name="note" value="${esc(w.note || "")}" placeholder="Note (optional)">
        <div><button class="primary sm">Save</button> <button type="button" class="ghost sm" data-cancel>Cancel</button></div></form>`;
      const f = li.querySelector("form");
      f.meaning.focus();
      f.querySelector("[data-cancel]").onclick = renderVocab;
      f.onsubmit = async (e) => {
        e.preventDefault();
        if (!f.word.value.trim() || !f.meaning.value.trim()) return;
        await vocabOp({ action: "update", id: w.id, word: f.word.value, meaning: f.meaning.value, note: f.note.value });
      };
    };
  });
}

// 选中题目里的词 → 浮出“＋ 单词本”
const selBtn = $("#sel-add");
document.addEventListener("mouseup", (e) => {
  if (e.target === selBtn || drawer.contains(e.target)) return;
  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim().replace(/\s+/g, " ") : "";
    const inContent = sel && sel.rangeCount && sel.anchorNode && sel.anchorNode.parentElement?.closest(".passage, .answer-pane, .result");
    if (!inContent || !/^[A-Za-z][A-Za-z'’\- ]{0,40}$/.test(text) || text.split(" ").length > 4) { selBtn.classList.add("hidden"); return; }
    const r = sel.getRangeAt(0).getBoundingClientRect();
    selBtn.style.left = Math.min(window.innerWidth - 110, r.left + r.width / 2 - 45) + "px";
    selBtn.style.top = (r.top + window.scrollY - 38) + "px";
    selBtn.dataset.word = text.replace(/[’']s$/, "");
    selBtn.classList.remove("hidden");
  }, 0);
});
selBtn.onmousedown = (e) => e.preventDefault();
selBtn.onclick = () => { selBtn.classList.add("hidden"); openVocab(selBtn.dataset.word); };
document.addEventListener("scroll", () => selBtn.classList.add("hidden"), true);

// ` 键开关单词本；Esc 关闭
document.addEventListener("keydown", (e) => {
  const typing = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName);
  if (e.key === "Escape" && drawer.classList.contains("open")) { closeVocab(); return; }
  if (e.key === "`" && !typing && !e.ctrlKey && !e.altKey && !e.metaKey) {
    e.preventDefault(); e.stopImmediatePropagation();
    drawer.classList.contains("open") ? closeVocab() : openVocab();
  }
}, true);


// ---------- 生词注释：提交后，在原文/问题/选项里出现的生词后面加上（中文） ----------
// 词形：fossilize 也匹配 fossilized/fossilizes，arduous 也匹配 arduously；词组按整体匹配，空格数不限。
function wordForms(word) {
  const toks = word.toLowerCase().trim().split(/\s+/).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const last = toks.pop(), raw = word.toLowerCase().trim().split(/\s+/).pop();
  const sfx = "(?:s|es|ed|d|ing|ly|er|ers|est|ness|ment|ments)?";
  const alts = [last + sfx];
  if (/^[a-z]{3,}e$/.test(raw)) alts.push(last.slice(0, -1) + "(?:ing|ed|er|ers|est|ation|ations|ity)");
  if (/^[a-z]{3,}te$/.test(raw)) alts.push(last.slice(0, -1) + "(?:ion|ions|ive|ively)");  // mitigate → mitigation
  if (/^[a-z]{2,}[^aeiou]y$/.test(raw)) alts.push(last.slice(0, -1) + "(?:ies|ied|ier|iest|ily|iness)");
  if (/^[a-z]*[^aeiou][aeiou][bdgmnprt]$/.test(raw)) alts.push(last + raw.slice(-1) + "(?:ed|ing|er|ers)");  // stop → stopped
  return (toks.length ? toks.join("\\s+") + "\\s+" : "") + "(?:" + alts.join("|") + ")";
}
function vocabMatchers() {
  return vocab.words.filter((w) => w.word && w.meaning)
    .map((w) => ({ w, re: new RegExp(`(?<![A-Za-z])(?:${wordForms(w.word)})(?![A-Za-z])`, "i") }))
    .sort((a, b) => b.w.word.length - a.w.word.length);   // 词组/长词优先
}
function unannotate(el) {
  el.querySelectorAll(".vgloss").forEach((g) => g.remove());
  el.querySelectorAll(".vhit").forEach((h) => h.replaceWith(...h.childNodes));
  el.normalize();
}
// 每个区块（原文 / 问题 / 每个选项）里，同一个词只在第一次出现时注释
function annotateBlock(el, matchers) {
  unannotate(el);
  if (!matchers.length) return;
  const seen = new Set(), nodes = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (let node of nodes) {
    for (;;) {
      let best = null;
      for (const m of matchers) {
        if (seen.has(m.w.id)) continue;
        const r = m.re.exec(node.nodeValue);
        if (r && (!best || r.index < best.r.index)) best = { m, r };
      }
      if (!best) break;
      seen.add(best.m.w.id);
      const after = node.splitText(best.r.index);
      const rest = after.splitText(best.r[0].length);
      const hit = document.createElement("span");
      hit.className = "vhit";
      hit.title = `Word list: ${best.m.w.word} — ${best.m.w.meaning}`;
      after.replaceWith(hit);
      hit.append(after);
      const g = document.createElement("span");
      g.className = "vgloss";
      g.textContent = ` (${best.m.w.meaning})`;
      hit.append(g);
      node = rest;
    }
  }
}
function quizBlocks() {
  return [$("#q-stem"), $("#q-prompt"), ...document.querySelectorAll("#q-choices .T")];
}
function reviewBlocks() {
  return [...document.querySelectorAll("#view-summary .rq-body .passage, #view-summary .rq-body .prompt, #view-summary .rq-body .choice .T")];
}
function annotateVisible() {
  const ms = vocabMatchers();
  if (session && session.cur && session.cur.submitted && !$("#view-quiz").classList.contains("hidden")) quizBlocks().forEach((el) => annotateBlock(el, ms));
  if (!$("#view-summary").classList.contains("hidden")) reviewBlocks().forEach((el) => annotateBlock(el, ms));
}

applySubject();
// ---------- 启动 ----------
function boot() {
  $("#hero").innerHTML = `<div class="tile"><div class="k">Loading questions…</div><div class="s">The first load takes a few seconds</div></div>`;
  return reload().then(() => show(allQ().length ? "home" : "bank"))
    .catch((e) => { $("#hero").innerHTML = `<div class="tile"><div class="k">Failed to load</div><div class="s">${esc(e.message)}. Please refresh.</div></div>`; });
}

// ---------- 登录（仅网站模式） ----------
function showLogin() {
  session = null; stopTimer();
  $("#login").classList.remove("hidden");
  $("#who").classList.add("hidden");
  setTimeout(() => $("#login-user").focus(), 0);
}
function signedIn(name, admin) {
  $("#nav-admin").classList.toggle("hidden", !admin);
  $("#login").classList.add("hidden");
  $("#who-name").textContent = name;
  $("#who").classList.remove("hidden");
  LOCAL = null;
  return boot();
}
$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("#login-form button"), msg = $("#login-msg");
  btn.disabled = true; msg.textContent = "Signing in…";
  try {
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: $("#login-user").value, password: $("#login-pass").value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Sign-in failed (HTTP " + r.status + ")");
    $("#login-pass").value = ""; msg.textContent = "";
    await signedIn(j.user, j.admin);
  } catch (err) { msg.textContent = err.message; }
  finally { btn.disabled = false; }
};
$("#logout").onclick = async () => {
  if (session && !session.finished && !confirm("You're in the middle of a session. Sign out anyway? (Submitted answers are kept.)")) return;
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  location.reload();
};

// ---------- 管理员：Students 页 + 只读查看某个学生的记录 ----------
// 查看时把 hist / vocab 换成该学生的数据，现有的 Weak Areas / History / 逐题回看页面直接复用；
// 期间任何写操作都会被 localApi 拦下，不会改动任何人的数据。
let VIEWING = null;
async function renderAdmin() {
  const el = $("#view-admin");
  el.innerHTML = `<div class="card"><h2>Students</h2><p class="muted">Loading…</p></div>`;
  try {
    const r = await fetch("/api/admin/users");
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    el.innerHTML = `<div class="card"><h2>Students</h2>
      <table><tr><th>User</th><th>Questions</th><th>Answers</th><th>Accuracy</th><th>Last 7 days</th><th>Last active</th><th></th></tr>
      ${j.users.map((u) => `<tr><td><b>${esc(u.display)}</b>${u.admin ? ` <span class="muted">admin</span>` : ""}</td>
        <td class="n">${u.questions}</td><td class="n">${u.answers}</td>
        <td class="n"${u.answers ? ` style="color:${accColor(pct(u.correct, u.answers))}"` : ""}>${u.answers ? pct(u.correct, u.answers) + "%" : "—"}</td>
        <td class="n">${u.week}</td><td>${u.last ? fmtWhen(u.last) : "never"}</td>
        <td><button class="link" data-view-user="${esc(u.username)}">View records →</button> ·
          <button class="link" data-reset-user="${esc(u.display)}">Reset password</button></td></tr>`).join("")}</table>
      <div id="adm-reset"></div>
      <p class="muted" style="font-size:13px;margin:12px 0 0">“View records” shows that student's Weak Areas, History, and question-by-question reviews (read-only). Use the Reading &amp; Writing / Math switch to see each subject.</p></div>
      <div class="card"><h2>Create an account</h2>
        <form id="adm-new" class="admform" autocomplete="off">
          <input name="username" placeholder="Username" autocapitalize="none" spellcheck="false">
          <input name="password" placeholder="Password" autocomplete="new-password">
          <label class="inline"><input type="checkbox" name="admin"> Admin (can see everyone's records and create accounts)</label>
          <button class="primary">Create</button>
        </form>
        <p class="muted" style="font-size:13px;margin:8px 0 0">Usernames aren't case-sensitive when signing in. Passwords need at least 4 characters.</p>
        <div id="adm-log"></div></div>`;
    el.querySelectorAll("[data-view-user]").forEach((b) => (b.onclick = () => viewAs(b.dataset.viewUser)));
    el.querySelectorAll("[data-reset-user]").forEach((b) => (b.onclick = () => resetForm(b.dataset.resetUser)));
    $("#adm-new").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const ok = await adminPost("/api/admin/users", { username: f.username.value.trim(), password: f.password.value, admin: f.admin.checked });
      if (ok) { await renderAdmin(); adminLog(`Created “${f.username.value.trim()}”. Send them the site link with their username and password.`, true); }
    };
  } catch (e) {
    el.innerHTML = `<div class="card"><h2>Students</h2><p class="bad">Couldn't load: ${esc(e.message)}</p></div>`;
  }
}
function adminLog(text, ok) {
  const div = document.createElement("div");
  div.className = "log " + (ok ? "ok" : "bad"); div.textContent = text;
  $("#adm-log")?.prepend(div);
}
async function adminPost(path, body) {
  try {
    const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "HTTP " + r.status);
    return true;
  } catch (e) { adminLog(e.message, false); return false; }
}
function resetForm(name) {
  $("#adm-reset").innerHTML = `<form class="admform" autocomplete="off" style="margin-top:12px">
    <b>New password for ${esc(name)}:</b>
    <input name="password" placeholder="New password" autocomplete="new-password">
    <button class="primary sm">Save</button> <button type="button" class="ghost sm" data-cancel>Cancel</button></form>`;
  const f = $("#adm-reset form");
  f.password.focus();
  f.querySelector("[data-cancel]").onclick = () => ($("#adm-reset").innerHTML = "");
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (await adminPost("/api/admin/password", { username: name, password: f.password.value })) {
      $("#adm-reset").innerHTML = "";
      adminLog(`Password for “${name}” changed. Their devices are signed out and need the new password.`, true);
    }
  };
}
async function viewAs(username) {
  const r = await fetch("/api/admin/data?user=" + encodeURIComponent(username));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { $("#view-admin").insertAdjacentHTML("afterbegin", `<div class="log bad">${esc(j.error || "HTTP " + r.status)}</div>`); return; }
  VIEWING = j.user;
  hist = { ...emptyHist(), ...(j.data.history || {}) };
  vocab = { words: [], ...(j.data.vocab || {}) };
  $("#viewing-name").textContent = j.user;
  $("#viewing").classList.remove("hidden");
  renderVocab();
  show("stats");
}
async function stopViewing() {
  VIEWING = null;
  $("#viewing").classList.add("hidden");
  await reload();
  renderVocab();
  show("admin");
}
$("#viewing-exit").onclick = stopViewing;

if (CLOUD) {
  fetch("/api/me").then((r) => (r.ok ? r.json().then((j) => signedIn(j.user, j.admin)) : showLogin()))
    .catch(() => showLogin());
} else boot();
