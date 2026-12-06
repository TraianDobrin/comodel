// Sharing and access: requests, roles, invites, links, guests, who's here, MCP, versions, comments. Fake Supabase on :4548, server on :3008.
const http = require("http");
const crypto = require("crypto");
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const KID = "test-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "ES256", use: "sig" };
function signFor(id, email, opts = {}) { const h = Buffer.from(JSON.stringify({ alg: "ES256", kid: opts.kid || KID, typ: "JWT" })).toString("base64url"); const p = Buffer.from(JSON.stringify({ sub: id, email, role: "authenticated", aud: "authenticated", iss: opts.iss || "http://localhost:" + (process.env.FAKE_PORT || 4548) + "/auth/v1", exp: Math.floor(Date.now() / 1000) + (opts.exp || 3600) })).toString("base64url"); const sig = crypto.sign("sha256", Buffer.from(h + "." + p), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url"); return h + "." + p + "." + sig; }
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
}).listen(4548);

const env = { ...process.env, PORT: "3008", PING_MS: "400", SUPABASE_URL: "http://localhost:4548", SUPABASE_SERVICE_ROLE_KEY: SECRET, SUPABASE_PUBLISHABLE_KEY: PUB };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const base = "http://localhost:3008";
const api = async (method, p, who, body) => { const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", Authorization: "Bearer tok-" + who }, body: body && JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
function sock(who, board) {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3008/ws" + (board ? "?board=" + board : "")), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: "tok-" + who })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
}
let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); };

(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => console.log("server err:", String(d).trim()));
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));

  console.log("Not approved");
  const benList = await api("GET", "/api/boards", "ben");
  check("Ben's canvas list is empty", benList.body.length === 0, benList.body);
  const b1 = await sock("ben");
  check("Ben opening the main canvas gets no_access (and no canvas data)", b1.first.type === "no_access" && !b1.log.some((m) => m.state), b1.first);
  check("Ben can't read who has access", (await api("GET", "/api/boards/main/access", "ben")).status === 403);
  check("Ben can't delete", (await api("DELETE", "/api/boards/oldone", "ben")).status === 403);

  console.log("Request and approve");
  const a = await sock("ana");
  check("Ana (admin) joins as admin", a.first.type === "init" && a.first.role === "admin", a.first.role);
  check("Ben requests access", (await api("POST", "/api/boards/main/request", "ben")).body.requested === true);
  await wait(150);
  check("Ana's open board hears about the request", a.log.some((m) => m.type === "access_changed"));
  const acc = await api("GET", "/api/boards/main/access", "ana");
  check("Ana sees Ben in requests", acc.body.requests.some((r) => r.id === U.ben && r.name === "Ben"), acc.body.requests);
  check("Ben reopening sees 'request sent'", (await sock("ben")).first.requested === true);
  check("Approve Ben as viewer", (await api("POST", "/api/boards/main/access", "ana", { action: "approve", userId: U.ben, role: "view" })).status === 200);
  const b2 = await sock("ben");
  check("Ben now joins as view", b2.first.type === "init" && b2.first.role === "view", b2.first.role);
  b2.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_ben1", data: { name: "x", x: 0, y: 0 } }));
  b2.ws.send(JSON.stringify({ type: "rename", name: "hacked" }));
  await wait(200);
  check("A viewer's edit and rename are ignored", !a.log.some((m) => m.type === "op" && m.id === "t_ben1") && !a.log.some((m) => m.type === "board"));

  console.log("Change roles live");
  await api("POST", "/api/boards/main/access", "ana", { action: "set", userId: U.ben, role: "edit" });
  await wait(150);
  check("Ben's open board is told he's now an editor", b2.log.some((m) => m.type === "role" && m.role === "edit"));
  b2.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_ben2", data: { name: "y", x: 0, y: 0 } }));
  b2.ws.send(JSON.stringify({ type: "rename", name: "still not allowed" }));
  await wait(200);
  check("Editor's edit goes through", a.log.some((m) => m.type === "op" && m.id === "t_ben2"));
  check("Editor's rename is still ignored (admin only)", !a.log.some((m) => m.type === "board"));

  console.log("Admins");
  const solo = await api("POST", "/api/boards/main/access", "ana", { action: "set", userId: U.ana, role: "edit" });
  check("The only admin can't demote herself", solo.status === 400, solo.body);
  check("Can't remove the only admin", (await api("POST", "/api/boards/main/access", "ana", { action: "remove", userId: U.ana })).status === 400);

  console.log("Invite by email");
  check("Invite rejects a bad email", (await api("POST", "/api/boards/main/access", "ana", { action: "invite", email: "nope", role: "edit" })).status === 400);
  await api("POST", "/api/boards/main/access", "ana", { action: "invite", email: "cara@example.test", role: "admin" });
  const caraList = await api("GET", "/api/boards", "cara");
  check("Cara signs in and the invite becomes membership (email case ignored)", caraList.body.some((b) => b.id === "main" && b.role === "admin"), caraList.body);
  check("The invite is used up", db.canvas_invites.length === 0);
  check("Now Ana can step down: Cara is admin too", (await api("POST", "/api/boards/main/access", "ana", { action: "set", userId: U.ana, role: "edit" })).status === 200);
  await api("POST", "/api/boards/main/access", "cara", { action: "set", userId: U.ana, role: "admin" });

  console.log("Remove");
  await api("POST", "/api/boards/main/access", "ana", { action: "remove", userId: U.ben });
  await wait(150);
  check("Ben's open board is closed with 'removed'", b2.log.some((m) => m.type === "no_access" && m.reason === "removed"));
  check("Ben can't open it any more", (await sock("ben")).first.type === "no_access");

  console.log("Own canvases");
  const made = await api("POST", "/api/boards", "ben", { name: "Ben's canvas" });
  const benNow = await api("GET", "/api/boards", "ben");
  check("Ben creates a canvas and is its admin", benNow.body.length === 1 && benNow.body[0].role === "admin", benNow.body);
  check("Ana can't see Ben's canvas", !(await api("GET", "/api/boards", "ana")).body.some((b) => b.id === made.body.id));
  check("Older canvas with an owner but no members: owner becomes admin", (await api("GET", "/api/boards", "ana")).body.some((b) => b.id === "oldone" && b.role === "admin"));
  check("Admin can delete her own canvas", (await api("DELETE", "/api/boards/oldone", "ana")).status === 200 && !db.canvas_members.some((m) => m.canvas_id === "oldone"));
  check("Lists don't mark any canvas as 'main'", !(await api("GET", "/api/boards", "ana")).body.some((b) => "main" in b));
  check("No sign-in: 401", (await fetch(base + "/api/boards")).status === 401);

  console.log("Anyone with the link");
  const L = (who, role, board = "main") => api("POST", "/api/boards/" + board + "/access", who, { action: "link", role });
  check("Starts restricted", (await api("GET", "/api/boards/main/access", "ana")).body.link === "none");
  check("A non-admin can't change link access", (await L("ben", "edit")).status === 403);
  check("Link can't give admin", (await L("ana", "admin")).status === 400);
  check("Ana sets: anyone with the link can view", (await L("ana", "view")).status === 200);
  check("Share panel shows it", (await api("GET", "/api/boards/main/access", "ana")).body.link === "view");
  const l1 = await sock("ben");
  check("Ben (not on the canvas) joins as view via the link", l1.first.type === "init" && l1.first.role === "view", l1.first.role);
  l1.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_link1", data: { name: "x", x: 0, y: 0 } }));
  await wait(200);
  check("Link viewer's edit is ignored", !a.log.some((m) => m.type === "op" && m.id === "t_link1"));
  const c1 = await sock("cara");
  check("Cara (admin) keeps admin while link is view", c1.first.role === "admin", c1.first.role);
  await L("ana", "edit"); await wait(150);
  check("Ben's open board is told he can edit now", l1.log.some((m) => m.type === "role" && m.role === "edit"));
  check("Cara gets no role message (unchanged)", !c1.log.some((m) => m.type === "role"));
  l1.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_link2", data: { name: "y", x: 0, y: 0 } }));
  await wait(200);
  check("Link editor's edit goes through", a.log.some((m) => m.type === "op" && m.id === "t_link2"));
  check("Link visitors aren't added as members", !db.canvas_members.some((m) => m.canvas_id === "main" && m.user_id === U.ben));
  check("Ben's canvas list doesn't gain the canvas", !(await api("GET", "/api/boards", "ben")).body.some((b) => b.id === "main"));
  await wait(700);
  check("Setting is saved with the canvas", db.boards.find((b) => b.id === "main").data.link === "edit");
  await L("ana", "none"); await wait(150);
  check("Back to restricted: Ben's open board is closed", l1.log.some((m) => m.type === "no_access" && m.reason === "removed"));
  check("Ben can't open it again", (await sock("ben")).first.type === "no_access");
  await wait(700);
  check("Restricted is saved (link removed)", db.boards.find((b) => b.id === "main").data.link === undefined);
  check("Link on a canvas nobody has open", (await L("ben", "view", made.body.id)).status === 200);
  const c2 = await sock("cara", made.body.id);
  check("Cara opens Ben's canvas as view", c2.first.type === "init" && c2.first.role === "view", c2.first.role);
  check("Cara still can't manage its access", (await api("GET", "/api/boards/" + made.body.id + "/access", "cara")).status === 403);
  [l1, c1, c2].forEach((x) => x.ws.close());

  console.log("Guests (not signed in)");
  const guest = (board, token = null) => new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3008/ws" + (board ? "?board=" + board : "")), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (["init", "no_access", "auth_failed", "missing"].includes(msg.type)) ok({ ws, first: msg, log }); });
  });
  const g0 = await guest();
  check("Restricted canvas: guest gets no_access (guest) and no data", g0.first.type === "no_access" && g0.first.guest === true && !g0.log.some((m) => m.state), g0.first);
  check("A bad token is still refused (not turned into a guest)", (await guest(undefined, "tok-nobody")).first.type === "auth_failed");
  await L("ana", "view");
  const g1 = await guest();
  check("Link view: guest joins as view", g1.first.type === "init" && g1.first.role === "view", g1.first.role);
  await wait(150);
  check("Others see a Guest in the people list", a.log.filter((m) => m.type === "peers").pop().people.some((p) => p.guest && p.name === "Guest"));
  const gp = g1.log.filter((m) => m.type === "peers").pop();
  check("The guest sees themself as 'you'", gp && gp.people.some((p) => p.id === gp.you && p.guest), gp && gp.you);
  // one browser = one guest: leaving and coming back (the old connection still open) doesn't add a second one
  const gc = (cookie, opts = {}) => new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3008/ws", { headers: cookie ? { Cookie: "sbv=" + cookie } : {}, ...opts }), log = [];
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: null })));
    ws.on("message", (m) => { const msg = JSON.parse(m); log.push(msg); if (msg.type === "init") ok({ ws, log }); });
  });
  const guestsNow = () => a.log.filter((m) => m.type === "peers").pop().people.filter((p) => p.guest);
  const g0n = guestsNow().length;
  const s1 = await gc("phoneBrowser01"), s2 = await gc("phoneBrowser01"); await wait(150);
  check("Same browser twice (left and came back): one guest, not two", guestsNow().length === g0n + 1, guestsNow().length - g0n);
  check("…and the visitor cookie isn't what others see", !JSON.stringify(a.log).includes("phoneBrowser01"));
  const s3 = await gc("otherBrowser02"); await wait(150);
  check("Another browser: another guest", guestsNow().length === g0n + 2);
  s1.ws.close(); await wait(150);
  check("One of the two tabs closing keeps that guest", guestsNow().length === g0n + 2);
  s2.ws.close(); s3.ws.close(); await wait(150);
  check("Both gone: back to where it was", guestsNow().length === g0n);
  // a connection that stops answering (a phone that left without closing the page) is dropped after a missed ping
  const dead = await gc("frozenPhone03", { autoPong: false }); await wait(150);
  check("A silent connection shows as a guest at first", guestsNow().length === g0n + 1);
  await wait(1100);
  check("…and is dropped once it misses a ping", guestsNow().length === g0n && dead.ws.readyState !== 1, dead.ws.readyState);
  g1.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_guest1", data: { name: "g", x: 0, y: 0 } }));
  g1.ws.send(JSON.stringify({ type: "rename", name: "guest rename" }));
  await wait(200);
  check("Guest viewer's edit and rename are ignored", !a.log.some((m) => m.type === "op" && m.id === "t_guest1") && !a.log.some((m) => m.type === "board" && m.board.name === "guest rename"));
  await L("ana", "edit"); await wait(150);
  check("Guest's open board is told they can edit", g1.log.some((m) => m.type === "role" && m.role === "edit"));
  g1.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_guest2", data: { name: "g2", x: 0, y: 0 } }));
  g1.ws.send(JSON.stringify({ type: "rename", name: "guest rename 2" }));
  await wait(200);
  check("Guest editor's edit goes through", a.log.some((m) => m.type === "op" && m.id === "t_guest2"));
  check("Guest editor still can't rename", !a.log.some((m) => m.type === "board" && /guest rename/.test(m.board.name)));
  check("Guests can't use the API (401)", (await fetch(base + "/api/boards/main/access")).status === 401);
  await L("ana", "none"); await wait(150);
  check("Back to restricted: guest is closed with 'removed' (guest)", g1.log.some((m) => m.type === "no_access" && m.reason === "removed" && m.guest === true));
  check("Ana is unaffected", !a.log.some((m) => m.type === "no_access"));

  console.log("Who's here");
  await L("ana", "edit");
  const w1 = await sock("ben"); await wait(200);
  const peersNow = a.log.filter((m) => m.type === "peers").pop().people;
  const anaP = peersNow.find((p) => p.id === U.ana), benP = peersNow.find((p) => p.id === U.ben);
  check("People list carries a Google photo", anaP && anaP.avatar === "https://lh3.googleusercontent.com/a/ana-photo=s96-c", anaP);
  check("A non-Google photo address is dropped", benP && benP.avatar === null, benP);
  check("People list has roles", anaP.role === "admin" && benP.role === "edit", [anaP.role, benP.role]);
  check("No emails in the people list", !JSON.stringify(peersNow).includes("@"));
  w1.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_by1", data: { name: "z", x: 0, y: 0 } }));
  w1.ws.send(JSON.stringify({ type: "drag", id: "t_by1", x: 5, y: 5 }));
  await wait(200);
  check("Changes say who made them", a.log.some((m) => m.type === "op" && m.id === "t_by1" && m.by === U.ben));
  check("Drags say who is dragging", a.log.some((m) => m.type === "drag" && m.id === "t_by1" && m.by === U.ben));
  w1.ws.send(JSON.stringify({ type: "cursor", x: 120, y: 340, name: "Fake Name", color: "#000000" }));
  w1.ws.send(JSON.stringify({ type: "focus", id: "t_by1" }));
  await wait(200);
  const cur = a.log.find((m) => m.type === "cursor" && m.x === 120);
  check("Cursors reach others, with the server's name and color (not the sender's)", cur && cur.name === "Ben" && cur.color === "#c2410c" && cur.y === 340 && cur.sid, cur);
  check("Your own cursor isn't sent back to you", !w1.log.some((m) => m.type === "cursor"));
  check("'Editing this table' reaches others", a.log.some((m) => m.type === "focus" && m.id === "t_by1" && m.name === "Ben"));
  const late = await sock("cara"); await wait(150);
  check("Someone joining later sees who is in which table", late.log.some((m) => m.type === "focus" && m.id === "t_by1" && m.name === "Ben"));
  late.ws.close();
  w1.ws.close(); await wait(200);
  check("Leaving removes their cursor for others", a.log.some((m) => m.type === "gone" && m.sid === cur.sid));
  await L("ana", "view");
  const v1 = await sock("ben"); await wait(100);
  v1.ws.send(JSON.stringify({ type: "cursor", x: 7, y: 8 }));
  await wait(200);
  check("Viewers' cursors show too", a.log.some((m) => m.type === "cursor" && m.x === 7 && m.name === "Ben"));
  v1.ws.close(); await L("ana", "none");

  console.log("Invite suggestions");
  const inv = (await api("POST", "/api/boards", "ana", { name: "Invite test" })).body.id;
  const P = (who, q, board = inv) => api("GET", "/api/boards/" + board + "/people?q=" + encodeURIComponent(q), who);
  const all = await P("ana", "");
  check("Suggests people you work with (Cara shares a canvas with Ana)", all.status === 200 && all.body.people.some((p) => p.id === U.cara && p.name === "Cara"), all.body);
  check("Never suggests people you don't work with (Ben has an account but shares nothing)", !all.body.people.some((p) => p.id === U.ben) && !JSON.stringify(all.body).includes("ben@"));
  check("Typing a name finds them", (await P("ana", "car")).body.people.some((p) => p.id === U.cara));
  check("Typing the start of an email finds them", (await P("ana", "cara@")).body.people.some((p) => p.id === U.cara));
  check("Typing a stranger's exact email finds nothing (no account lookup)", (await P("ana", "ben@example.test")).body.people.length === 0);
  check("Wildcards are ignored", (await P("ana", "%")).body.people.every((p) => p.id !== U.ben));
  check("People already on the canvas aren't suggested", !(await P("ana", "", "main")).body.people.some((p) => p.id === U.cara));
  check("Non-admins can't ask for suggestions", (await P("ben", "")).status === 403);
  const addCara = await api("POST", "/api/boards/" + inv + "/access", "ana", { action: "add", userId: U.cara, role: "view" });
  check("Adding someone you work with gives access right away", addCara.status === 200 && db.canvas_members.some((m) => m.canvas_id === inv && m.user_id === U.cara && m.role === "view"), addCara.body);
  check("Adding them twice is refused", (await api("POST", "/api/boards/" + inv + "/access", "ana", { action: "add", userId: U.cara, role: "edit" })).status === 400);
  const addBen = await api("POST", "/api/boards/" + inv + "/access", "ana", { action: "add", userId: U.ben, role: "edit" });
  check("Adding a stranger by id is refused (invite by email instead)", addBen.status === 403 && !db.canvas_members.some((m) => m.canvas_id === inv && m.user_id === U.ben), addBen.body);
  check("Inviting a stranger by email still works", (await api("POST", "/api/boards/" + inv + "/access", "ana", { action: "invite", email: "new.person@example.test", role: "edit" })).status === 200);

  console.log("AI access (MCP)");
  const mk = await api("POST", "/api/tokens", "ana", { name: "Claude test" });
  const tok = mk.body && mk.body.token;
  check("Ana creates a token (shown once)", mk.status === 201 && /^cm_[A-Za-z0-9_-]{30,60}$/.test(tok || ""), mk.body);
  const tl = await api("GET", "/api/tokens", "ana");
  check("Token list shows name and prefix, never the token or its hash", tl.body.tokens.length === 1 && tl.body.tokens[0].name === "Claude test" && !JSON.stringify(tl.body).includes(tok) && !JSON.stringify(tl.body).includes("hash"), tl.body);
  check("Only a hash is stored", db.api_tokens.length === 1 && db.api_tokens[0].token_hash === require("crypto").createHash("sha256").update(tok).digest("hex") && !JSON.stringify(db.api_tokens).includes(tok));
  const rpc = async (token, body) => { const r = await fetch(base + "/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, body: j, www: r.headers.get("www-authenticate") }; };
  const tool = async (token, name, args) => (await rpc(token, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args || {} } })).body;
  const txt = (r) => (r && r.result && r.result.content && r.result.content[0].text) || JSON.stringify(r);
  const noTok = await rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  check("No token: 401 with WWW-Authenticate", noTok.status === 401 && /Bearer/.test(noTok.www || ""), noTok);
  check("Wrong token: 401", (await rpc("cm_" + "x".repeat(40), { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
  check("A session token can't be used for MCP (only cm_ tokens)", (await rpc("tok-ana", { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
  check("An MCP token can't manage tokens", (await fetch(base + "/api/tokens", { headers: { Authorization: "Bearer " + tok } })).status === 401);
  const init = await rpc(tok, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  check("initialize answers with the protocol version and server name", init.status === 200 && init.body.result.protocolVersion === "2025-06-18" && init.body.result.serverInfo.name === "comodel" && init.body.result.capabilities.tools, init.body);
  check("A notification gets 202 and no body", (await rpc(tok, { jsonrpc: "2.0", method: "notifications/initialized" })).status === 202);
  const tl2 = await rpc(tok, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  check("tools/list has the five tools", tl2.body.result.tools.map((t) => t.name).sort().join(",") === "create_canvas,get_schema,get_sql,list_canvases,update_schema", tl2.body.result.tools.map((t) => t.name));
  const lc = txt(await tool(tok, "list_canvases"));
  check("list_canvases shows Ana's canvases with roles, not Ben's", /Invite test .*your role: admin/.test(lc) && !/Ben's canvas/.test(lc), lc);
  const gs = txt(await tool(tok, "get_schema", { canvas: "main" }));
  check("get_schema returns the schema as code", /friend_requests \{/.test(gs) && /your role: admin/.test(gs), gs.slice(0, 120));
  const before = a.log.length;
  const up = await tool(tok, "update_schema", { canvas: "main", code: "comments {\n  id uuid pk\n  pop_id uuid not null > pops.id\n  body text\n}\n" });
  await wait(250);
  check("update_schema (merge) adds the table", /1 added|4 added/.test(txt(up)) && !up.result.isError, txt(up));
  check("...and people on the canvas see it live, as Ana's change", a.log.slice(before).some((m) => m.type === "op" && m.col === "entities" && m.doc && m.doc.name === "comments" && m.by === U.ana));
  const gs2 = txt(await tool(tok, "get_schema", { canvas: "main" }));
  check("Merge kept every other table", /friend_requests \{/.test(gs2) && /comments \{\n  id uuid pk\n  pop_id uuid not null > pops\.id\n  body text\n\}/.test(gs2));
  const bad = await tool(tok, "update_schema", { canvas: "main", code: "oops {\n  id int pk null\n}" });
  check("Bad code comes back as an error the assistant can fix, nothing changed", bad.result.isError && /Line 2/.test(txt(bad)), txt(bad));
  const badRef = await tool(tok, "update_schema", { canvas: "main", code: "x {\n  y int > nowhere.id\n}" });
  check("A reference to a missing table is refused", badRef.result.isError && /nowhere/.test(txt(badRef)), txt(badRef));
  check("get_sql returns SQL", /CREATE TABLE comments/.test(txt(await tool(tok, "get_sql", { canvas: "main" }))));
  const cc = txt(await tool(tok, "create_canvas", { name: "AI made", code: "a {\n  id int pk\n}\nb {\n  id int pk\n  a_id int not null > a.id\n}\n" }));
  const newId = (cc.match(/id ([a-z0-9]+)\)/) || [])[1];
  check("create_canvas makes a canvas with tables, Ana is admin", newId && db.canvas_members.some((m) => m.canvas_id === newId && m.user_id === U.ana && m.role === "admin") && /5 added/.test(cc), cc);
  const rp = txt(await tool(tok, "update_schema", { canvas: newId, code: "a {\n  id int pk\n}\n", mode: "replace" }));
  check("Replace mode removes tables that aren't in the code", /1 removed/.test(rp) && !/b \{/.test(txt(await tool(tok, "get_schema", { canvas: newId }))), rp);
  check("A canvas can be named instead of its id", /AI made/.test(txt(await tool(tok, "get_schema", { canvas: "ai made" }))));
  check("Unknown tool is a JSON-RPC error", (await tool(tok, "drop_everything", {})).error.code === -32602);
  const batch = await rpc(tok, [{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 2, method: "tools/list" }]);
  check("Batches work", Array.isArray(batch.body) && batch.body.length === 2);
  // Ben: not on main
  const btok = (await api("POST", "/api/tokens", "ben", { name: "Ben's AI" })).body.token;
  check("Ben's assistant can't read a canvas Ben can't open", /No canvas/.test(txt(await tool(btok, "get_schema", { canvas: "main" }))));
  await L("ana", "view");
  check("With link view, Ben's assistant can read it", /friend_requests/.test(txt(await tool(btok, "get_schema", { canvas: "main" }))));
  const bup = await tool(btok, "update_schema", { canvas: "main", code: "evil {\n  id int pk\n}" });
  check("...but not change it (view only)", bup.result.isError && /only view/.test(txt(bup)) && !txt(await tool(tok, "get_schema", { canvas: "main" })).includes("evil {"));
  await L("ana", "none");
  // revoke
  await api("DELETE", "/api/tokens/" + tl.body.tokens[0].id, "ana");
  check("A revoked token stops working", (await rpc(tok, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
  check("Ben can't revoke Ana's tokens", (await api("DELETE", "/api/tokens/" + db.api_tokens.find((t) => t.user_id === U.ben).id, "ana")).status === 200 && db.api_tokens.some((t) => t.user_id === U.ben));

  console.log("Versions");
  const VU = (rest) => "/api/boards/main/versions" + (rest || "");
  check("No versions yet", (await api("GET", VU(), "ana")).body.versions.length === 0);
  const ver1 = await api("POST", VU(), "ana", { name: "ver1 MVP" });
  check("An admin saves a version", ver1.status === 201 && ver1.body.name === "ver1 MVP" && db.canvas_versions.length === 1, ver1.body);
  check("The version holds the whole canvas (tables, columns, positions)", Object.keys(db.canvas_versions[0].data.entities).length === Object.keys(db.boards.find((b) => b.id === "main").data.entities || {}).length || Object.keys(db.canvas_versions[0].data.entities).length > 5);
  check("Open canvases hear about it", a.log.some((m) => m.type === "versions_changed"));
  const lv = await api("GET", VU(), "ana");
  check("List shows name, who saved it, and that it's mine", lv.body.versions[0].name === "ver1 MVP" && lv.body.versions[0].by === "Ana" && lv.body.versions[0].mine === true, lv.body.versions[0]);
  check("Someone not on the canvas can't see its versions", (await api("GET", VU(), "ben")).status === 403);
  await L("ana", "view");
  check("A viewer (by link) can list versions", (await api("GET", VU(), "ben")).status === 200);
  check("...but not save one", (await api("POST", VU(), "ben", { name: "nope" })).status === 403);
  check("...or restore one", (await api("POST", VU("/" + ver1.body.id + "/restore"), "ben")).status === 403);
  check("...or delete one", (await api("DELETE", VU("/" + ver1.body.id), "ben")).status === 403);
  await L("ana", "none");
  // change the canvas, then restore ver1
  const before2 = a.log.length;
  a.ws.send(JSON.stringify({ type: "op", action: "set", col: "entities", id: "t_after_v1", data: { name: "after_v1", x: 0, y: 0 } }));
  await wait(200);
  const one = await api("GET", VU("/" + ver1.body.id), "ana");
  check("A version can be fetched with its data (for comparing)", one.status === 200 && one.body.data && one.body.data.entities && !one.body.data.entities.t_after_v1);
  const rs = await api("POST", VU("/" + ver1.body.id + "/restore"), "ana");
  await wait(250);
  check("Restore works and first saves what was there", rs.status === 200 && rs.body.backup && /Before restoring/.test(rs.body.backup.name) && db.canvas_versions.length === 2, rs.body);
  check("...the table added after ver1 is removed live for people on the canvas", a.log.slice(before2).some((m) => m.type === "op" && m.action === "delete" && m.id === "t_after_v1"));
  const backupData = db.canvas_versions.find((v) => /Before restoring/.test(v.name)).data;
  check("...and the backup still has it (so the restore can be undone)", !!backupData.entities.t_after_v1);
  const back = await api("POST", VU("/" + rs.body.backup.id + "/restore"), "ana");
  await wait(250);
  check("Restoring the backup brings it back", back.status === 200 && a.log.some((m) => m.type === "op" && m.action === "set" && m.id === "t_after_v1"));
  const del = await api("DELETE", VU("/" + ver1.body.id), "ana");
  check("An admin deletes a version", del.status === 200 && !db.canvas_versions.some((v) => v.id === ver1.body.id));
  check("Version ids must look right", (await api("GET", "/api/boards/main/versions/not-an-id", "ana")).status !== 200);

  console.log("Comments");
  const ent = Object.keys(db.boards.find((x) => x.id === "main").data.entities || {})[0] || Object.keys((await sock("ana")).first.state.entities)[0];
  const say = (s, obj) => s.ws.send(JSON.stringify({ type: "comment", ...obj }));
  const lastThread = (log) => { const ops = log.filter((m) => m.type === "op" && m.col === "comments"); return ops[ops.length - 1]; };
  const nA = a.log.length;
  say(a, { action: "add", entity: ent, text: "Should this be a uuid? @Ben", mentions: [U.ben] });
  await wait(200);
  const th = lastThread(a.log.slice(nA));
  check("Ana starts a thread; everyone gets it as a 'comments' op", th && th.action === "set" && th.doc.text.startsWith("Should") && th.doc.author.name === "Ana" && th.doc.mentions[0] === U.ben, th);
  const tid = th.id;
  check("The author and time come from the server", th.doc.author.id === U.ana && !!th.doc.at);
  await L("ana", "view");
  const bv = await sock("ben"); await wait(100);
  check("A viewer (Ben, by link) sees existing comments when joining", bv.first.state.comments && bv.first.state.comments[tid]);
  say(bv, { action: "reply", id: tid, text: "Yes, uuid please" }); await wait(200);
  check("A viewer can reply", lastThread(a.log).doc.replies.length === 1 && lastThread(a.log).doc.replies[0].author.name === "Ben");
  const nB = a.log.length;
  say(bv, { action: "edit", id: tid, text: "hijacked" }); say(bv, { action: "delete", id: tid }); say(bv, { action: "resolve", id: tid });
  await wait(250);
  check("A viewer can't edit, delete or resolve someone else's thread", !a.log.slice(nB).some((m) => m.type === "op" && m.col === "comments") && lastThread(a.log).doc.text.startsWith("Should"));
  const replyId = lastThread(a.log).doc.replies[0].id;
  say(bv, { action: "edit", id: tid, reply: replyId, text: "Yes, uuid please (v4)" }); await wait(200);
  check("...but can edit their own reply", lastThread(a.log).doc.replies[0].text === "Yes, uuid please (v4)" && lastThread(a.log).doc.replies[0].edited);
  say(a, { action: "resolve", id: tid }); await wait(200);
  check("The author resolves it", lastThread(a.log).doc.resolved === true && lastThread(a.log).doc.resolvedBy.name === "Ana");
  say(bv, { action: "reply", id: tid, text: "one more thing" }); await wait(200);
  check("A new reply reopens a resolved thread", lastThread(a.log).doc.resolved === false && lastThread(a.log).doc.replies.length === 2);
  say(a, { action: "add", entity: "nope_not_a_table", text: "x" }); await wait(150);
  check("Comments must be on a table that exists", !Object.values(lastThread(a.log).doc ? { x: 1 } : {}).length || !a.log.slice(-3).some((m) => m.type === "op" && m.col === "comments" && m.doc && m.doc.target.entity === "nope_not_a_table"));
  say(a, { action: "delete", id: tid, reply: replyId }); await wait(200);
  check("An admin can delete someone else's reply", lastThread(a.log).doc.replies.length === 1);
  const gst = await guest(); await wait(100);
  const nG = a.log.length;
  gst.ws.send(JSON.stringify({ type: "comment", action: "add", entity: ent, text: "anon spam" })); await wait(200);
  check("Guests can read comments but not post (they're told to sign in)", gst.first.state.comments && !a.log.slice(nG).some((m) => m.type === "op" && m.col === "comments") && gst.log.some((m) => m.type === "comment_error"));
  const mem = await api("GET", "/api/boards/main/members", "ben");
  check("Anyone on the canvas can list its members for @mentions (names only, no emails)", mem.status === 200 && mem.body.members.some((m) => m.name === "Ana") && !JSON.stringify(mem.body).includes("@"));
  await wait(700);
  check("Comments are saved with the canvas", !!(db.boards.find((x) => x.id === "main").data.comments || {})[tid]);
  say(a, { action: "delete", id: tid }); await wait(200);
  check("The author deletes the thread", a.log.some((m) => m.type === "op" && m.col === "comments" && m.action === "delete" && m.id === tid));
  const vSave = await api("POST", "/api/boards/main/versions", "ana", { name: "with comments?" });
  check("Versions don't store comments (they're about the schema)", vSave.status === 201 && !db.canvas_versions.find((v) => v.id === vSave.body.id).data.comments);
  bv.ws.close(); gst.ws.close(); await L("ana", "none");

  console.log("The first canvas is ordinary");
  check("An editor can't delete it", (await api("DELETE", "/api/boards/main", "ben")).status === 403);
  const delMain = await api("DELETE", "/api/boards/main", "ana");
  await wait(150);
  check("Its admin can delete it", delMain.status === 200 && !db.boards.some((b) => b.id === "main"), delMain.body);
  check("People who had it open are told", a.log.some((m) => m.type === "deleted"));
  check("Its link now says it doesn't exist (not re-created from the example)", (await sock("ana")).first.type === "missing");
  await wait(800);
  check("Still gone after the save timer (nothing wrote it back)", !db.boards.some((b) => b.id === "main"));

  console.log(`\n${pass} passed, ${failN} failed`);
  [a, b1, b2].forEach((s) => s.ws.close()); p.kill("SIGTERM"); await wait(300); fake.close(); process.exit(failN ? 1 : 0);
})();
