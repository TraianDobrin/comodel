// Schema templates: the public pages, the sitemap, and opening a template as a draft canvas. Fake Supabase on :4578, server on :3058.
const http = require("http");
const crypto = require("crypto");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const KID = "test-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig" };
function signFor(id, email, opts = {}) { const h = Buffer.from(JSON.stringify({ alg: "ES256", kid: opts.kid || KID, typ: "JWT" })).toString("base64url"); const p = Buffer.from(JSON.stringify({ sub: id, email, role: "authenticated", aud: "authenticated", iss: opts.iss || "http://localhost:" + (process.env.FAKE_PORT || 4578) + "/auth/v1", exp: Math.floor(Date.now() / 1000) + (opts.exp || 3600) })).toString("base64url"); const sig = crypto.sign("sha256", Buffer.from(h + "." + p), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url"); return h + "." + p + "." + sig; }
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
}).listen(4578);

const env = { ...process.env, PORT: "3058", SUPABASE_URL: "http://localhost:4578", SUPABASE_SERVICE_ROLE_KEY: SECRET, SUPABASE_PUBLISHABLE_KEY: PUB };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const base = "http://localhost:3058";
const api = async (method, p, who, body) => { const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer tok-" + who }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
function sock(who, board) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3058/ws" + (board ? "?board=" + board : "")), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: "tok-" + who })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); };

const CS = require(path.join(dir, "public/schema-code.js"));
const T = require(path.join(dir, "templates.js"));
(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => console.log("server err:", String(d).trim()));
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));
  try {
    console.log("Pages");
    const idx = await fetch(base + "/templates"); const ih = await idx.text();
    check("/templates is served and can be indexed", idx.status === 200 && !idx.headers.get("x-robots-tag") && !/noindex/.test(ih));
    check("…links to every template", T.every((t) => ih.includes('href="/templates/' + t.slug + '"')));
    for (const t of T) {
      const r = await fetch(base + "/templates/" + t.slug); const h = await r.text();
      const tables = CS.parseCode(t.code);
      const ok = r.status === 200 && h.includes("<h1>" + t.title.replace(/&/g, "&amp;") + "</h1>") && h.includes('<link rel="canonical" href="https://localhost:3058/templates/' + t.slug + '">')
        && tables.every((x) => h.includes('id="t-' + x.name + '"')) && (h.match(/<g class="card">/g) || []).length === tables.length && h.includes("CREATE TABLE") && /data-open="/.test(h);
      check(t.slug + ": title, canonical, diagram with every table, each table explained, SQL", ok);
    }
    check("unknown template: 404", (await fetch(base + "/templates/nope")).status === 404);
    check("no HTML from template text gets through unescaped", !(await (await fetch(base + "/templates/ecommerce")).text()).includes("<script>alert"));
    const sm = await (await fetch(base + "/sitemap.xml")).text();
    check("sitemap lists the home page, /templates and every template", sm.includes("/templates</loc>") && T.every((t) => sm.includes("/templates/" + t.slug + "</loc>")) && sm.includes("3058/</loc>"));
    const rb = await (await fetch(base + "/robots.txt")).text();
    check("robots.txt allows /templates", rb.includes("Allow: /templates"));
    const land = await (await fetch(base + "/")).text();
    check("the landing page links to the templates", land.includes('href="/templates"') && T.every((t) => land.includes('href="/templates/' + t.slug + '"')));

    console.log("Opening a template");
    const mk = await fetch(base + "/api/try", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ template: "chat-app" }) });
    const made = await mk.json();
    check("POST /api/try { template } makes a draft", mk.status === 201 && made.id && made.key, made);
    const row = db.boards.find((b) => b.id === made.id);
    check("it's a draft (deleted after 30 days unless saved)", row && row.data.draft && row.data.draft.key.length === 64);
    check("named after the template", row && row.data.name === "Chat app (template)", row && row.data.name);
    const want = CS.parseCode(T.find((t) => t.slug === "chat-app").code);
    const got = row && CS.tablesOf(row.data);
    check("the canvas holds the template exactly (same SQL)", got && CS.migrationSql([], got).sql === CS.migrationSql([], want).sql);
    check("tables are laid out, not stacked", got && new Set(Object.values(row.data.entities).map((e) => e.x + "," + e.y)).size === want.length);
    const g = await guest(made.id, made.key);
    check("opens as editor with the key", g.first.type === "init" && g.first.role === "edit" && Object.keys(g.first.state.entities).length === want.length);
    g.ws.close();
    const bad = await fetch(base + "/api/try", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ template: "../x" }) });
    check("unknown template: 404, no draft made", bad.status === 404);
    const plain = await fetch(base + "/api/try", { method: "POST" }); const pj = await plain.json();
    check("without a template: an empty draft, as before", plain.status === 201 && Object.keys(db.boards.find((b) => b.id === pj.id).data.entities).length === 0);

    console.log("Home: a new canvas from a template (signed in)");
    const tl = await (await fetch(base + "/api/templates")).json();
    check("GET /api/templates lists every template with its table count", tl.length === T.length && tl.every((x, i) => x.slug === T[i].slug && x.tables === CS.parseCode(T[i].code).length && x.name && x.about), tl[0]);
    const nb = await api("POST", "/api/boards", "ana", { template: "crm" });
    const nrow = db.boards.find((b) => b.id === (nb.body || {}).id);
    check("POST /api/boards { template } makes your own canvas (not a draft), you as admin", nb.status === 201 && nrow && !nrow.data.draft && nrow.data.owner === U.ana && db.canvas_members.some((m) => m.canvas_id === nb.body.id && m.user_id === U.ana && m.role === "admin"), nb);
    check("…named after the template, holding it exactly", nrow && nrow.data.name === "CRM (template)" && CS.migrationSql([], CS.tablesOf(nrow.data)).sql === CS.migrationSql([], CS.parseCode(T.find((t) => t.slug === "crm").code)).sql);
    check("…a name you give wins", (await api("POST", "/api/boards", "ana", { template: "blog", name: "Our blog" })).body.name === "Our blog");
    check("unknown template: 404", (await api("POST", "/api/boards", "ana", { template: "nope" })).status === 404);
    check("signed out: no canvas", (await fetch(base + "/api/boards", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ template: "crm" }) })).status === 401);

    console.log("SQL to ER diagram page");
    const st = await fetch(base + "/sql-to-er-diagram"); const sh = await st.text();
    check("/sql-to-er-diagram is served and can be indexed", st.status === 200 && !/noindex/.test(sh) && sh.includes('<link rel="canonical" href="https://localhost:3058/sql-to-er-diagram">'));
    check("…with the example diagram drawn on the server and the scripts for the live one", (sh.match(/<g class="card">/g) || []).length === 4 && ["/schema-code.js", "/formats.js", "/erd-svg.js"].every((s) => sh.includes('<script src="' + s + '">')));
    check("…FAQ and app structured data", sh.includes('"@type":"FAQPage"') && sh.includes('"@type":"WebApplication"'));
    check("the scripts it needs are served", (await Promise.all(["/schema-code.js", "/formats.js", "/erd-svg.js"].map((s) => fetch(base + s)))).every((r) => r.status === 200));
    check("sitemap and robots.txt include it", (await (await fetch(base + "/sitemap.xml")).text()).includes("/sql-to-er-diagram</loc>") && (await (await fetch(base + "/robots.txt")).text()).includes("Allow: /sql-to-er-diagram"));
    check("linked from the landing page and the template pages", land.includes('href="/sql-to-er-diagram"') && ih.includes('href="/sql-to-er-diagram"'));
    const sqlIn = "CREATE TABLE `users` (id INT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(200) NOT NULL);\nCREATE TABLE posts (id INT PRIMARY KEY, user_id INT NOT NULL, title TEXT);\nALTER TABLE posts ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;";
    const tryHdr = { "Content-Type": "application/json", "X-Forwarded-For": "10.9.9.9" };
    const fs1 = await fetch(base + "/api/try", { method: "POST", headers: tryHdr, body: JSON.stringify({ schema: sqlIn }) }); const fj = await fs1.json();
    const frow = db.boards.find((b) => b.id === fj.id);
    check("POST /api/try { schema } makes a draft from pasted SQL", fs1.status === 201 && frow && frow.data.draft && frow.data.name === "From SQL", fj);
    const ft = frow ? CS.tablesOf(frow.data) : [];
    check("…with the tables and the foreign key from ALTER TABLE", ft.length === 2 && ft.find((t) => t.name === "posts").cols.find((c) => c.name === "user_id").ref.table === "users");
    check("…laid out, not stacked", frow && new Set(Object.values(frow.data.entities).map((e) => e.x + "," + e.y)).size === 2);
    const fbad = await fetch(base + "/api/try", { method: "POST", headers: tryHdr, body: JSON.stringify({ schema: "select 1;" }) });
    check("SQL without tables: 400 with a reason, no draft", fbad.status === 400 && /No tables/.test((await fbad.json()).error));
    const big = Array.from({ length: 2500 }, (_, i) => "create table t" + i + " (id int primary key, name text not null, note text);").join("\n");
    const fbig = await fetch(base + "/api/try", { method: "POST", headers: tryHdr, body: JSON.stringify({ schema: big }) });
    check("a big paste (150 kB) is read, but over 500 tables is refused", big.length > 150000 && fbig.status === 413, fbig.status);

    console.log("Ads (AdSense)");
    const ADS = "pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-4503808756506429";
    const pageHtml = async (u) => (await (await fetch(base + u)).text());
    check("the ad code is on the landing page, the templates and the SQL tool", (await Promise.all(["/", "/templates", "/templates/blog", "/sql-to-er-diagram"].map(pageHtml))).every((h) => h.includes(ADS)));
    check("…but not in the canvas editor, sign-in, Home or Try", (await Promise.all(["/b/main", "/login", "/boards", "/try"].map(pageHtml))).every((h) => !h.includes("adsbygoogle")));
    const at = await fetch(base + "/ads.txt");
    check("ads.txt is served with the publisher line", at.status === 200 && /text\/plain/.test(at.headers.get("content-type")) && (await at.text()).trim() === "google.com, pub-4503808756506429, DIRECT, f08c47fec0942fa0");
  } finally { p.kill(); fake.close(); }
  console.log(`
${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
})();
function guest(board, draft) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3058/ws?board=" + board), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: null, draft })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
