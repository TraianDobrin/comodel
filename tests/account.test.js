// Deleting an account: what goes, what stays, who takes over. Fake Supabase (auth + PostgREST) on :4568, server on :3028.
const http = require("http");
const crypto = require("crypto");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const KID = "test-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig" };
function signFor(id, email, opts = {}) { const h = Buffer.from(JSON.stringify({ alg: "ES256", kid: opts.kid || KID, typ: "JWT" })).toString("base64url"); const p = Buffer.from(JSON.stringify({ sub: id, email, role: "authenticated", aud: "authenticated", iss: opts.iss || "http://localhost:" + (process.env.FAKE_PORT || 4568) + "/auth/v1", exp: Math.floor(Date.now() / 1000) + (opts.exp || 3600) })).toString("base64url"); const sig = crypto.sign("sha256", Buffer.from(h + "." + p), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url"); return h + "." + p + "." + sig; }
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
const adminDeleted = [];
const keys = { boards: ["id"], canvas_members: ["canvas_id", "user_id"], canvas_invites: ["canvas_id", "email"], canvas_requests: ["canvas_id", "user_id"], api_tokens: ["id"], canvas_versions: ["id"] };
function filters(u) {
  const f = [];
  for (const [k, v] of u.searchParams) {
    if (["select", "order", "on_conflict"].includes(k)) continue;
    const val = (r) => k.includes("->>") ? (r[k.split("->>")[0]] || {})[k.split("->>")[1]] : r[k];
    if (v.startsWith("eq.")) f.push((r) => String(val(r)) === v.slice(3));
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
    const adm = u.pathname.match(/^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/);
    if (adm && req.method === "DELETE") { // Supabase Auth admin: delete a user, and what points at it (on delete cascade / set null)
      if (req.headers.apikey !== SECRET) return json(401, {});
      adminDeleted.push(adm[1]);
      for (const [tok, usr] of Object.entries(users)) if (usr.id === adm[1]) delete users[tok];
      for (const t of ["canvas_members", "canvas_requests", "api_tokens"]) db[t] = db[t].filter((r) => r.user_id !== adm[1]);
      db.profiles = db.profiles.filter((r) => r.id !== adm[1]);
      res.writeHead(204); return res.end();
    }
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
}).listen(4568);

const env = { ...process.env, PORT: "3028", SUPABASE_URL: "http://localhost:4568", SUPABASE_SERVICE_ROLE_KEY: SECRET, SUPABASE_PUBLISHABLE_KEY: PUB };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const base = "http://localhost:3028";
const api = async (method, p, who, body) => { const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer tok-" + who }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
function sock(who, board) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3028/ws" + (board ? "?board=" + board : "")), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: "tok-" + who })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); };
// ---- Deleting an account ----
// Ana: "solo" (only her), "oldone" (made by an older version: an owner, no members), "shared1" (she's the only admin;
// Ben edits, Cara views), "shared2" (Ben is admin, she edits). Comments by Ana on shared1, a reply by Ben mentioning her.
const cm = { c1: { target: { entity: "e1", attr: null }, author: { id: U.ana, name: "Ana", color: "#7a4fd1", avatar: null }, text: "hi", at: "t", mentions: [], resolved: false,
  replies: [{ id: "r1", author: { id: U.ben, name: "Ben", color: "#c2410c", avatar: null }, text: "@Ana ok", at: "t", mentions: [U.ana, U.cara] }] } };
db.boards.push({ id: "solo", data: { name: "Solo", entities: {}, attrs: {}, links: {} } },
  { id: "shared1", data: { name: "Shared one", owner: U.ana, entities: { e1: { name: "users" } }, attrs: {}, links: {}, comments: cm } },
  { id: "shared2", data: { name: "Shared two", entities: {}, attrs: {}, links: {} } });
db.canvas_members.push({ canvas_id: "solo", user_id: U.ana, role: "admin", created_at: "1" },
  { canvas_id: "shared1", user_id: U.ana, role: "admin", created_at: "1" }, { canvas_id: "shared1", user_id: U.cara, role: "view", created_at: "2" }, { canvas_id: "shared1", user_id: U.ben, role: "edit", created_at: "3" },
  { canvas_id: "shared2", user_id: U.ben, role: "admin", created_at: "1" }, { canvas_id: "shared2", user_id: U.ana, role: "edit", created_at: "2" });
db.api_tokens.push({ id: "11111111-1111-1111-1111-111111111111", user_id: U.ana, name: "Claude", token_hash: "h", prefix: "cm_abcd", created_at: "1" });
db.canvas_requests.push({ canvas_id: "shared2", user_id: U.ana, created_at: "1" });

(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => { if (!/visit log/.test(String(d))) console.log("server err:", String(d).trim()); });
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));

  console.log("What will happen");
  const plan = await api("GET", "/api/me/delete", "ana");
  const ids = (l) => l.map((c) => c.id).sort().join(",");
  check("deleted: the canvases only Ana is on (main, oldone, solo)", plan.status === 200 && ids(plan.body.deletes) === "main,oldone,solo", plan.body);
  const s1 = plan.body.leaves.find((c) => c.id === "shared1"), s2 = plan.body.leaves.find((c) => c.id === "shared2");
  check("left: shared1 with Ben (an editor, before Cara the viewer) as the new admin, and shared2", s1 && s1.heir === U.ben && s1.heirName === "Ben" && s2 && !s2.heir, plan.body.leaves);
  check("not signed in: refused", (await fetch(base + "/api/me/delete")).status === 401);
  check("without typing DELETE: refused", (await api("DELETE", "/api/me", "ana", {})).status === 400);
  check("nothing was removed yet", db.boards.some((b) => b.id === "solo") && db.canvas_members.some((m) => m.user_id === U.ana));

  console.log("Delete");
  const ben = await sock("ben", "shared1"), ana2 = await sock("ana", "shared2");
  const gone = new Promise((ok) => ana2.ws.on("close", () => ok(true)));
  const r = await api("DELETE", "/api/me", "ana", { confirm: "DELETE" });
  check("deleted, with counts", r.status === 200 && r.body.canvasesDeleted === 3 && r.body.canvasesLeft === 2, r);
  await wait(900);
  check("her own canvases are gone", !db.boards.some((b) => ["solo", "oldone", "main"].includes(b.id)), db.boards.map((b) => b.id));
  check("shared ones stay", db.boards.some((b) => b.id === "shared1") && db.boards.some((b) => b.id === "shared2"));
  check("Ben is now admin of shared1, Cara still a viewer", db.canvas_members.some((m) => m.canvas_id === "shared1" && m.user_id === U.ben && m.role === "admin") && db.canvas_members.some((m) => m.canvas_id === "shared1" && m.user_id === U.cara && m.role === "view"));
  check("Ana is on no canvas, and her request is gone", !db.canvas_members.some((m) => m.user_id === U.ana) && !db.canvas_requests.some((x) => x.user_id === U.ana));
  const c1 = db.boards.find((b) => b.id === "shared1").data.comments.c1;
  check("her comment stays, signed \"Deleted user\"; Ben's reply no longer mentions her", c1.author.name === "Deleted user" && c1.author.id !== U.ana && c1.replies[0].author.name === "Ben" && c1.replies[0].mentions.join() === U.cara, c1);
  check("shared1 no longer records her as owner", db.boards.find((b) => b.id === "shared1").data.owner === U.ben);
  check("her AI token is revoked", !db.api_tokens.some((t) => t.user_id === U.ana));
  check("her sign-in account is deleted in Supabase Auth", adminDeleted.join() === U.ana, adminDeleted);
  check("Ben, who has shared1 open, is told he's admin now and sees the comment change", ben.log.some((m) => m.type === "role" && m.role === "admin") && ben.log.some((m) => m.type === "op" && m.col === "comments" && m.doc.author.name === "Deleted user"));
  check("her open connection is closed", await Promise.race([gone, wait(1500).then(() => false)]));
  check("her old sign-in no longer works", (await api("GET", "/api/boards", "ana")).status === 401);
  check("deleting again: not signed in", (await api("DELETE", "/api/me", "ana", { confirm: "delete" })).status === 401);
  ben.ws.close(); p.kill(); fake.close();
  console.log(`\n${pass} passed, ${failN} failed`); process.exit(failN ? 1 : 0);
})();
