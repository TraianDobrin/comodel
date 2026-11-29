// Schema Board server: serves the pages and syncs each canvas live over WebSockets.
// Run:  node server.js        (then open http://localhost:3000)
//
// Canvases ("boards"): every canvas has an id and its own link, /b/<id>. The main canvas (BOARD_ID, default
// "main") is also at /. The list of canvases is at /boards. Each canvas is its own live room.
//
// Where canvases are saved:
//   - SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY set  -> one row per canvas in the Supabase table "boards" (Render)
//   - otherwise                                       -> local files: the main canvas in DATA_FILE (default
//                                                        schema.json), others in BOARDS_DIR (default boards/)
// The main canvas starts from seed-schema.json the first time it has no saved data.
//
// Accounts and access (on when SUPABASE_PUBLISHABLE_KEY is set too):
//   - everyone signs in; each canvas has its own members with a role: view, edit or admin
//   - view: see it live; edit: change tables/columns/links; admin: also rename, share and delete it
//   - people who aren't members can't see a canvas; they can ask for access, and an admin approves it
//   - members/invites/requests live in Supabase tables canvas_members, canvas_invites, canvas_requests
//     (or BOARDS_DIR/access.json when running on local files)
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "schema.json");
const BOARDS_DIR = process.env.BOARDS_DIR || path.join(__dirname, "boards");
const ACCESS_FILE = path.join(BOARDS_DIR, "access.json");
const SEED_FILE = path.join(__dirname, "seed-schema.json");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SUPABASE_PUBLISHABLE_KEY = process.env.SUPABASE_PUBLISHABLE_KEY || "";
const AUTH = !!(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
const MAIN_ID = process.env.BOARD_ID || "main";
const GOATCOUNTER_CODE = /^[a-z0-9-]{2,50}$/.test(process.env.GOATCOUNTER_CODE || "") ? process.env.GOATCOUNTER_CODE : "";
const COLS = ["entities", "attrs", "links"];
const ROLES = ["view", "edit", "admin"];
const RANK = { view: 1, edit: 2, admin: 3 };
const atLeast = (role, need) => (RANK[role] || 0) >= RANK[need];
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id);
const validUuid = (id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);
const validEmail = (e) => typeof e === "string" && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const nameOf = (id, data) => (data && typeof data.name === "string" && data.name.trim()) || (id === MAIN_ID ? "Main canvas" : "Untitled canvas");

// ---- Supabase REST helper (secret key; server only) ----
const supabase = SUPABASE_URL && SUPABASE_KEY ? (() => {
  // Older "service_role" keys are JWTs (eyJ...) and also go in Authorization; newer "sb_secret_..." keys only go in apikey.
  const headers = { apikey: SUPABASE_KEY, ...(SUPABASE_KEY.startsWith("eyJ") ? { Authorization: "Bearer " + SUPABASE_KEY } : {}), "Content-Type": "application/json" };
  return async function rest(method, pathAndQuery, body, prefer) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, { method, headers: { ...headers, ...(prefer ? { Prefer: prefer } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`Supabase ${method} ${pathAndQuery.split("?")[0]} failed (${r.status}): ${await r.text()}`);
    return r.status === 204 || r.headers.get("content-length") === "0" ? null : r.json().catch(() => null);
  };
})() : null;
const inList = (ids) => "(" + ids.map((x) => '"' + String(x).replace(/"/g, "") + '"').join(",") + ")";

// ---- canvas storage: Supabase or local files ----
const supaStore = supabase && {
  async load(id) { const rows = await supabase("GET", `boards?id=eq.${encodeURIComponent(id)}&select=data`); return rows.length ? rows[0].data : null; },
  async save(id, data) { await supabase("POST", "boards?on_conflict=id", { id, data, updated_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal"); },
  async remove(id) { await supabase("DELETE", `boards?id=eq.${encodeURIComponent(id)}`, undefined, "return=minimal"); },
  async list(ids) {
    if (ids && !ids.length) return [];
    const filter = ids ? `id=in.${encodeURIComponent(inList(ids))}&` : "";
    const rows = await supabase("GET", `boards?${filter}select=id,updated_at,name:data->>name,owner:data->>owner&order=updated_at.desc`);
    return rows.map((b) => ({ id: b.id, name: nameOf(b.id, { name: b.name }), updated_at: b.updated_at, main: b.id === MAIN_ID, owner: b.owner || null }));
  },
};
const fileOf = (id) => (id === MAIN_ID ? DATA_FILE : path.join(BOARDS_DIR, id + ".json"));
const fileStore = {
  async load(id) { return readJson(fileOf(id)); },
  async save(id, data) {
    if (id !== MAIN_ID) await fs.promises.mkdir(BOARDS_DIR, { recursive: true });
    await fs.promises.writeFile(fileOf(id), JSON.stringify(data, null, 2));
  },
  async remove(id) { await fs.promises.rm(fileOf(id), { force: true }); },
  async list(only) {
    let ids = [MAIN_ID];
    try { for (const f of fs.readdirSync(BOARDS_DIR)) if (f.endsWith(".json") && f !== "access.json" && validId(f.slice(0, -5))) ids.push(f.slice(0, -5)); } catch {}
    if (only) ids = ids.filter((id) => only.includes(id));
    return ids.filter((id) => fs.existsSync(fileOf(id))).map((id) => { const d = readJson(fileOf(id)); return { id, name: nameOf(id, d), updated_at: fs.statSync(fileOf(id)).mtime.toISOString(), main: id === MAIN_ID, owner: (d && d.owner) || null }; })
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },
};
const store = supaStore || fileStore;

// ---- access: members, invites, requests ----
const supaAccess = supabase && {
  async roleOf(canvas, uid) { const r = await supabase("GET", `canvas_members?canvas_id=eq.${encodeURIComponent(canvas)}&user_id=eq.${uid}&select=role`); return r[0] ? r[0].role : null; },
  async memberships(uid) { return (await supabase("GET", `canvas_members?user_id=eq.${uid}&select=canvas_id,role`)).map((r) => ({ canvas: r.canvas_id, role: r.role })); },
  async members(canvas) { return (await supabase("GET", `canvas_members?canvas_id=eq.${encodeURIComponent(canvas)}&select=user_id,role,created_at&order=created_at`)).map((r) => ({ id: r.user_id, role: r.role })); },
  async setMember(canvas, uid, role, by) { await supabase("POST", "canvas_members?on_conflict=canvas_id,user_id", { canvas_id: canvas, user_id: uid, role, added_by: by || null }, "resolution=merge-duplicates,return=minimal"); },
  async removeMember(canvas, uid) { await supabase("DELETE", `canvas_members?canvas_id=eq.${encodeURIComponent(canvas)}&user_id=eq.${uid}`, undefined, "return=minimal"); },
  async invites(canvas) { return (await supabase("GET", `canvas_invites?canvas_id=eq.${encodeURIComponent(canvas)}&select=email,role&order=created_at`)); },
  async invitesFor(email) { return (await supabase("GET", `canvas_invites?email=eq.${encodeURIComponent(email)}&select=canvas_id,role,invited_by`)).map((r) => ({ canvas: r.canvas_id, role: r.role, by: r.invited_by })); },
  async setInvite(canvas, email, role, by) { await supabase("POST", "canvas_invites?on_conflict=canvas_id,email", { canvas_id: canvas, email, role, invited_by: by || null }, "resolution=merge-duplicates,return=minimal"); },
  async removeInvite(canvas, email) { await supabase("DELETE", `canvas_invites?canvas_id=eq.${encodeURIComponent(canvas)}&email=eq.${encodeURIComponent(email)}`, undefined, "return=minimal"); },
  async requests(canvas) { return (await supabase("GET", `canvas_requests?canvas_id=eq.${encodeURIComponent(canvas)}&select=user_id,created_at&order=created_at`)).map((r) => ({ id: r.user_id, at: r.created_at })); },
  async hasRequest(canvas, uid) { return (await supabase("GET", `canvas_requests?canvas_id=eq.${encodeURIComponent(canvas)}&user_id=eq.${uid}&select=user_id`)).length > 0; },
  async addRequest(canvas, uid) { await supabase("POST", "canvas_requests?on_conflict=canvas_id,user_id", { canvas_id: canvas, user_id: uid }, "resolution=ignore-duplicates,return=minimal"); },
  async removeRequest(canvas, uid) { await supabase("DELETE", `canvas_requests?canvas_id=eq.${encodeURIComponent(canvas)}&user_id=eq.${uid}`, undefined, "return=minimal"); },
  async profiles(ids) { if (!ids.length) return {}; const rows = await supabase("GET", `profiles?id=in.${encodeURIComponent(inList(ids))}&select=id,display_name,color`); return Object.fromEntries(rows.map((p) => [p.id, { name: p.display_name, color: p.color }])); },
};
// Local-file version (same behaviour), kept in BOARDS_DIR/access.json.
const fileAccess = (() => {
  const read = () => readJson(ACCESS_FILE) || { members: {}, invites: {}, requests: {} };
  const write = async (a) => { await fs.promises.mkdir(BOARDS_DIR, { recursive: true }); await fs.promises.writeFile(ACCESS_FILE, JSON.stringify(a, null, 2)); };
  const edit = async (fn) => { const a = read(); fn(a); await write(a); };
  return {
    async roleOf(c, uid) { return (read().members[c] || {})[uid] || null; },
    async memberships(uid) { return Object.entries(read().members).filter(([, m]) => m[uid]).map(([c, m]) => ({ canvas: c, role: m[uid] })); },
    async members(c) { return Object.entries(read().members[c] || {}).map(([id, role]) => ({ id, role })); },
    async setMember(c, uid, role) { await edit((a) => { (a.members[c] = a.members[c] || {})[uid] = role; }); },
    async removeMember(c, uid) { await edit((a) => { if (a.members[c]) delete a.members[c][uid]; }); },
    async invites(c) { return Object.entries(read().invites[c] || {}).map(([email, role]) => ({ email, role })); },
    async invitesFor(email) { return Object.entries(read().invites).filter(([, m]) => m[email]).map(([c, m]) => ({ canvas: c, role: m[email] })); },
    async setInvite(c, email, role) { await edit((a) => { (a.invites[c] = a.invites[c] || {})[email] = role; }); },
    async removeInvite(c, email) { await edit((a) => { if (a.invites[c]) delete a.invites[c][email]; }); },
    async requests(c) { return Object.entries(read().requests[c] || {}).map(([id, at]) => ({ id, at })); },
    async hasRequest(c, uid) { return !!(read().requests[c] || {})[uid]; },
    async addRequest(c, uid) { await edit((a) => { (a.requests[c] = a.requests[c] || {})[uid] = new Date().toISOString(); }); },
    async removeRequest(c, uid) { await edit((a) => { if (a.requests[c]) delete a.requests[c][uid]; }); },
    async profiles(ids) { return Object.fromEntries(ids.map((id) => [id, profileCache.get(id) || { name: "Someone", color: "#0d7480" }])); },
    async removeCanvas(c) { await edit((a) => { delete a.members[c]; delete a.invites[c]; delete a.requests[c]; }); },
  };
})();
const access = supaAccess || fileAccess;
const profileCache = new Map(); // user id -> { name, color } of people seen by this server (used in local-file mode)

// Turn email invites into memberships once that person signs in.
async function claimInvites(user) {
  if (!user.email) return;
  const inv = await access.invitesFor(user.email);
  for (const i of inv) {
    const current = await access.roleOf(i.canvas, user.id);
    if (!current || RANK[i.role] > RANK[current]) await access.setMember(i.canvas, user.id, i.role, i.by);
    await access.removeInvite(i.canvas, user.email);
    await access.removeRequest(i.canvas, user.id);
  }
}
// The role someone has on a canvas (null = no access). With accounts off, everyone is admin.
async function roleFor(user, canvas) {
  if (!AUTH) return "admin";
  if (!user || !user.id) return null;
  let role = await access.roleOf(canvas, user.id);
  if (!role) {
    // a canvas made by an older version: its recorded owner becomes its admin the first time it's opened
    const members = await access.members(canvas);
    if (!members.length) {
      const b = await getBoard(canvas);
      if (b && b.state.owner === user.id) { await access.setMember(canvas, user.id, "admin"); role = "admin"; }
    }
  }
  return role;
}

// ---- canvases in memory: loaded when someone opens one, saved shortly after each change ----
const boards = new Map(); // id -> { id, state, clients:Set, timer, saving, dirty, unloadTimer }
const loading = new Map(); // id -> Promise<board|null>
function getBoard(id) {
  if (boards.has(id)) return Promise.resolve(boards.get(id));
  if (loading.has(id)) return loading.get(id);
  const p = (async () => {
    let data = await store.load(id), seeded = false;
    if (!data && id === MAIN_ID) { data = readJson(SEED_FILE); seeded = !!data; if (data) console.log("Main canvas had no saved data: started from seed-schema.json."); }
    if (!data) return null; // canvases are only created from the Canvases page, not by typing a link
    const b = { id, state: data, clients: new Set(), timer: null, saving: false, dirty: false, unloadTimer: null };
    for (const c of COLS) b.state[c] = b.state[c] || {};
    boards.set(id, b);
    if (seeded) save(b);
    return b;
  })().finally(() => loading.delete(id));
  loading.set(id, p);
  return p;
}
function save(b) { b.dirty = true; clearTimeout(b.timer); b.timer = setTimeout(() => flush(b), 500); }
async function flush(b) {
  if (b.deleted || b.saving || !b.dirty) return; // never write a deleted canvas back
  b.saving = true; b.dirty = false;
  try { await store.save(b.id, b.state); }
  catch (e) { console.error(e.message); b.dirty = true; setTimeout(() => flush(b), 5000); }
  finally { b.saving = false; if (b.dirty) save(b); }
}
// Render stops the server with SIGTERM on deploys and sleep: save every canvas before exiting.
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, async () => {
  await Promise.all([...boards.values()].map((b) => { clearTimeout(b.timer); b.dirty = b.dirty || b.timer != null; b.saving = false; return flush(b); }));
  process.exit(0);
});

// ---- sign-in check (Supabase Auth) ----
// A sign-in token is checked by asking Supabase Auth who it belongs to (Supabase's recommended check).
const tokenCache = new Map(); // token -> { user, until }
async function verifyToken(token, fresh = false) {
  if (!token || typeof token !== "string" || token.length > 8192) return null;
  const hit = tokenCache.get(token);
  if (!fresh && hit && hit.until > Date.now()) return hit.user;
  const h = { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + token };
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: h });
  if (!r.ok) return null;
  const u = await r.json();
  if (!u || !u.id) return null;
  let profile = null;
  try {
    const pr = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(u.id)}&select=display_name,color,avatar_url`, { headers: h });
    if (pr.ok) profile = (await pr.json())[0] || null;
  } catch {}
  const user = {
    id: u.id,
    email: String(u.email || "").toLowerCase(), // server-only: used to match invites, never sent to other people
    name: (profile && profile.display_name) || String(u.email || "").split("@")[0] || "Someone",
    color: (profile && /^#[0-9a-fA-F]{6}$/.test(profile.color || "") && profile.color) || "#0d7480",
    avatar: (profile && /^https:\/\//.test(profile.avatar_url || "") && profile.avatar_url) || null,
  };
  profileCache.set(user.id, { name: user.name, color: user.color });
  if (!hit || fresh) { try { await claimInvites(user); } catch (e) { console.error("Couldn't apply invites:", e.message); } }
  if (tokenCache.size > 2000) tokenCache.clear();
  tokenCache.set(token, { user, until: Date.now() + 60000 });
  return user;
}
const bearerOf = (req) => String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
async function requireUser(req, res) {
  if (!AUTH) return { id: null };
  let u = null;
  try { u = await verifyToken(bearerOf(req)); } catch (e) { console.error("Auth check failed:", e.message); }
  if (!u) { sendJson(res, 401, { error: "Please sign in." }); return null; }
  return u;
}

// ---- live updates to people already on a canvas when their access changes ----
async function refreshAccess(canvas, uid) {
  const b = boards.get(canvas); if (!b) return;
  const role = await access.roleOf(canvas, uid);
  for (const c of [...b.clients]) if (c.user && c.user.id === uid) {
    if (!role) { send(c, { type: "no_access", reason: "removed" }); c.close(); }
    else { c.role = role; send(c, { type: "role", role }); }
  }
}

// ---- HTTP ----
const sendJson = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((ok) => { let body = ""; req.on("data", (c) => { body += c; if (body.length > 20000) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(body || "{}")); } catch { ok({}); } }); });
const serveFile = (res, rel) => {
  const full = path.join(__dirname, "public", path.normalize(rel));
  if (!full.startsWith(path.join(__dirname, "public"))) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(full)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
    res.end(buf);
  });
};
const fail = (res, e, msg) => { console.error(e.message); sendJson(res, 502, { error: msg }); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (p === "/healthz") { res.writeHead(200); return res.end("ok"); }
  // Public settings for the pages (the publishable key is meant to be public).
  // Visitor counting with GoatCounter (goatcounter.com): on when GOATCOUNTER_CODE is set (your GoatCounter name).
  // Canvas links are counted as "/canvas" so canvas ids aren't sent to GoatCounter. Off locally (it skips localhost).
  if (p === "/analytics.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    if (!GOATCOUNTER_CODE) return res.end("// visitor counting is off (set GOATCOUNTER_CODE to turn it on)\n");
    return res.end(`(function () {
  window.goatcounter = { path: function (p) { return /^\\/b\\//.test(location.pathname) ? "/canvas" : location.pathname; } };
  var s = document.createElement("script");
  s.async = true; s.src = "https://gc.zgo.at/count.js";
  s.setAttribute("data-goatcounter", ${JSON.stringify("https://" + GOATCOUNTER_CODE + ".goatcounter.com/count")});
  document.head.appendChild(s);
})();\n`);
  }
  if (p === "/config.js") {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
    return res.end("window.SB_CONFIG = " + JSON.stringify(AUTH ? { url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY } : { url: null, key: null }) + ";");
  }

  // List: only the canvases you're a member of, with your role.
  if (p === "/api/boards" && req.method === "GET") {
    const user = await requireUser(req, res); if (!user) return;
    try {
      if (!AUTH) return sendJson(res, 200, (await store.list()).map((b) => ({ ...b, role: "admin" })));
      const mine = await access.memberships(user.id);
      const roles = Object.fromEntries(mine.map((m) => [m.canvas, m.role]));
      // canvases from older versions that this person created but nobody is a member of yet
      for (const b of await store.list()) if (!roles[b.id] && b.owner === user.id && !(await access.members(b.id)).length) { await access.setMember(b.id, user.id, "admin"); roles[b.id] = "admin"; }
      const list = await store.list(Object.keys(roles));
      return sendJson(res, 200, list.map((b) => ({ id: b.id, name: b.name, updated_at: b.updated_at, main: b.main, role: roles[b.id] })));
    } catch (e) { return fail(res, e, "Couldn't load the list of canvases."); }
  }

  // Create: you become its admin.
  if (p === "/api/boards" && req.method === "POST") {
    const body = await readBody(req);
    const user = await requireUser(req, res); if (!user) return;
    const name = String(body.name || "").trim().slice(0, 80) || "Untitled canvas";
    const id = crypto.randomBytes(6).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase() || crypto.randomUUID().slice(0, 8);
    try {
      await store.save(id, { name, owner: user.id, created_at: new Date().toISOString(), entities: {}, attrs: {}, links: {} });
      if (AUTH) await access.setMember(id, user.id, "admin", user.id);
      return sendJson(res, 201, { id, name });
    } catch (e) { return fail(res, e, "Couldn't create the canvas."); }
  }

  const m = p.match(/^\/api\/boards\/([A-Za-z0-9_-]{1,40})(\/access|\/request)?$/);
  if (m) {
    const id = m[1], sub = m[2] || "";
    const user = await requireUser(req, res); if (!user) return;
    let role;
    try { role = await roleFor(user, id); } catch (e) { return fail(res, e, "Couldn't check your access."); }

    // Delete: admins only; the main canvas can't be deleted.
    if (!sub && req.method === "DELETE") {
      if (!atLeast(role, "admin")) return sendJson(res, 403, { error: "Only admins of this canvas can delete it." });
      if (id === MAIN_ID) return sendJson(res, 400, { error: "The main canvas can't be deleted." });
      try {
        const b = boards.get(id);
        if (b) { b.deleted = true; clearTimeout(b.timer); clearTimeout(b.unloadTimer); }
        await store.remove(id); // Supabase removes its members/invites/requests too (on delete cascade)
        if (!supaAccess) await fileAccess.removeCanvas(id);
        if (b) { b.clients.forEach((c) => { send(c, { type: "deleted" }); c.close(); }); boards.delete(id); }
        return sendJson(res, 200, { deleted: id });
      } catch (e) {
        const b = boards.get(id); if (b) b.deleted = false;
        return fail(res, e, "Couldn't delete the canvas.");
      }
    }

    // Ask for access (people who aren't members yet).
    if (sub === "/request" && req.method === "POST") {
      if (!AUTH) return sendJson(res, 400, { error: "Accounts are off." });
      if (role) return sendJson(res, 200, { role });
      try {
        if (!(await store.load(id))) return sendJson(res, 404, { error: "This canvas doesn't exist." });
        await access.addRequest(id, user.id);
        // tell admins who have the canvas open, so their Share panel can update
        const b = boards.get(id);
        if (b) for (const c of b.clients) if (atLeast(c.role, "admin")) send(c, { type: "access_changed" });
        return sendJson(res, 200, { requested: true });
      } catch (e) { return fail(res, e, "Couldn't send the request."); }
    }

    // Sharing: see and change who has access (admins only).
    if (sub === "/access") {
      if (!AUTH) return sendJson(res, 400, { error: "Accounts are off." });
      if (!atLeast(role, "admin")) return sendJson(res, 403, { error: "Only admins of this canvas can manage access." });
      if (req.method === "GET") {
        try {
          const [members, invites, requests] = await Promise.all([access.members(id), access.invites(id), access.requests(id)]);
          const names = await access.profiles([...members.map((x) => x.id), ...requests.map((x) => x.id)]);
          const who = (uid) => names[uid] || { name: "Someone", color: "#0d7480" };
          return sendJson(res, 200, {
            you: user.id,
            members: members.map((x) => ({ id: x.id, role: x.role, ...who(x.id) })),
            invites, requests: requests.map((x) => ({ id: x.id, at: x.at, ...who(x.id) })),
          });
        } catch (e) { return fail(res, e, "Couldn't load who has access."); }
      }
      if (req.method === "POST") {
        const body = await readBody(req);
        const r = ROLES.includes(body.role) ? body.role : null;
        try {
          const members = await access.members(id);
          const admins = members.filter((x) => x.role === "admin").map((x) => x.id);
          const lastAdmin = (uid) => admins.length === 1 && admins[0] === uid;
          switch (body.action) {
            case "invite": {
              const email = String(body.email || "").trim().toLowerCase();
              if (!validEmail(email)) return sendJson(res, 400, { error: "That doesn't look like an email address." });
              if (!r) return sendJson(res, 400, { error: "Pick a role." });
              await access.setInvite(id, email, r, user.id);
              break;
            }
            case "uninvite": await access.removeInvite(id, String(body.email || "").toLowerCase()); break;
            case "set": {
              if (!validUuid(body.userId) || !r) return sendJson(res, 400, { error: "Pick a person and a role." });
              if (!members.some((x) => x.id === body.userId)) return sendJson(res, 404, { error: "That person isn't on this canvas." });
              if (r !== "admin" && lastAdmin(body.userId)) return sendJson(res, 400, { error: "A canvas needs at least one admin. Make someone else admin first." });
              await access.setMember(id, body.userId, r, user.id); await refreshAccess(id, body.userId);
              break;
            }
            case "remove": {
              if (!validUuid(body.userId)) return sendJson(res, 400, { error: "Pick a person." });
              if (lastAdmin(body.userId)) return sendJson(res, 400, { error: "A canvas needs at least one admin. Make someone else admin first." });
              await access.removeMember(id, body.userId); await refreshAccess(id, body.userId);
              break;
            }
            case "approve": {
              if (!validUuid(body.userId) || !r) return sendJson(res, 400, { error: "Pick a role." });
              if (!(await access.hasRequest(id, body.userId))) return sendJson(res, 404, { error: "That request is gone." });
              await access.setMember(id, body.userId, r, user.id); await access.removeRequest(id, body.userId);
              break;
            }
            case "deny": if (validUuid(body.userId)) await access.removeRequest(id, body.userId); break;
            default: return sendJson(res, 400, { error: "Unknown action." });
          }
          return sendJson(res, 200, { ok: true });
        } catch (e) { return fail(res, e, "Couldn't change access."); }
      }
    }
    return sendJson(res, 405, { error: "Not allowed." });
  }

  if (p === "/" || /^\/b\/[A-Za-z0-9_-]{1,40}\/?$/.test(p)) return serveFile(res, "index.html");
  if (p === "/boards" || p === "/boards/") return serveFile(res, "boards.html");
  if (p === "/login" || p === "/login/") return serveFile(res, "login.html");
  return serveFile(res, p.slice(1));
});

// ---- WebSockets: one room per canvas (ws://host/ws?board=<id>; no id = main canvas) ----
const wss = new WebSocketServer({ server });
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (b, msg, except) => b.clients.forEach((c) => c !== except && send(c, msg));
// Who's here: one entry per signed-in person (a person with two tabs counts once).
function sendPeers(b) {
  const people = new Map();
  for (const c of b.clients) if (c.user && c.user.id && !people.has(c.user.id)) people.set(c.user.id, { id: c.user.id, name: c.user.name, color: c.user.color, avatar: c.user.avatar, role: c.role });
  b.clients.forEach((c) => send(c, { type: "peers", count: b.clients.size, people: [...people.values()], you: c.user && c.user.id }));
}

// With accounts on, the first message on a socket must be { type: "auth", token }.
wss.on("connection", (ws, req) => {
  const id = new URL(req.url, "http://x").searchParams.get("board") || MAIN_ID;
  if (!validId(id)) { send(ws, { type: "missing" }); return ws.close(); }
  if (!AUTH) return join(ws, id, null);
  const timer = setTimeout(() => { send(ws, { type: "auth_failed" }); ws.close(); }, 10000);
  ws.once("message", async (raw) => {
    clearTimeout(timer);
    let m = null; try { m = JSON.parse(raw); } catch {}
    let user = null;
    try { if (m && m.type === "auth") user = await verifyToken(m.token); } catch (e) { console.error("Auth check failed:", e.message); }
    if (!user) { send(ws, { type: "auth_failed" }); return ws.close(); }
    join(ws, id, user);
  });
});

async function join(ws, id, user) {
  ws.user = user;
  let b, role;
  try {
    b = await getBoard(id);
    if (b) role = await roleFor(user, id);
  } catch (e) { console.error(e.message); send(ws, { type: "error", message: "Couldn't load this canvas. Try again in a moment." }); return ws.close(); }
  if (!b) { send(ws, { type: "missing" }); return ws.close(); }
  if (!role) {
    // not a member: say so (no canvas content) and whether they already asked
    let requested = false; try { requested = await access.hasRequest(id, user.id); } catch {}
    send(ws, { type: "no_access", requested });
    return ws.close();
  }
  if (ws.readyState !== 1) return;
  ws.role = role;
  clearTimeout(b.unloadTimer);
  b.clients.add(ws);
  send(ws, { type: "init", state: b.state, board: { id, name: nameOf(id, b.state) }, role });
  sendPeers(b);

  ws.on("message", (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "profile" && AUTH) {     // someone changed their name/color: refresh it for everyone
      verifyToken(msg.token, true).then((u) => { if (u && ws.user && u.id === ws.user.id) { ws.user = u; sendPeers(b); } }).catch(() => {});
      return;
    }
    if (!atLeast(ws.role, "edit")) return;     // view-only: nothing below is allowed
    if (msg.type === "drag") {                // live position while someone drags (not saved)
      if (validId(msg.id)) broadcast(b, { type: "drag", id: msg.id, x: +msg.x || 0, y: +msg.y || 0, done: !!msg.done }, ws);
      return;
    }
    if (msg.type === "rename") {              // canvas name: admins only
      if (!atLeast(ws.role, "admin")) return;
      const name = String(msg.name || "").trim().slice(0, 80);
      if (!name) return;
      b.state.name = name; save(b);
      broadcast(b, { type: "board", board: { id, name } });
      return;
    }
    if (msg.type !== "op" || !COLS.includes(msg.col) || !validId(msg.id)) return;
    const { col, id: docId, action } = msg;
    const data = msg.data && typeof msg.data === "object" ? msg.data : {};
    const st = b.state;
    if (action === "set") st[col][docId] = data;
    else if (action === "patch") { if (!st[col][docId]) return; st[col][docId] = Object.assign({}, st[col][docId], data); }
    else if (action === "delete") delete st[col][docId];
    else return;
    save(b);
    broadcast(b, { type: "op", action, col, id: docId, doc: st[col][docId] || null }); // everyone, sender included
  });

  ws.on("close", () => {
    b.clients.delete(ws);
    sendPeers(b);
    if (!b.clients.size) b.unloadTimer = setTimeout(async () => { if (!b.clients.size) { await flush(b); if (!b.clients.size && !b.dirty) boards.delete(id); } }, 60000);
  });
}

// Check storage works (and load the main canvas) before accepting anyone.
(async () => {
  try { await getBoard(MAIN_ID); }
  catch (e) { console.error(e.message); console.error("Not starting, so saved canvases can't be overwritten. Check the Supabase settings."); process.exit(1); }
  server.listen(PORT, () => {
    console.log(`Schema Board running (saving to ${supabase ? "Supabase" : DATA_FILE + " and " + BOARDS_DIR}; accounts ${AUTH ? "on" : "off"}).\n  On this computer:  http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`  Same Wi-Fi/LAN:    http://${a.address}:${PORT}`);
  });
})();
