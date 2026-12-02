// Drafts ("Try it, no account"): making, opening, limits, claiming, clean-up. Fake Supabase on :4558, server on :3018.
const http = require("http");
const crypto = require("crypto");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const KID = "test-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig" };
function signFor(id, email, opts = {}) { const h = Buffer.from(JSON.stringify({ alg: "ES256", kid: opts.kid || KID, typ: "JWT" })).toString("base64url"); const p = Buffer.from(JSON.stringify({ sub: id, email, role: "authenticated", aud: "authenticated", iss: opts.iss || "http://localhost:" + (process.env.FAKE_PORT || 4558) + "/auth/v1", exp: Math.floor(Date.now() / 1000) + (opts.exp || 3600) })).toString("base64url"); const sig = crypto.sign("sha256", Buffer.from(h + "." + p), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url"); return h + "." + p + "." + sig; }
const { spawn } = require("child_process");
const path = require("path");
const dir = process.argv[2] || path.join(__dirname, "..");
const WebSocket = require(path.join(dir, "node_modules/ws"));
const PUB = "sb_publishable_test", SECRET = "sb_secret_test";
const U = { ana: "00000000-0000-0000-0000-00000000000a", ben: "00000000-0000-0000-0000-00000000000b", cara: "00000000-0000-0000-0000-00000000000c" };
const users = { "tok-ana": { id: U.ana, email: "ana@example.test" }, "tok-ben": { id: U.ben, email: "ben@example.test" }, "tok-cara": { id: U.cara, email: "Cara@Example.test" } };
const seed = JSON.parse(require("fs").readFileSync(path.join(dir, "seed-schema.json"), "utf8"));
const db = {
  boards: [{ id: "main", data: seed, updated_at: "2026-11-29T00:00:00Z" }, { id: "oldone", data: { name: "Ana's old canvas", owner: U.ana, entities: {}, attrs: {}, links: {} }, updated_at: "2026-11-28T00:00:00Z" }],
  canvas_members: [{ canvas_id: "main", user_id: U.ana, role: "admin", created_at: "1" }],
  canvas_invites: [], canvas_requests: [], api_tokens: [], canvas_versions: [],
  profiles: [{ id: U.ana, display_name: "Ana", color: "#7a4fd1", avatar_url: "https://lh3.googleusercontent.com/a/ana-photo=s96-c" }, { id: U.ben, display_name: "Ben", color: "#c2410c", avatar_url: "https://tracker.example/pixel.png" }, { id: U.cara, display_name: "Cara", color: "#2f7d32" }],
};
const keys = { boards: ["id"], canvas_members: ["canvas_id", "user_id"], canvas_invites: ["canvas_id", "email"], canvas_requests: ["canvas_id", "user_id"], api_tokens: ["id"], canvas_versions: ["id"] };
function filters(u) {
  const f = [];
  for (const [k, v] of u.searchParams) {
    if (["select", "order", "on_conflict", "limit"].includes(k)) continue;
    const val = (r) => k.includes("->>") ? (r[k.split("->>")[0]] || {})[k.split("->>")[1]] : r[k];
    if (v.startsWith("eq.")) f.push((r) => String(val(r)) === v.slice(3));
    else if (v === "not.is.null") f.push((r) => val(r) != null);
    else if (v.startsWith("lt.")) f.push((r) => val(r) != null && String(val(r)) < v.slice(3));
    else if (v.startsWith("in.")) { const set = v.slice(4, -1).split(",").map((x) => x.replace(/"/g, "")); f.push((r) => set.includes(String(r[k]))); }
  }
  return (r) => f.every((fn) => fn(r));
}
function project(row, select) {
  if (!select) return row;
  const out = {};
  for (const part of select.split(",")) {
    const m = part.match(/^(?:(\w+):)?(\w+)(?:->>(\w+))?$/);
    if (!m) continue;
    const [, alias, col, key] = m;
    out[alias || col] = key ? (row[col] && row[col][key] != null ? String(row[col][key]) : null) : row[col];
  }
  return out;
}
const fake = http.createServer((req, res) => {
  let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const bearer = String(req.headers.authorization || "").replace("Bearer ", "");
    const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (u.pathname === "/auth/v1/.well-known/jwks.json") return json(200, { keys: [jwk] });
    if (u.pathname === "/auth/v1/user") return users[bearer] && req.headers.apikey === PUB ? json(200, users[bearer]) : json(401, {});
    const table = u.pathname.replace("/rest/v1/", "");
    if (table === "profiles" && req.headers.apikey === PUB) { if (!users[bearer]) return json(401, {}); return json(200, db.profiles.filter(filters(u)).map((r) => project(r, u.searchParams.get("select")))); }
    if (table === "rpc/find_collaborators") { // stand-in for the database function in supabase-collaborators.sql
      if (req.headers.apikey !== SECRET) return json(401, {});
      const b = JSON.parse(body || "{}");
      const mine = db.canvas_members.filter((m) => m.user_id === b.p_user).map((m) => m.canvas_id);
      const ids = new Set(db.canvas_members.filter((m) => mine.includes(m.canvas_id) && m.user_id !== b.p_user).map((m) => m.user_id));
      const q = String(b.p_query || "").toLowerCase();
      const out = [...ids].map((id) => { const usr = Object.values(users).find((x) => x.id === id) || {}; const p = db.profiles.find((x) => x.id === id) || {}; return { id, email: usr.email, display_name: p.display_name, color: p.color, avatar_url: p.avatar_url }; })
        .filter((r) => !q || String(r.email || "").toLowerCase().startsWith(q) || String(r.display_name || "").toLowerCase().includes(q));
      return json(200, out.slice(0, b.p_limit || 8));
    }
    if (req.headers.apikey !== SECRET || !db[table]) return json(401, { table });
    if (req.method === "GET") {
      const sel = u.searchParams.get("select") || "";
      const emb = sel.match(/(\w+):boards\(([^)]*)\)/);
      if (emb) {
        const rest = sel.replace(emb[0], "").replace(/,,/g, ",").replace(/^,|,$/g, "");
        return json(200, db[table].filter(filters(u)).map((r) => { const b = db.boards.find((x) => x.id === r.canvas_id); return { ...project(r, rest), [emb[1]]: b ? project(b, emb[2]) : null }; }));
      }
      return json(200, db[table].filter(filters(u)).map((r) => project(r, sel)));
    }
    if (req.method === "DELETE") {
      const keep = db[table].filter((r) => !filters(u)(r));
      if (table === "boards") { const gone = db.boards.filter(filters(u)).map((b) => b.id); for (const t of ["canvas_members", "canvas_invites", "canvas_requests"]) db[t] = db[t].filter((r) => !gone.includes(r.canvas_id)); }
      db[table] = keep; res.writeHead(204); return res.end();
    }
    if (req.method === "POST") {
      const row = JSON.parse(body); const k = keys[table];
      if (table === "api_tokens" || table === "canvas_versions") row.id = row.id || require("crypto").randomUUID();
      const i = db[table].findIndex((r) => k.every((c) => r[c] === row[c]));
      let saved;
      if (i >= 0) { if (!(req.headers.prefer || "").includes("ignore-duplicates")) db[table][i] = { ...db[table][i], ...row }; saved = db[table][i]; } else { saved = { created_at: new Date().toISOString(), ...row }; db[table].push(saved); }
      if ((req.headers.prefer || "").includes("return=representation")) return json(201, [saved]);
      res.writeHead(201); return res.end();
    }
    if (req.method === "PATCH") { const patchBody = JSON.parse(body); db[table].filter(filters(u)).forEach((r) => Object.assign(r, patchBody)); res.writeHead(204); return res.end(); }
    json(400, {});
  });
}).listen(4558);

const env = { ...process.env, PORT: "3018", SUPABASE_URL: "http://localhost:4558", SUPABASE_SERVICE_ROLE_KEY: SECRET, SUPABASE_PUBLISHABLE_KEY: PUB };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const base = "http://localhost:3018";
const api = async (method, p, who, body) => { const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer tok-" + who }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
function sock(who, board) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3018/ws" + (board ? "?board=" + board : "")), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: "tok-" + who })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); };
// ---- drafts ----
const OLD = new Date(Date.now() - 31 * 86400000).toISOString(), RECENT = new Date(Date.now() - 2 * 86400000).toISOString();
db.boards.push({ id: "olddraft", data: { name: "x", draft: { key: "h", touched: OLD }, entities: {}, attrs: {}, links: {} }, updated_at: OLD });
db.boards.push({ id: "newdraft", data: { name: "y", draft: { key: "h", touched: RECENT }, entities: {}, attrs: {}, links: {} }, updated_at: RECENT });
db.boards.push({ id: "oldnormal", data: { name: "z", owner: U.ben, entities: {}, attrs: {}, links: {} }, updated_at: OLD });
function guest(board, draft) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3018/ws?board=" + board), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: null, draft })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => console.log("server err:", String(d).trim()));
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));
  const t0 = Date.now();

  console.log("Make a draft");
  const page = await fetch(base + "/try");
  check("/try page is served, not indexed", page.status === 200 && /noindex/.test(page.headers.get("x-robots-tag") || ""));
  const llms = await fetch(base + "/llms.txt"), llmsText = await llms.text();
  check("/llms.txt is plain text describing Comodel", llms.status === 200 && /text\/plain/.test(llms.headers.get("content-type") || "") && /^# Comodel/.test(llmsText) && /\/mcp/.test(llmsText));
  const mk = await fetch(base + "/api/try", { method: "POST" }); const made = await mk.json();
  check("POST /api/try without an account -> id and key", mk.status === 201 && made.id && made.key && made.days === 30, made);
  const row = db.boards.find((b) => b.id === made.id);
  check("stored with only a hash of the key, no owner, no members", row && row.data.draft.key !== made.key && row.data.draft.key.length === 64 && !row.data.owner && !db.canvas_members.some((m) => m.canvas_id === made.id));

  console.log("Who can open it");
  const g = await guest(made.id, made.key);
  check("with the key: opens as editor", g.first.type === "init" && g.first.role === "edit", g.first.role);
  check("the page gets the deletion date, never the key's hash", g.first.state.draft && g.first.state.draft.expires && !JSON.stringify(g.first).includes(row.data.draft.key), g.first.state.draft);
  const exp = Date.parse(g.first.state.draft.expires);
  check("deletion date is 30 days after the last change", Math.abs(exp - (Date.now() + 30 * 86400000)) < 60000);
  check("no key: no access", (await guest(made.id)).first.type === "no_access");
  check("wrong key: no access", (await guest(made.id, "x".repeat(32))).first.type === "no_access");
  check("signed in without the key: no access", (await sock("ben", made.id)).first.type === "no_access");
  check("not listed on anyone's Canvases page", !(await api("GET", "/api/boards", "ben")).body.some((b) => b.id === made.id));

  console.log("Editing");
  row.data.draft.touched = OLD; // pretend it's old: a change must move the date
  g.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "e1", data: { name: "users", x: 0, y: 0 } }));
  await wait(900);
  const saved = db.boards.find((b) => b.id === made.id);
  check("a table is saved", saved.data.entities.e1 && saved.data.entities.e1.name === "users");
  check("the change moved the deletion date", Date.parse(saved.data.draft.touched) > Date.now() - 60000 && saved.updated_at > RECENT);
  g.ws.send(JSON.stringify({ type: "comment", action: "add", entity: "e1", text: "hi" }));
  g.ws.send(JSON.stringify({ type: "rename", name: "Hacked" }));
  await wait(300);
  check("comments need an account", g.log.some((m) => m.type === "comment_error"));
  check("can't rename (no admin on a draft)", !db.boards.find((b) => b.id === made.id).data.name.includes("Hacked"));
  for (let i = 2; i <= 301; i++) g.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "e" + i, data: { name: "t" + i } }));
  await wait(1200);
  check("at most 300 tables in a draft", Object.keys(db.boards.find((b) => b.id === made.id).data.entities).length === 300 && g.log.some((m) => m.type === "error" && /300 tables/.test(m.message)));
  check("versions need an account", (await fetch(base + "/api/boards/" + made.id + "/versions")).status === 401);

  console.log("Claim it");
  const claimAs = (who, id, key) => api("POST", "/api/try/" + id + "/claim", who, { key });
  check("wrong key: refused", (await claimAs("ana", made.id, "y".repeat(32))).status === 403);
  check("no account: refused", (await fetch(base + "/api/try/" + made.id + "/claim", { method: "POST", body: JSON.stringify({ key: made.key }) })).status === 401);
  const c = await claimAs("ana", made.id, made.key);
  check("Ana claims it with the key", c.status === 200 && c.body.id === made.id, c);
  await wait(800);
  const after = db.boards.find((b) => b.id === made.id).data;
  check("no longer a draft; Ana owns it and is admin", !after.draft && after.owner === U.ana && db.canvas_members.some((m) => m.canvas_id === made.id && m.user_id === U.ana && m.role === "admin"));
  check("the tables are still there", Object.keys(after.entities).length === 300);
  check("the open draft tab is told to reload", g.log.some((m) => m.type === "claimed"));
  check("on Ana's Canvases page", (await api("GET", "/api/boards", "ana")).body.some((b) => b.id === made.id));
  const a2 = await sock("ana", made.id);
  check("Ana opens it as admin, no draft bar", a2.first.role === "admin" && !a2.first.state.draft);
  check("claiming again is fine for Ana", (await claimAs("ana", made.id, made.key)).status === 200);
  check("Ben can't claim it now", (await claimAs("ben", made.id, made.key)).status === 409);
  check("the old key no longer opens it", (await guest(made.id, made.key)).first.type === "no_access");
  check("claiming a missing draft: 404", (await claimAs("ana", "nothere", made.key)).status === 404);

  console.log("Clean-up (runs 30 s after start)");
  await wait(Math.max(0, 31500 - (Date.now() - t0)));
  check("a draft unchanged for 31 days is deleted", !db.boards.some((b) => b.id === "olddraft"));
  check("a recent draft is kept", db.boards.some((b) => b.id === "newdraft"));
  check("an old normal canvas is kept", db.boards.some((b) => b.id === "oldnormal"));
  check("the claimed canvas is kept", db.boards.some((b) => b.id === made.id));

  console.log("Rate limit");
  let codes = [];
  for (let i = 0; i < 11; i++) codes.push((await fetch(base + "/api/try", { method: "POST" })).status);
  check("10 drafts an hour per address, then refused", codes.filter((x) => x === 201).length === 9 && codes.slice(-2).every((x) => x === 429), codes);

  a2.ws.close(); p.kill(); fake.close();
  console.log(`\n${pass} passed, ${failN} failed`); process.exit(failN ? 1 : 0);
})();
