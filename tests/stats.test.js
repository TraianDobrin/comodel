// Site stats: every event is counted (Supabase sends at most 1000 rows per request), your own visits can be told apart,
// and where visitors came from / their device is recorded. Fake Supabase on :4568, server on :3048.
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
  canvas_invites: [], canvas_requests: [], api_tokens: [], canvas_versions: [], site_events: [], site_admins: [{ user_id: U.ana }],
  profiles: [{ id: U.ana, display_name: "Ana", color: "#7a4fd1", avatar_url: "https://lh3.googleusercontent.com/a/ana-photo=s96-c" }, { id: U.ben, display_name: "Ben", color: "#c2410c", avatar_url: "https://tracker.example/pixel.png" }, { id: U.cara, display_name: "Cara", color: "#2f7d32" }],
};
const keys = { site_events: ["id"], site_admins: ["user_id"], boards: ["id"], canvas_members: ["canvas_id", "user_id"], canvas_invites: ["canvas_id", "email"], canvas_requests: ["canvas_id", "user_id"], api_tokens: ["id"], canvas_versions: ["id"] };
function filters(u) {
  const f = [];
  for (const [k, v] of u.searchParams) {
    if (["select", "order", "on_conflict", "limit", "offset"].includes(k)) continue;
    if (v.startsWith("gte.")) { f.push((r) => r[k] != null && String(r[k]) >= v.slice(4)); continue; }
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
      let rows = db[table].filter(filters(u));
      const off = +(u.searchParams.get("offset") || 0), lim = Math.min(1000, +(u.searchParams.get("limit") || 1000)); // like Supabase: max 1000 rows
      rows = rows.slice(off, off + lim);
      return json(200, rows.map((r) => project(r, sel)));
    }
    if (req.method === "DELETE") {
      const keep = db[table].filter((r) => !filters(u)(r));
      if (table === "boards") { const gone = db.boards.filter(filters(u)).map((b) => b.id); for (const t of ["canvas_members", "canvas_invites", "canvas_requests"]) db[t] = db[t].filter((r) => !gone.includes(r.canvas_id)); }
      db[table] = keep; res.writeHead(204); return res.end();
    }
    if (req.method === "POST") {
      const row = JSON.parse(body); const k = keys[table];
      if (Array.isArray(row)) { for (const x of row) db[table].push({ id: db[table].length + 1, ...x }); res.writeHead(201); return res.end(); }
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

const env = { ...process.env, PORT: "3048", SUPABASE_URL: "http://localhost:4568", SUPABASE_SERVICE_ROLE_KEY: SECRET, SUPABASE_PUBLISHABLE_KEY: PUB };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const base = "http://localhost:3048";
const api = async (method, p, who, body) => { const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer tok-" + who }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
function sock(who, board) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3048/ws" + (board ? "?board=" + board : "")), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: "tok-" + who })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); };

// 2500 old events: 1200 page views by ana's browser (she opened a canvas in it), 1300 by strangers
const T = (i) => new Date(Date.now() - 3 * 86400000 + i * 1000).toISOString();
let n = 0;
db.site_events.push({ id: ++n, at: T(0), kind: "canvas_open", visitor: "anaBrowser01", user_id: U.ana, canvas_id: "main" });
for (let i = 1; i <= 1200; i++) db.site_events.push({ id: ++n, at: T(i), kind: "page", page: "home", visitor: "anaBrowser01" });
for (let i = 1; i <= 1300; i++) db.site_events.push({ id: ++n, at: T(1200 + i), kind: "page", page: i % 2 ? "home" : "try", visitor: "stranger" + String(i % 7).padStart(4, "0"), ref: i % 2 ? "reddit.com" : null, device: i % 3 ? "desktop" : "mobile" });
db.site_events.push({ id: ++n, at: T(2600), kind: "canvas_open", visitor: "benBrowser01", user_id: U.ben, canvas_id: "main" });
for (let i = 1; i <= 5; i++) db.site_events.push({ id: ++n, at: T(2600 + i), kind: "page", page: "board", visitor: "benBrowser01" });
(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => console.log("server err:", String(d).trim()));
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));
  try {
    console.log("Counting");
    const r = await api("GET", "/api/stats", "ana"); const s = r.body;
    check("site admin gets stats", r.status === 200, r.status);
    check("every page view is counted, past Supabase's 1000-row pages (1200 + 1300 + 5)", s.all.tiles.pageViews30 === 2505, s.all.tiles.pageViews30);
    check("hiding your visits leaves the others (1300 + 5)", s.others.tiles.pageViews30 === 1305, s.others.tiles.pageViews30);
    check("visitors: all 9, others 8", s.all.tiles.visitors30 === 9 && s.others.tiles.visitors30 === 8, [s.all.tiles.visitors30, s.others.tiles.visitors30]);
    const ana = s.visitors.find((v) => v.mine), ben = s.visitors.find((v) => v.who === "Ben");
    check("your browser is marked as yours, with your name", ana && ana.who === "Ana" && ana.views === 1200, ana);
    check("someone else's browser shows their name, not marked yours", ben && !ben.mine && ben.views === 5, ben);
    check("the visitor id shown is shortened", s.visitors.every((v) => v.id.length <= 6));
    check("where they came from, counted once per visitor", s.others.sources["reddit.com"] >= 1 && Object.values(s.others.sources).reduce((a, b) => a + b, 0) === 8, s.others.sources);
    check("devices", s.others.devices.desktop >= 1, s.others.devices);
    check("the People list marks site admins", s.people.find((x) => x.name === "Ana").admin === true && s.people.find((x) => x.name === "Ben").admin === false);
    check("not a site admin: no stats", (await api("GET", "/api/stats", "ben")).status === 403);

    console.log("Recording");
    const before = db.site_events.length;
    await fetch(base + "/", { headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Mobile", referer: "https://www.reddit.com/r/SideProject/" } });
    await fetch(base + "/?utm_source=newsletter", { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0)" } });
    await fetch(base + "/try", { headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0)", referer: "http://localhost:3048/" } });
    await fetch(base + "/", { headers: { "user-agent": "Googlebot/2.1", referer: "https://google.com/" } });
    await api("GET", "/api/stats", "ana"); // writes the buffer
    const added = db.site_events.slice(before);
    check("3 visits logged, the bot left out", added.length === 3, added);
    check("referrer: just the site's name (reddit.com), and the device", added[0] && added[0].ref === "reddit.com" && added[0].device === "mobile", added[0]);
    check("no referrer: ?utm_source is used", added[1] && added[1].ref === "newsletter" && added[1].device === "desktop", added[1]);
    check("coming from the site itself isn't a source", added[2] && added[2].ref === null, added[2]);
    check("no full referrer URL is stored", !JSON.stringify(added).includes("SideProject"));

    console.log("Browser and time on site");
    const CHROME = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
    const IG = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 300.0";
    const visit = async (ua, cookie, path = "/") => { const r = await fetch(base + path, { headers: { "user-agent": ua, ...(cookie ? { cookie: "sbv=" + cookie } : {}) } }); await r.text(); };
    const stay = (ua, cookie, body) => fetch(base + "/api/stay", { method: "POST", headers: { "user-agent": ua, "Content-Type": "text/plain", ...(cookie ? { cookie: "sbv=" + cookie } : {}) }, body: JSON.stringify(body) });
    const b2 = db.site_events.length;
    await visit(CHROME, "humanVisitor01"); await visit(IG, "instaVisitor02", "/templates/blog");
    const r1 = await stay(CHROME, "humanVisitor01", { pv: "pageview0001", path: "/", secs: 0 });
    await stay(CHROME, "humanVisitor01", { pv: "pageview0001", path: "/", secs: 30 });
    await stay(CHROME, "humanVisitor01", { pv: "pageview0001", path: "/", secs: 75 });
    await stay(CHROME, "humanVisitor01", { pv: "pageview0002", path: "/try", secs: 20 });
    await stay(IG, "instaVisitor02", { pv: "pageview0003", path: "/templates/blog", secs: 12 });
    check("/api/stay answers 204", r1.status === 204);
    await visit(CHROME, "silentVisitor03"); // after time reporting started, and never reports
    const nb = db.site_events.length;
    await stay(CHROME, "humanVisitor01", { pv: "bad id!", path: "/", secs: 5 });
    await stay(CHROME, "humanVisitor01", { pv: "pageview0009", path: "/stats", secs: 5 });
    await stay(CHROME, "humanVisitor01", { pv: "pageview0009", path: "/", secs: 99999 });
    await stay(CHROME, null, { pv: "pageview0009", path: "/", secs: 5 });
    await stay("Googlebot/2.1", "humanVisitor01", { pv: "pageview0009", path: "/", secs: 5 });
    await api("GET", "/api/stats", "ana");
    check("bad id, unknown page, absurd time, no cookie, bot: none recorded", db.site_events.filter((e) => e.kind === "stay").length === 5, db.site_events.filter((e) => e.kind === "stay").length);
    const added2 = db.site_events.slice(b2).filter((e) => e.kind === "page");
    check("browser family stored with page views (Chrome, in-app)", added2[0].browser === "Chrome" && added2[1].browser === "in-app", added2.map((e) => e.browser));
    check("no user agent string is stored", !JSON.stringify(db.site_events).includes("AppleWebKit"));
    const s2 = (await api("GET", "/api/stats", "ana")).body;
    const vh = s2.visitors.find((v) => v.id === "humanV"), vi = s2.visitors.find((v) => v.id === "instaV"), vs = s2.visitors.find((v) => v.id === "silent");
    check("time on site: each page view's longest report, added up (75 + 20 s)", vh && vh.secs === 95 && vh.browser === "Chrome" && !vh.bot, vh);
    check("in-app browser visitor with time", vi && vi.browser === "in-app" && vi.secs === 12 && !vi.bot, vi);
    check("a visit that never ran the page is marked a likely bot", vs && vs.bot === true && vs.secs === null, vs);
    check("visitors from before time reporting started aren't called bots", !s2.visitors.find((v) => v.id === "anaBro").bot);
    check("hiding bots drops it from the counts", s2.allNoBots.tiles.visitors30 === s2.all.tiles.visitors30 - 1, [s2.all.tiles.visitors30, s2.allNoBots.tiles.visitors30]);
    check("median time on site (of 12 and 95 s, the lower middle)", s2.all.tiles.medianSecs === 12 && s2.all.tiles.timed === 2, s2.all.tiles);
    check("browsers panel counts each visitor once", s2.all.browsers.Chrome >= 2 && s2.all.browsers["in-app"] === 1, s2.all.browsers);
    check("pages carry the time script", (await (await fetch(base + "/")).text()).includes('src="/stay.js"') && (await (await fetch(base + "/templates/blog")).text()).includes('src="/stay.js"'));
  } finally { p.kill(); fake.close(); }
  console.log(`
${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
})();
