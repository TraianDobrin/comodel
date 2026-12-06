// Comodel server: serves the pages and syncs each canvas live over WebSockets.
// Run:  node server.js        (then open http://localhost:3000)
//
// Canvases ("boards"): every canvas has an id and its own link, /b/<id>. The first canvas (BOARD_ID, default
// "main") is an ordinary canvas; it's only the default room for local runs without accounts. The list is at /boards (and /). Each canvas is its own live room.
//
// Where canvases are saved:
//   - SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY set  -> one row per canvas in the Supabase table "boards" (Render)
//   - otherwise                                       -> local files: the main canvas in DATA_FILE (default
//                                                        schema.json), others in BOARDS_DIR (default boards/)
// Locally, the first run (no saved files yet) starts with one example canvas from seed-schema.json.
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
// The site's own address (e.g. comodel.app). Pages opened on the old Render address are sent there, same path.
// A canvas shared with anyone who has the link, shown as "See an example" on the landing page (optional).
const DEMO_CANVAS = /^[A-Za-z0-9_-]{1,40}$/.test(process.env.DEMO_CANVAS || "") ? process.env.DEMO_CANVAS : "";
// Google sign-in (the same Web Client ID that's in Supabase -> Providers -> Google; public, not a secret). With it, the
// sign-in page shows Google's own button, so Google's screen names comodel.app instead of the Supabase address.
const GOOGLE_CLIENT_ID = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(process.env.GOOGLE_CLIENT_ID || "") ? process.env.GOOGLE_CLIENT_ID : "";
const CANONICAL_HOST = /^[a-z0-9.-]+$/i.test(process.env.CANONICAL_HOST || "") ? process.env.CANONICAL_HOST.toLowerCase() : "";
const GOATCOUNTER_CODE = /^[a-z0-9-]{2,50}$/.test(process.env.GOATCOUNTER_CODE || "") ? process.env.GOATCOUNTER_CODE : "";
const COLS = ["entities", "attrs", "links", "enums"]; // enums: enum types ({ name, values }) used as column types
// Drafts ("Try it, no account"): a canvas made without an account, opened only by the browser that holds its secret
// key (only a hash of it is stored, in data.draft.key). It's deleted DRAFT_DAYS after its last change, unless
// someone signs in and claims it (it then becomes their normal canvas). Limits keep a draft from growing huge.
const DRAFT_DAYS = 30;
const DRAFT_LIMITS = { entities: 300, attrs: 5000, links: 2000, enums: 100 };
const draftKeyOk = (st, key) => !!(st && st.draft && typeof key === "string" && key.length >= 20 && key.length <= 100 && crypto.createHash("sha256").update(key).digest("hex") === st.draft.key);
// what the page sees of a draft: never the key's hash, only when it gets deleted
const draftInfo = (st) => st.draft ? { expires: new Date(Date.parse(st.draft.touched || st.draft.created_at || Date.now()) + DRAFT_DAYS * 86400000).toISOString(), days: DRAFT_DAYS } : null;
const publicState = (st) => { if (!st.draft) return st; const { draft, ...rest } = st; return { ...rest, draft: draftInfo(st) }; };
const ROLES = ["view", "edit", "admin"];
const RANK = { view: 1, edit: 2, admin: 3 };
const atLeast = (role, need) => (RANK[role] || 0) >= RANK[need];
const higher = (a, b) => ((RANK[a] || 0) >= (RANK[b] || 0) ? a : b) || null;
// "Anyone with the link": kept on the canvas itself (data.link = "view" | "edit"; missing = only people added).
// It never gives admin. People who aren't signed in (guests) can open a canvas only through it.
const LINK_ROLES = ["none", "view", "edit"];
const linkRoleOf = (data) => (data && (data.link === "view" || data.link === "edit") ? data.link : null);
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
  async link(id) { const rows = await supabase("GET", `boards?id=eq.${encodeURIComponent(id)}&select=link:data->>link`); return rows.length ? rows[0].link : null; },
  async save(id, data) { await supabase("POST", "boards?on_conflict=id", { id, data, updated_at: new Date().toISOString() }, "resolution=merge-duplicates,return=minimal"); },
  async remove(id) { await supabase("DELETE", `boards?id=eq.${encodeURIComponent(id)}`, undefined, "return=minimal"); },
  async list(ids) {
    if (ids && !ids.length) return [];
    const filter = ids ? `id=in.${encodeURIComponent(inList(ids))}&` : "";
    const rows = await supabase("GET", `boards?${filter}select=id,updated_at,name:data->>name,owner:data->>owner&order=updated_at.desc`);
    return rows.map((b) => ({ id: b.id, name: nameOf(b.id, { name: b.name }), updated_at: b.updated_at, owner: b.owner || null }));
  },
};
const fileOf = (id) => (id === MAIN_ID ? DATA_FILE : path.join(BOARDS_DIR, id + ".json"));
const fileStore = {
  async load(id) { return readJson(fileOf(id)); },
  async link(id) { const d = readJson(fileOf(id)); return d && d.link; },
  async save(id, data) {
    if (id !== MAIN_ID) await fs.promises.mkdir(BOARDS_DIR, { recursive: true });
    await fs.promises.writeFile(fileOf(id), JSON.stringify(data, null, 2));
  },
  async remove(id) { await fs.promises.rm(fileOf(id), { force: true }); },
  async list(only) {
    let ids = [MAIN_ID];
    try { for (const f of fs.readdirSync(BOARDS_DIR)) if (f.endsWith(".json") && f !== "access.json" && validId(f.slice(0, -5))) ids.push(f.slice(0, -5)); } catch {}
    if (only) ids = ids.filter((id) => only.includes(id));
    return ids.filter((id) => fs.existsSync(fileOf(id))).map((id) => { const d = readJson(fileOf(id)); return { id, name: nameOf(id, d), updated_at: fs.statSync(fileOf(id)).mtime.toISOString(), owner: (d && d.owner) || null }; })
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
  // people who share at least one canvas with uid (see supabase-collaborators.sql)
  async collaborators(uid, q, limit) { return (await supabase("POST", "rpc/find_collaborators", { p_user: uid, p_query: q, p_limit: limit })) || []; },
  async shareACanvas(a, b) {
    const mine = (await this.memberships(a)).map((m) => m.canvas);
    if (!mine.length) return false;
    return (await supabase("GET", `canvas_members?user_id=eq.${b}&canvas_id=in.${encodeURIComponent(inList(mine))}&select=canvas_id&limit=1`)).length > 0;
  },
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
    async collaborators() { return []; },
    async shareACanvas(a, b) { return Object.values(read().members).some((m) => m[a] && m[b]); },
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
// What "anyone with the link" gets on a canvas (null = nothing). Uses the copy in memory when the canvas is open.
async function linkRole(canvas) {
  const b = boards.get(canvas);
  return b ? linkRoleOf(b.state) : linkRoleOf({ link: await store.link(canvas) });
}
// The role someone has on a canvas (null = no access): their own role or the link's, whichever is higher.
// With accounts off, everyone is admin.
async function roleFor(user, canvas) {
  if (!AUTH) return "admin";
  if (user && user.guest) return linkRole(canvas);
  if (!user || !user.id) return null;
  let [role, viaLink] = await Promise.all([access.roleOf(canvas, user.id), linkRole(canvas)]);
  if (!role) {
    // a canvas made by an older version: its recorded owner becomes its admin the first time it's opened
    const members = await access.members(canvas);
    if (!members.length) {
      const b = await getBoard(canvas);
      if (b && b.state.owner === user.id) { await access.setMember(canvas, user.id, "admin"); role = "admin"; }
    }
  }
  return higher(role, viaLink);
}

// ---- canvases in memory: loaded when someone opens one, saved shortly after each change ----
const boards = new Map(); // id -> { id, state, clients:Set, timer, saving, dirty, unloadTimer }
const loading = new Map(); // id -> Promise<board|null>
function getBoard(id) {
  if (boards.has(id)) return Promise.resolve(boards.get(id));
  if (loading.has(id)) return loading.get(id);
  const p = (async () => {
    let data = await store.load(id), seeded = false;
    // a brand-new local copy (no saved files yet) starts with the example schema; Supabase never re-creates a deleted canvas
    if (!data && id === MAIN_ID && !supabase && !fs.existsSync(BOARDS_DIR)) { data = readJson(SEED_FILE); seeded = !!data; if (data) console.log("Main canvas had no saved data: started from seed-schema.json."); }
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
// A canvas nobody has open is dropped from memory after a minute (saved first).
function scheduleUnload(b) {
  clearTimeout(b.unloadTimer);
  b.unloadTimer = setTimeout(async () => { if (!b.clients.size) { await flush(b); if (!b.clients.size && !b.dirty && boards.get(b.id) === b) boards.delete(b.id); } }, 60000);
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
  await flushEvents().catch(() => {});
  process.exit(0);
});

// ---- sign-in check (Supabase Auth) ----
// A sign-in token is checked by asking Supabase Auth who it belongs to (Supabase's recommended check).
const tokenCache = new Map(); // token -> { user, until }
// Supabase signs sign-in tokens with a key pair; its public keys (JWKS) let us check a token's signature here,
// without a round trip to Supabase. Tokens we can't check that way (or unknown keys) are checked with Supabase.
let jwks = { keys: [], at: 0 };
async function jwksKeys(force) {
  if (!force && jwks.keys.length && Date.now() - jwks.at < 10 * 60000) return jwks.keys;
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`);
    if (r.ok) {
      const j = await r.json();
      const keys = (j.keys || []).filter((k) => k.kid && (k.kty === "EC" || k.kty === "RSA")).map((k) => ({ kid: k.kid, key: crypto.createPublicKey({ key: k, format: "jwk" }) }));
      jwks = { keys, at: Date.now() };
    }
  } catch (e) { console.error("Couldn't load Supabase signing keys:", e.message); }
  return jwks.keys;
}
const b64json = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
// Returns { id, email } for a valid token, null for an invalid one, undefined when it can't be checked here.
async function verifyLocally(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  let head, body;
  try { head = b64json(parts[0]); body = b64json(parts[1]); } catch { return null; }
  if (head.alg !== "ES256" && head.alg !== "RS256") return undefined; // e.g. older shared-secret tokens
  let k = (await jwksKeys()).find((x) => x.kid === head.kid);
  if (!k) k = (await jwksKeys(true)).find((x) => x.kid === head.kid); // keys may have been rotated
  if (!k) return undefined;
  const signed = Buffer.from(parts[0] + "." + parts[1]), sig = Buffer.from(parts[2], "base64url");
  const ok = head.alg === "ES256"
    ? crypto.verify("sha256", signed, { key: k.key, dsaEncoding: "ieee-p1363" }, sig)
    : crypto.verify("sha256", signed, k.key, sig);
  if (!ok) return null;
  const now = Date.now() / 1000;
  if (!body.sub || !body.exp || body.exp < now) return null;          // expired
  if (body.iss && body.iss !== SUPABASE_URL + "/auth/v1") return null; // from another project
  if (body.role !== "authenticated") return null;                       // not a signed-in person
  return { id: body.sub, email: body.email };
}
// Profiles change rarely: keep each for a minute (an explicit "profile changed" refreshes it).
const profileTtl = new Map(); // user id -> { profile, until }
async function profileFor(uid, token, fresh) {
  const hit = profileTtl.get(uid);
  if (!fresh && hit && hit.until > Date.now()) return hit.profile;
  let profile = null;
  try {
    if (supabase) profile = (await supabase("GET", `profiles?id=eq.${encodeURIComponent(uid)}&select=display_name,color,avatar_url`))[0] || null;
    else {
      const pr = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=display_name,color,avatar_url`, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + token } });
      if (pr.ok) profile = (await pr.json())[0] || null;
    }
  } catch {}
  if (profileTtl.size > 5000) profileTtl.clear();
  profileTtl.set(uid, { profile, until: Date.now() + 60000 });
  return profile;
}
// Email invites: look for new ones at most every few minutes per person (and whenever asked to refresh).
const invitesChecked = new Map(); // user id -> time
async function claimInvitesSometimes(u, fresh) {
  if (!fresh && Date.now() - (invitesChecked.get(u.id) || 0) < 3 * 60000) return;
  invitesChecked.set(u.id, Date.now());
  try { await claimInvites(u); } catch (e) { invitesChecked.delete(u.id); console.error("Couldn't apply invites:", e.message); }
}
async function verifyToken(token, fresh = false) {
  if (!token || typeof token !== "string" || token.length > 8192) return null;
  const hit = tokenCache.get(token);
  if (!fresh && hit && hit.until > Date.now()) return hit.user;
  let u = await verifyLocally(token).catch(() => undefined);
  if (u === null) return null;
  if (u === undefined) { // can't check it here: ask Supabase Auth
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: "Bearer " + token } });
    if (!r.ok) return null;
    u = await r.json();
    if (!u || !u.id) return null;
  }
  const email = String(u.email || "").toLowerCase();
  const [profile] = await Promise.all([profileFor(u.id, token, fresh), claimInvitesSometimes({ id: u.id, email }, fresh)]);
  const user = {
    id: u.id,
    email: String(u.email || "").toLowerCase(), // server-only: used to match invites, never sent to other people
    name: (profile && profile.display_name) || String(u.email || "").split("@")[0] || "Someone",
    color: (profile && /^#[0-9a-fA-F]{6}$/.test(profile.color || "") && profile.color) || "#0d7480",
    // photo: only Google's own image addresses, so a profile can't make everyone's browser load some other site
    avatar: (profile && /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\/[^\s"'<>]{1,1000}$/i.test(profile.avatar_url || "") && profile.avatar_url) || null,
  };
  profileCache.set(user.id, { name: user.name, color: user.color });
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

// ---- site stats: a visit log kept by the server (ad blockers can't stop it), shown on /stats to site admins ----
// Each browser gets a random visitor id in a first-party cookie; no IP address is stored. Obvious bots are skipped.
const EVENTS_FILE = path.join(BOARDS_DIR, "events.jsonl");
const SITE_ADMIN_IDS = String(process.env.SITE_ADMIN_IDS || "").split(",").map((s) => s.trim()).filter(Boolean);
const BOT_UA = /bot|crawl|spider|slurp|curl|wget|python|httpclient|axios|node-fetch|go-http|java\/|monitor|uptime|pingdom|headless|lighthouse|preview|facebookexternalhit|embedly|powershell|okhttp|libwww|scrapy|phantomjs/i;
let eventBuf = [];
function logEvent(e) {
  eventBuf.push({ at: new Date().toISOString(), kind: e.kind, page: e.page || null, visitor: e.visitor || null, user_id: e.user_id || null, canvas_id: e.canvas_id || null, ref: e.ref || null, device: e.device || null,
    browser: e.browser || null, secs: e.secs == null ? null : e.secs, pv: e.pv || null });
  if (eventBuf.length > 500) flushEvents();
}
async function flushEvents() {
  if (!eventBuf.length) return;
  const batch = eventBuf; eventBuf = [];
  try {
    if (supabase) await supabase("POST", "site_events", batch, "return=minimal");
    else { await fs.promises.mkdir(BOARDS_DIR, { recursive: true }); await fs.promises.appendFile(EVENTS_FILE, batch.map((x) => JSON.stringify(x)).join("\n") + "\n"); }
  } catch (e) { console.error("Couldn't save visit log:", e.message); if (eventBuf.length < 5000) eventBuf = batch.concat(eventBuf); }
}
setInterval(flushEvents, 10000).unref();
// The visitor id from the cookie (set one if this browser has none yet).
function visitorOf(req, res) {
  const m = /(?:^|;\s*)sbv=([A-Za-z0-9_-]{8,40})/.exec(req.headers.cookie || "");
  if (m) return m[1];
  if (!res) return null;
  const id = crypto.randomBytes(12).toString("base64url");
  const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  res.setHeader("Set-Cookie", `sbv=${id}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly${secure}`);
  return id;
}
const isBot = (req) => { const ua = String(req.headers["user-agent"] || ""); return !ua || BOT_UA.test(ua) || req.headers.purpose === "prefetch" || /prefetch|prerender/i.test(String(req.headers["sec-purpose"] || "")); };
// Where a visit came from: the other site's name only (reddit.com), or ?utm_source= / ?ref= from a shared link.
function refOf(req) {
  try { const u = new URL(req.url, "http://x"); const tag = u.searchParams.get("utm_source") || u.searchParams.get("ref");
    const r = req.headers.referer ? new URL(req.headers.referer).hostname.replace(/^www\.|^old\.|^m\./, "") : "";
    const self = String(req.headers.host || "").split(":")[0].replace(/^www\./, "");
    if (r && r !== self) return r.slice(0, 80);
    if (tag && /^[\w.-]{1,40}$/.test(tag)) return tag.toLowerCase();
  } catch {}
  return null;
}
const deviceOf = (req) => { const ua = String(req.headers["user-agent"] || ""); return /iPad|Tablet/i.test(ua) ? "tablet" : /Mobi|Android|iPhone/i.test(ua) ? "mobile" : "desktop"; };
// The browser's family, from its user agent (the user agent itself isn't stored). In-app = a link opened inside an app (Instagram, Reddit, Facebook…).
function browserOf(req) {
  const ua = String(req.headers["user-agent"] || "");
  if (!ua) return "none";
  if (/FBAN|FBAV|Instagram|LinkedInApp|Snapchat|Twitter|Reddit|Line\/|MicroMessenger|; wv\)/i.test(ua)) return "in-app";
  if (/SamsungBrowser/.test(ua)) return "Samsung";
  if (/Edg(A|iOS)?\//.test(ua)) return "Edge";
  if (/OPR\/|Opera/.test(ua)) return "Opera";
  if (/Firefox\/|FxiOS/.test(ua)) return "Firefox";
  if (/CriOS|Chrome\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "other";
}
function logPage(req, res, page) { const visitor = visitorOf(req, res); if (!isBot(req)) logEvent({ kind: "page", page, visitor, ref: refOf(req), device: deviceOf(req), browser: browserOf(req) }); }
// Time on a page: /stay.js on each public page reports how long the page has been on screen (when it loads, every
// 30 s while you look at it, and when you leave). Only real browsers run it, so a visit without one is likely a bot.
const pageOf = (p) => p === "/" ? "home" : /^\/b\//.test(p) ? "board" : /^\/boards\/?$/.test(p) ? "canvases" : /^\/try\/?$/.test(p) ? "try" : /^\/login\/?$/.test(p) ? "login"
  : /^\/templates\/?$/.test(p) ? "templates" : /^\/templates\/[a-z0-9-]+\/?$/.test(p) ? "template" : /^\/sql-to-er-diagram\/?$/.test(p) ? "sql-tool" : null;

async function loadEvents(sinceIso) {
  if (supabase) {
    const out = [];
    // Supabase answers at most 1000 rows per request (whatever the limit says), so read on until a request comes back empty
    for (let off = 0; off < 500000;) {
      const rows = await supabase("GET", `site_events?at=gte.${encodeURIComponent(sinceIso)}&select=id,at,kind,page,visitor,user_id,canvas_id,ref,device,browser,secs,pv&order=id.asc&limit=1000&offset=${off}`);
      if (!rows.length) break;
      out.push(...rows); off += rows.length;
    }
    return out;
  }
  try { return fs.readFileSync(EVENTS_FILE, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.at >= sinceIso); } catch { return []; }
}
async function isSiteAdmin(user) {
  if (!AUTH) return true; // local runs without accounts: it's your own computer
  if (!user || !user.id) return false;
  if (SITE_ADMIN_IDS.includes(user.id)) return true;
  if (supabase) return (await supabase("GET", `site_admins?user_id=eq.${user.id}&select=user_id`)).length > 0;
  return false;
}
async function siteAdminIds() {
  const ids = new Set(SITE_ADMIN_IDS);
  if (supabase) for (const r of await supabase("GET", "site_admins?select=user_id")) ids.add(r.user_id);
  return ids;
}
async function accountsList() {
  if (supabase) return (await supabase("GET", "profiles?select=id,display_name,color,created_at")).map((p) => ({ id: p.id, name: p.display_name, color: p.color, created_at: p.created_at }));
  return [...profileCache.entries()].map(([id, p]) => ({ id, name: p.name, color: p.color, created_at: null }));
}
// Everything the Stats page shows, for the last 30 days (days are UTC).
async function buildStats() {
  const DAY = 86400000, now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const since = new Date(Date.parse(today) - 29 * DAY).toISOString();
  await flushEvents();
  const [events, accounts, canvases, admins] = await Promise.all([loadEvents(since), accountsList(), store.list(), siteAdminIds().catch(() => new Set())]);
  if (!AUTH) for (const e of events) if (e.user_id) admins.add(e.user_id); // local runs: every account is you
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.parse(since) + i * DAY).toISOString().slice(0, 10));
  const within = (iso, n) => Date.parse(iso) >= Date.parse(today) - (n - 1) * DAY;
  const names = Object.fromEntries(accounts.map((a) => [a.id, a.name || "Someone"]));
  // A browser is someone's once they open a canvas in it signed in (that visit has both the cookie and the account).
  const owner = {};
  for (const e of events) if (e.kind === "canvas_open" && e.visitor && e.user_id) owner[e.visitor] = e.user_id;
  const isMine = (e) => admins.has(e.user_id) || (e.visitor && admins.has(owner[e.visitor]));
  // Time on the site: each page view's longest report from /stay.js, added up per visitor.
  const stayMax = {}, ranPage = new Set();
  for (const e of events) if (e.kind === "stay" && e.visitor) { ranPage.add(e.visitor); const k = e.visitor + "|" + (e.pv || ""); stayMax[k] = Math.max(stayMax[k] || 0, Number(e.secs) || 0); }
  const secsOf = {};
  for (const [k, s] of Object.entries(stayMax)) { const v = k.split("|")[0]; secsOf[v] = (secsOf[v] || 0) + s; }
  // Likely a bot: loaded pages but never ran the page (no report from /stay.js) and never opened a canvas. Only judged
  // for visits since time reporting started (earlier visits couldn't report).
  const stayStart = events.find((e) => e.kind === "stay");
  const firstPage = {}, opened = new Set();
  for (const e of events) { if (e.kind === "page" && e.visitor && !firstPage[e.visitor]) firstPage[e.visitor] = e.at; if (e.kind === "canvas_open" && e.visitor) opened.add(e.visitor); }
  const likelyBot = (v) => !!(stayStart && firstPage[v] && firstPage[v] >= stayStart.at && !ranPage.has(v) && !opened.has(v));
  const isBotEvent = (e) => e.visitor && likelyBot(e.visitor);
  function count(list) {
    const daily = Object.fromEntries(days.map((d) => [d, { visitors: new Set(), people: new Set(), opens: 0, views: 0 }]));
    const v7 = new Set(), v30 = new Set(), vToday = new Set(), p7 = new Set(), pages = {}, sources = {}, devices = {};
    let views30 = 0;
    for (const e of list) {
      const day = String(e.at).slice(0, 10), d = daily[day]; if (!d) continue;
      if (e.kind === "page") {
        views30++; d.views++; pages[e.page || "other"] = (pages[e.page || "other"] || 0) + 1;
        if (e.visitor) { d.visitors.add(e.visitor); v30.add(e.visitor); if (within(e.at, 7)) v7.add(e.visitor); if (day === today) vToday.add(e.visitor); }
      } else if (e.kind === "canvas_open") { d.opens++; if (e.user_id) { d.people.add(e.user_id); if (within(e.at, 7)) p7.add(e.user_id); } }
    }
    // where each visitor first came from, and their device (counted once per visitor)
    const firstOf = {};
    for (const e of list) if (e.kind === "page" && e.visitor && !firstOf[e.visitor]) firstOf[e.visitor] = e;
    for (const e of Object.values(firstOf)) { const k = e.ref || (e.device ? "direct" : "unknown"); sources[k] = (sources[k] || 0) + 1; if (e.device) devices[e.device] = (devices[e.device] || 0) + 1; }
    const times = [...v30].map((v) => secsOf[v]).filter((s) => s != null).sort((a, b) => a - b);
    const browsers = {};
    const seenB = new Set(); // each visitor once, from their first visit that has a browser (older visits have none)
    for (const e of list) if (e.kind === "page" && e.visitor && e.browser && !seenB.has(e.visitor)) { seenB.add(e.visitor); browsers[e.browser] = (browsers[e.browser] || 0) + 1; }
    return {
      tiles: { visitorsToday: vToday.size, visitors7: v7.size, visitors30: v30.size, pageViews30: views30, activePeople7: p7.size,
        medianSecs: times.length ? times[Math.floor((times.length - 1) / 2)] : null, timed: times.length },
      browsers,
      pages, sources, devices,
      daily: days.map((d) => ({ date: d, visitors: daily[d].visitors.size, people: daily[d].people.size, opens: daily[d].opens, views: daily[d].views })),
    };
  }
  const all = count(events), others = count(events.filter((e) => !isMine(e)));
  const allNoBots = count(events.filter((e) => !isBotEvent(e))), othersNoBots = count(events.filter((e) => !isMine(e) && !isBotEvent(e)));
  // every visitor (browser) of the last 30 days
  const vis = {};
  for (const e of events) {
    if (!e.visitor) continue;
    const v = (vis[e.visitor] = vis[e.visitor] || { views: 0, opens: 0, pages: {}, days: new Set(), first: e.at, last: e.at, ref: null, device: null, browser: null });
    v.last = e.at; v.days.add(String(e.at).slice(0, 10));
    if (e.kind === "page") { v.views++; v.pages[e.page || "other"] = (v.pages[e.page || "other"] || 0) + 1; if (!v.ref && e.ref) v.ref = e.ref; if (!v.device && e.device) v.device = e.device; if (!v.browser && e.browser) v.browser = e.browser; }
    else if (e.kind === "canvas_open") v.opens++;
  }
  const visitors = Object.entries(vis).map(([id, v]) => {
    const uid = owner[id], mine = admins.has(uid);
    return { id: id.slice(0, 6), mine, who: uid ? (names[uid] || "Someone") : null, views: v.views, opens: v.opens, pages: v.pages, days: v.days.size, first: v.first, last: v.last, ref: v.ref, device: v.device, browser: v.browser, secs: secsOf[id] == null ? null : secsOf[id], bot: likelyBot(id) };
  }).sort((x, y) => String(y.last).localeCompare(String(x.last))).slice(0, 300);
  const perUser = {}, perCanvas = {};
  for (const e of events) if (e.kind === "canvas_open") {
    if (e.user_id) { const pu = (perUser[e.user_id] = perUser[e.user_id] || { opens: 0, last: null, canvases: new Set() }); pu.opens++; pu.last = e.at; if (e.canvas_id) pu.canvases.add(e.canvas_id); }
    if (e.canvas_id) { const pc = (perCanvas[e.canvas_id] = perCanvas[e.canvas_id] || { opens: 0, people: new Set(), last: null }); pc.opens++; pc.last = e.at; if (e.user_id) pc.people.add(e.user_id); }
  }
  const site = { accounts: accounts.length, newAccounts7: accounts.filter((a) => a.created_at && within(a.created_at, 7)).length, canvases: canvases.length };
  for (const c of [all, others, allNoBots, othersNoBots]) Object.assign(c.tiles, site);
  return {
    generated_at: new Date(now).toISOString(), today,
    all, others, allNoBots, othersNoBots, botsKnown: !!stayStart, mineKnown: visitors.some((v) => v.mine), visitors,
    // kept for older pages: the same as all
    tiles: all.tiles, pages: all.pages, daily: all.daily,
    people: accounts.map((a) => ({ name: a.name || "Someone", color: a.color, joined: a.created_at, admin: admins.has(a.id), opens30: (perUser[a.id] || {}).opens || 0, lastSeen: (perUser[a.id] || {}).last || null, canvases30: perUser[a.id] ? perUser[a.id].canvases.size : 0 }))
      .sort((x, y) => (y.lastSeen || "").localeCompare(x.lastSeen || "") || y.opens30 - x.opens30),
    canvases: canvases.map((c) => ({ name: c.name, opens30: (perCanvas[c.id] || {}).opens || 0, people30: perCanvas[c.id] ? perCanvas[c.id].people.size : 0, lastOpened: (perCanvas[c.id] || {}).last || null }))
      .sort((x, y) => y.opens30 - x.opens30 || (y.lastOpened || "").localeCompare(x.lastOpened || "")),
  };
}

// ---- live updates to people already on a canvas when their access changes ----
// uid: one person; no uid: everyone on the canvas (after the link setting changes).
async function refreshAccess(canvas, uid) {
  const b = boards.get(canvas); if (!b) return;
  const roles = new Map(); let changed = false;
  for (const c of [...b.clients]) if (c.user && (c.user.id || c.user.guest) && (!uid || c.user.id === uid)) {
    const key = c.user.id || "guest"; // every guest has the same access (the link's)
    if (!roles.has(key)) roles.set(key, await roleFor(c.user, canvas));
    const role = roles.get(key);
    if (!role) { send(c, { type: "no_access", reason: "removed", guest: !!c.user.guest }); c.close(); changed = true; }
    else if (role !== c.role) { c.role = role; send(c, { type: "role", role }); changed = true; }
  }
  if (changed) sendPeers(b);
}

// ---- deleting an account ----
// Canvases only this person is on are deleted. On shared ones they're removed; if they were the only admin, the
// member who has been there longest (editors first) becomes admin. Their comments stay, signed "Deleted user".
// Last, the sign-in account itself is deleted in Supabase Auth, which also removes their profile, AI tokens and
// requests (on delete cascade) and blanks their name on versions and visit counts (on delete set null).
async function accountPlan(uid) {
  const mine = await access.memberships(uid);
  if (supabase) { // canvases from older versions that recorded only an owner
    const owned = await supabase("GET", `boards?data->>owner=eq.${uid}&select=id`);
    for (const b of owned) if (!mine.some((m) => m.canvas === b.id) && !(await access.members(b.id)).length) mine.push({ canvas: b.id, role: "admin" });
  }
  const names = Object.fromEntries((await store.list(mine.map((m) => m.canvas))).map((b) => [b.id, b.name]));
  const deletes = [], leaves = [];
  for (const m of mine) {
    if (!names[m.canvas]) continue;
    const others = (await access.members(m.canvas)).filter((x) => x.id !== uid);
    if (!others.length) { deletes.push({ id: m.canvas, name: names[m.canvas] }); continue; }
    let heir = null;
    if (m.role === "admin" && !others.some((x) => x.role === "admin")) heir = others.find((x) => x.role === "edit") || others[0];
    leaves.push({ id: m.canvas, name: names[m.canvas], heir: heir ? heir.id : null });
  }
  if (leaves.some((l) => l.heir)) {
    const who = await access.profiles(leaves.filter((l) => l.heir).map((l) => l.heir));
    for (const l of leaves) if (l.heir) l.heirName = (who[l.heir] || {}).name || "another member";
  }
  return { deletes, leaves };
}
const DELETED_USER = { id: "deleted", name: "Deleted user", color: "#6b7785", avatar: null };
function forgetComments(b, uid) {
  const cm = b.state.comments || {}; const changed = [];
  const fix = (who) => (who && who.id === uid ? { ...DELETED_USER } : who);
  for (const [id, t] of Object.entries(cm)) {
    const before = JSON.stringify(t);
    t.author = fix(t.author); t.resolvedBy = fix(t.resolvedBy);
    t.mentions = (t.mentions || []).filter((x) => x !== uid);
    for (const r of t.replies || []) { r.author = fix(r.author); r.mentions = (r.mentions || []).filter((x) => x !== uid); }
    if (JSON.stringify(t) !== before) changed.push(id);
  }
  return changed;
}
async function deleteAccount(user) {
  const uid = user.id;
  const plan = await accountPlan(uid);
  for (const c of plan.deletes) {
    const b = boards.get(c.id);
    if (b) { b.deleted = true; clearTimeout(b.timer); clearTimeout(b.unloadTimer); }
    await store.remove(c.id);
    if (!supaAccess) await fileAccess.removeCanvas(c.id);
    if (b) { b.clients.forEach((x) => { send(x, { type: "deleted" }); x.close(); }); boards.delete(c.id); }
  }
  for (const c of plan.leaves) {
    if (c.heir) await access.setMember(c.id, c.heir, "admin", null);
    await access.removeMember(c.id, uid);
    await access.removeRequest(c.id, uid);
    const b = await getBoard(c.id);
    if (b) {
      const changed = forgetComments(b, uid);
      const wasOwner = b.state.owner === uid;
      if (wasOwner) b.state.owner = c.heir || null;
      if (changed.length || wasOwner) save(b);
      for (const id of changed) broadcast(b, { type: "op", action: "set", col: "comments", id, doc: b.state.comments[id], by: null });
      if (!b.clients.size) scheduleUnload(b);
      if (c.heir) await refreshAccess(c.id, c.heir);
    }
  }
  // their AI tokens stop at once on this server, and so do their open connections
  for (const t of await tokens.list(uid)) await tokens.revoke(uid, t.id);
  forgetTokens();
  for (const [tok, hit] of tokenCache) if (hit.user && hit.user.id === uid) tokenCache.delete(tok);
  profileTtl.delete(uid);
  for (const b of boards.values()) for (const c of b.clients) if (c.user && c.user.id === uid) { send(c, { type: "no_access", reason: "removed" }); c.close(); }
  // the sign-in account itself (Supabase Auth admin API, with the secret key)
  const r = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(uid)}`, { method: "DELETE",
    headers: { apikey: SUPABASE_KEY, ...(SUPABASE_KEY.startsWith("eyJ") ? { Authorization: "Bearer " + SUPABASE_KEY } : {}) } });
  if (!r.ok && r.status !== 404) throw new Error("Supabase Auth delete failed (" + r.status + "): " + (await r.text()).slice(0, 300));
  console.log("Account deleted: " + plan.deletes.length + " canvas(es) deleted, left " + plan.leaves.length + ".");
  return { deleted: true, canvasesDeleted: plan.deletes.length, canvasesLeft: plan.leaves.length };
}

// ---- canvases for a person (Canvases page and MCP) ----
async function canvasesOf(user) {
  if (!AUTH) return (await store.list()).map((b) => ({ id: b.id, name: b.name, updated_at: b.updated_at, role: "admin" }));
  if (supaAccess) {
    // Two requests at once: your memberships with each canvas's name, and canvases you created (older versions
    // recorded an owner but no member list).
    const [mine, owned] = await Promise.all([
      supabase("GET", `canvas_members?user_id=eq.${user.id}&select=role,board:boards(id,updated_at,name:data->>name)`),
      supabase("GET", `boards?data->>owner=eq.${user.id}&select=id,updated_at,name:data->>name`),
    ]);
    const rows = new Map(mine.filter((m) => m.board).map((m) => [m.board.id, { ...m.board, role: m.role }]));
    const orphans = owned.filter((b) => !rows.has(b.id));
    if (orphans.length) {
      const withMembers = new Set((await supabase("GET", `canvas_members?canvas_id=in.${encodeURIComponent(inList(orphans.map((b) => b.id)))}&select=canvas_id`)).map((r) => r.canvas_id));
      for (const b of orphans) if (!withMembers.has(b.id)) { await access.setMember(b.id, user.id, "admin"); rows.set(b.id, { ...b, role: "admin" }); }
    }
    const list = [...rows.values()].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    return list.map((b) => ({ id: b.id, name: nameOf(b.id, { name: b.name }), updated_at: b.updated_at, role: b.role }));
  }
  const mine = await access.memberships(user.id);
  const roles = Object.fromEntries(mine.map((m) => [m.canvas, m.role]));
  // canvases from older versions that this person created but nobody is a member of yet
  for (const b of await store.list()) if (!roles[b.id] && b.owner === user.id && !(await access.members(b.id)).length) { await access.setMember(b.id, user.id, "admin"); roles[b.id] = "admin"; }
  const list = await store.list(Object.keys(roles));
  return list.map((b) => ({ id: b.id, name: b.name, updated_at: b.updated_at, role: roles[b.id] }));
}
async function createCanvas(user, rawName, seed) { // seed: a template's tables (TPL.canvasState)
  const name = String(rawName || "").trim().slice(0, 80) || (seed && seed.name) || "Untitled canvas";
  const id = crypto.randomBytes(6).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase() || crypto.randomUUID().slice(0, 8);
  await store.save(id, { entities: {}, attrs: {}, links: {}, ...(seed || {}), name, owner: user.id, created_at: new Date().toISOString() });
  if (AUTH) await access.setMember(id, user.id, "admin", user.id);
  return { id, name };
}
// Apply board changes made outside a browser (MCP): saved, and sent live to everyone on the canvas.
function applyOps(b, ops, user) {
  const st = b.state;
  for (const { action, col, id, data } of ops) {
    if (!COLS.includes(col) || !validId(id)) continue;
    if (action === "set") st[col][id] = data;
    else if (action === "patch") { if (!st[col][id]) continue; st[col][id] = Object.assign({}, st[col][id], data); }
    else if (action === "delete") delete st[col][id];
    else continue;
    broadcast(b, { type: "op", action, col, id, doc: st[col][id] || null, by: user.id });
  }
  save(b);
  if (!b.clients.size) scheduleUnload(b);
}

// ---- versions: named snapshots of a canvas (tables, columns, links, positions) ----
// Supabase table canvas_versions (supabase-versions.sql); locally BOARDS_DIR/versions.json.
const MAX_VERSIONS = 50;
const snapshotOf = (st) => JSON.parse(JSON.stringify({ entities: st.entities || {}, attrs: st.attrs || {}, links: st.links || {}, enums: st.enums || {} }));
const versionRow = (r) => ({ id: r.id, name: r.name, created_by: r.created_by || null, created_at: r.created_at });
const versions = supabase ? {
  async list(canvas) { return (await supabase("GET", `canvas_versions?canvas_id=eq.${encodeURIComponent(canvas)}&select=id,name,created_by,created_at&order=created_at.desc`)).map(versionRow); },
  async get(canvas, id) { const r = await supabase("GET", `canvas_versions?canvas_id=eq.${encodeURIComponent(canvas)}&id=eq.${id}&select=id,name,data,created_by,created_at`); return r[0] || null; },
  async create(canvas, name, data, uid) { const r = await supabase("POST", "canvas_versions", { canvas_id: canvas, name, data, created_by: uid || null }, "return=representation"); return versionRow(r[0]); },
  async remove(canvas, id) { await supabase("DELETE", `canvas_versions?canvas_id=eq.${encodeURIComponent(canvas)}&id=eq.${id}`, undefined, "return=minimal"); },
} : (() => {
  const FILE = path.join(BOARDS_DIR, "versions.json");
  const read = () => readJson(FILE) || [];
  const write = async (all) => { await fs.promises.mkdir(BOARDS_DIR, { recursive: true }); await fs.promises.writeFile(FILE, JSON.stringify(all)); };
  return {
    async list(canvas) { return read().filter((v) => v.canvas_id === canvas).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(versionRow); },
    async get(canvas, id) { return read().find((v) => v.canvas_id === canvas && v.id === id) || null; },
    async create(canvas, name, data, uid) { const row = { id: crypto.randomUUID(), canvas_id: canvas, name, data, created_by: uid || null, created_at: new Date().toISOString() }; await write([...read(), row]); return versionRow(row); },
    async remove(canvas, id) { await write(read().filter((v) => !(v.canvas_id === canvas && v.id === id))); },
  };
})();

// ---- personal access tokens (AI assistants) ----
// Only a SHA-256 hash of each token is stored (supabase-tokens.sql; locally BOARDS_DIR/tokens.json).
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const tokenRow = (r) => ({ id: r.id, name: r.name, prefix: r.prefix, created_at: r.created_at, last_used_at: r.last_used_at || null });
const tokens = supabase ? {
  async list(uid) { return (await supabase("GET", `api_tokens?user_id=eq.${uid}&select=id,name,prefix,created_at,last_used_at&order=created_at.desc`)).map(tokenRow); },
  async create(uid, name, hash, prefix) { const rows = await supabase("POST", "api_tokens", { user_id: uid, name, token_hash: hash, prefix }, "return=representation"); return tokenRow(rows[0]); },
  async revoke(uid, id) { await supabase("DELETE", `api_tokens?id=eq.${id}&user_id=eq.${uid}`, undefined, "return=minimal"); },
  async find(hash) { const r = await supabase("GET", `api_tokens?token_hash=eq.${hash}&select=id,user_id`); return r[0] || null; },
  async touch(id) { await supabase("PATCH", `api_tokens?id=eq.${id}`, { last_used_at: new Date().toISOString() }, "return=minimal"); },
} : (() => {
  const FILE = path.join(BOARDS_DIR, "tokens.json");
  const read = () => readJson(FILE) || [];
  const write = async (all) => { await fs.promises.mkdir(BOARDS_DIR, { recursive: true }); await fs.promises.writeFile(FILE, JSON.stringify(all, null, 2)); };
  return {
    async list(uid) { return read().filter((t) => t.user_id === uid).map(tokenRow); },
    async create(uid, name, hash, prefix) { const row = { id: crypto.randomUUID(), user_id: uid, name, token_hash: hash, prefix, created_at: new Date().toISOString() }; await write([...read(), row]); return tokenRow(row); },
    async revoke(uid, id) { await write(read().filter((t) => !(t.id === id && t.user_id === uid))); },
    async find(hash) { return read().find((t) => t.token_hash === hash) || null; },
    async touch(id) { const all = read(); const t = all.find((x) => x.id === id); if (t) { t.last_used_at = new Date().toISOString(); await write(all); } },
  };
})();
const tokenUsers = new Map(); // token hash -> { user, until }  (a minute, so a revoked token stops within a minute)
const forgetTokens = () => tokenUsers.clear(); // revoking clears it at once on this server
async function userFromApiToken(raw) {
  if (!/^cm_[A-Za-z0-9_-]{30,60}$/.test(raw || "")) return null;
  const h = hashToken(raw), hit = tokenUsers.get(h);
  if (hit && hit.until > Date.now()) return hit.user;
  let row = null; try { row = await tokens.find(h); } catch (e) { console.error("Token check failed:", e.message); return null; }
  if (!row) return null;
  const profile = await profileFor(row.user_id);
  const user = {
    id: row.user_id, tokenId: row.id,
    name: (profile && profile.display_name) || "Someone",
    color: (profile && /^#[0-9a-fA-F]{6}$/.test(profile.color || "") && profile.color) || "#0d7480",
  };
  if (tokenUsers.size > 1000) tokenUsers.clear();
  tokenUsers.set(h, { user, until: Date.now() + 60000 });
  tokens.touch(row.id).catch(() => {});
  return user;
}
const rates = new Map(); // token id -> { n, since }: at most 120 requests a minute per token
function rateOk(id) {
  const now = Date.now(), r = rates.get(id);
  if (!r || now - r.since > 60000) { rates.set(id, { n: 1, since: now }); if (rates.size > 5000) rates.clear(); return true; }
  return ++r.n <= 120;
}
const draftRates = new Map(); // address -> { n, since }
function draftRateOk(ip) {
  const now = Date.now(), r = draftRates.get(ip);
  if (!r || now - r.since > 3600000) { if (draftRates.size > 10000) draftRates.clear(); draftRates.set(ip, { n: 1, since: now }); return true; }
  return ++r.n <= 10;
}
// Delete drafts nobody changed for DRAFT_DAYS (except one open right now). Runs at start and every 6 hours.
async function purgeDrafts() {
  const cutoff = new Date(Date.now() - DRAFT_DAYS * 86400000).toISOString();
  let ids = [];
  if (supabase) ids = (await supabase("GET", `boards?data->>draft=not.is.null&updated_at=lt.${encodeURIComponent(cutoff)}&select=id&limit=500`)).map((r) => r.id);
  else for (const b of await store.list()) { const d = await store.load(b.id); if (d && d.draft && b.updated_at < cutoff) ids.push(b.id); }
  let n = 0;
  for (const id of ids) {
    const open = boards.get(id); if (open && open.clients.size) continue;
    if (open) { open.deleted = true; clearTimeout(open.timer); clearTimeout(open.unloadTimer); boards.delete(id); }
    await store.remove(id); n++;
  }
  if (n) console.log("Deleted " + n + " old draft" + (n === 1 ? "" : "s") + ".");
}
const readRaw = (req, limit) => new Promise((ok, no) => { let body = "", size = 0; req.on("data", (c) => { size += c.length; if (size > limit) { no(new Error("too big")); req.destroy(); } else body += c; }); req.on("end", () => ok(body)); req.on("error", no); });
const mcp = require("./mcp.js").createMcp({
  canvasesOf, roleFor, getBoard, applyOps, createCanvas,
  siteUrl: CANONICAL_HOST ? "https://" + CANONICAL_HOST : "http://localhost:" + PORT,
});

const TPL = require("./template-pages.js"); // public schema templates (/templates)

// ---- HTTP ----
const sendJson = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
const readBody = (req, max = 20000) => new Promise((ok) => { let body = ""; req.on("data", (c) => { body += c; if (body.length > max) req.destroy(); }); req.on("end", () => { try { ok(JSON.parse(body || "{}")); } catch { ok({}); } }); });
const serveFile = (res, rel) => {
  const full = path.join(__dirname, "public", path.normalize(rel));
  if (!full.startsWith(path.join(__dirname, "public"))) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const type = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml" }[path.extname(full)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, ...(/\.(svg|png)$/.test(full) ? { "Cache-Control": "public, max-age=86400" } : {}) });
    res.end(buf);
  });
};
const fail = (res, e, msg) => { console.error(e.message); sendJson(res, 502, { error: msg }); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (p === "/healthz") { res.writeHead(200); return res.end("ok"); }
  // Time on a page, from /stay.js (sent with sendBeacon, so it arrives as text). Not counted: bots, unknown pages, no cookie.
  if (p === "/api/stay" && req.method === "POST") {
    const body = await readBody(req, 500);
    const visitor = visitorOf(req, null), page = pageOf(String(body.path || "")), secs = Math.round(Number(body.secs));
    if (visitor && page && !isBot(req) && /^[A-Za-z0-9]{6,20}$/.test(String(body.pv || "")) && secs >= 0 && secs <= 6 * 3600)
      logEvent({ kind: "stay", page, visitor, pv: String(body.pv), secs });
    res.writeHead(204); return res.end();
  }
  // Old address -> new one (pages only: API calls and live connections from pages still open there keep working).
  const host = String(req.headers.host || "").toLowerCase().split(":")[0];
  if (CANONICAL_HOST && host.endsWith(".onrender.com") && (req.method === "GET" || req.method === "HEAD") && !p.startsWith("/api/")) {
    res.writeHead(301, { Location: "https://" + CANONICAL_HOST + req.url, "Cache-Control": "no-store" });
    return res.end();
  }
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
    return res.end("window.SB_CONFIG = " + JSON.stringify({ ...(AUTH ? { url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY } : { url: null, key: null }), demo: DEMO_CANVAS || null, google: (AUTH && GOOGLE_CLIENT_ID) || null }) + ";");
  }

  // List: only the canvases you're a member of, with your role.
  if (p === "/api/boards" && req.method === "GET") {
    const user = await requireUser(req, res); if (!user) return;
    try { return sendJson(res, 200, await canvasesOf(user)); } catch (e) { return fail(res, e, "Couldn't load the list of canvases."); }
  }

  // Create: you become its admin.
  if (p === "/api/boards" && req.method === "POST") {
    const body = await readBody(req);
    const user = await requireUser(req, res); if (!user) return;
    const seed = body.template ? TPL.canvasState(String(body.template)) : null; // "Start from a template" on the Home page
    if (body.template && !seed) return sendJson(res, 404, { error: "There's no such template." });
    try { return sendJson(res, 201, await createCanvas(user, body.name, seed)); } catch (e) { return fail(res, e, "Couldn't create the canvas."); }
  }
  // The templates, for the Home page's "Start from a template" row (public: the same as /templates).
  if (p === "/api/templates" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=600" });
    return res.end(JSON.stringify(TPL.TEMPLATES.map((t) => ({ slug: t.slug, name: t.short, tables: (t.code.match(/^\S+ \{$/gm) || []).length, about: t.description.split(":")[1] ? t.description.split(":")[1].split(".")[0].trim() : "" }))));
  }

  // Drafts: make one without an account (POST /api/try -> { id, key }); claim one once signed in (POST /api/try/<id>/claim).
  if (p === "/api/try" && req.method === "POST") {
    const body = await readBody(req, 300000); // a pasted schema can be big
    let seed = body.template ? TPL.canvasState(String(body.template)) : null; // opened from /templates/<slug>
    if (body.template && !seed) return sendJson(res, 404, { error: "There's no such template." });
    if (!body.template && typeof body.schema === "string") { // opened from /sql-to-er-diagram
      try {
        const r = TPL.canvasFromText(body.schema);
        if (r.tables > 500) return sendJson(res, 413, { error: "That's more than 500 tables. Open a smaller part of the schema." });
        seed = r.state;
      } catch (e) { return sendJson(res, 400, { error: /No tables/.test(e.message) ? e.message : "Couldn't read that SQL. Paste CREATE TABLE statements." }); }
    }
    if (!AUTH) return sendJson(res, 400, { error: "Accounts are off: make canvases on the Canvases page." });
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
    if (!draftRateOk(ip)) return sendJson(res, 429, { error: "Too many new drafts from here. Try again in an hour, or create an account." });
    try {
      const id = crypto.randomBytes(6).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase() || crypto.randomUUID().slice(0, 8);
      const key = crypto.randomBytes(24).toString("base64url");
      const now = new Date().toISOString();
      await store.save(id, { name: "Untitled canvas", entities: {}, attrs: {}, links: {}, ...(seed || {}), draft: { key: hashToken(key), created_at: now, touched: now }, created_at: now });
      return sendJson(res, 201, { id, key, days: DRAFT_DAYS });
    } catch (e) { return fail(res, e, "Couldn't make a canvas. Try again in a moment."); }
  }
  const dm = p.match(/^\/api\/try\/([A-Za-z0-9_-]{1,40})\/claim$/);
  if (dm && req.method === "POST") {
    const body = await readBody(req);
    const user = await requireUser(req, res); if (!user) return;
    try {
      const b = await getBoard(dm[1]);
      if (!b) return sendJson(res, 404, { error: "This draft is gone (drafts are deleted " + DRAFT_DAYS + " days after their last change)." });
      if (!b.state.draft) return (await access.roleOf(b.id, user.id)) ? sendJson(res, 200, { id: b.id }) : sendJson(res, 409, { error: "Someone already saved this draft to their account." });
      if (!draftKeyOk(b.state, body.key)) return sendJson(res, 403, { error: "This browser doesn't hold that draft." });
      await access.setMember(b.id, user.id, "admin", user.id);
      delete b.state.draft; b.state.owner = user.id;
      save(b); if (!b.clients.size) scheduleUnload(b);
      b.clients.forEach((c) => { send(c, { type: "claimed" }); c.close(); }); // the page reloads as the owner
      return sendJson(res, 200, { id: b.id });
    } catch (e) { return fail(res, e, "Couldn't save the draft to your account."); }
  }

  // Personal access tokens for AI assistants (MCP). Managed only when signed in normally: a token can't make tokens.
  if (p === "/api/tokens" || /^\/api\/tokens\/[0-9a-f-]{36}$/.test(p)) {
    if (!AUTH) return sendJson(res, 400, { error: "Accounts are off." });
    const user = await requireUser(req, res); if (!user) return;
    try {
      if (p === "/api/tokens" && req.method === "GET") return sendJson(res, 200, { tokens: await tokens.list(user.id) });
      if (p === "/api/tokens" && req.method === "POST") {
        const body = await readBody(req);
        const name = String(body.name || "").trim().slice(0, 60) || "AI assistant";
        if ((await tokens.list(user.id)).length >= 10) return sendJson(res, 400, { error: "You have 10 tokens already. Revoke one you don't use first." });
        const token = "cm_" + crypto.randomBytes(30).toString("base64url");
        const row = await tokens.create(user.id, name, hashToken(token), token.slice(0, 7));
        return sendJson(res, 201, { ...row, token }); // the only time the token itself is shown
      }
      if (req.method === "DELETE") { await tokens.revoke(user.id, p.split("/").pop()); forgetTokens(); return sendJson(res, 200, { ok: true }); }
      return sendJson(res, 405, { error: "Not allowed." });
    } catch (e) { return fail(res, e, "Couldn't change your tokens."); }
  }

  // MCP endpoint for AI assistants (see mcp.js). POST only; answers are plain JSON (no streaming, no sessions).
  if (p === "/mcp") {
    // Tokens are sent in a header, never as cookies, so any website may call this (MCP tools in the browser).
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }); return res.end(); }
    const rpcError = (code, http, message) => { res.writeHead(http, { "Content-Type": "application/json", ...(http === 401 ? { "WWW-Authenticate": 'Bearer realm="comodel", error="invalid_token"' } : {}) }); res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } })); };
    if (!AUTH) return rpcError(-32001, 400, "Accounts are off on this server.");
    const user = await userFromApiToken(bearerOf(req));
    if (!user) return rpcError(-32001, 401, "Missing or invalid token. Create one in Comodel: your profile menu -> AI access.");
    if (!rateOk(user.tokenId)) return rpcError(-32002, 429, "Too many requests. Wait a minute.");
    let body;
    try { body = JSON.parse(await readRaw(req, 1_000_000)); } catch { return rpcError(-32700, 400, "That isn't valid JSON."); }
    const many = Array.isArray(body);
    const answers = (await Promise.all((many ? body : [body]).map((m) => mcp.handle(m, user)))).filter(Boolean);
    if (!answers.length) { res.writeHead(202); return res.end(); } // only notifications
    return sendJson(res, 200, many ? answers : answers[0]);
  }

  // Versions: list / save (GET, POST), one with its data (GET), restore (POST .../restore), delete (DELETE).
  const vm = p.match(/^\/api\/boards\/([A-Za-z0-9_-]{1,40})\/versions(?:\/([0-9a-f-]{36}))?(\/restore)?$/);
  if (vm) {
    const [, id, vid, restore] = vm;
    const user = await requireUser(req, res); if (!user) return;
    let role;
    try { role = await roleFor(user, id); } catch (e) { return fail(res, e, "Couldn't check your access."); }
    if (!role) return sendJson(res, 403, { error: "You don't have access to this canvas." });
    try {
      if (!vid && req.method === "GET") {
        const list = await versions.list(id);
        const names = AUTH ? await access.profiles([...new Set(list.map((v) => v.created_by).filter(Boolean))]) : {};
        return sendJson(res, 200, { versions: list.map((v) => ({ ...v, by: (names[v.created_by] || {}).name || null, mine: !!user.id && v.created_by === user.id })), role });
      }
      if (!vid && req.method === "POST") {
        if (!atLeast(role, "edit")) return sendJson(res, 403, { error: "Only editors and admins can save versions." });
        const body = await readBody(req);
        const name = String(body.name || "").trim().slice(0, 80) || "Version " + new Date().toISOString().slice(0, 16).replace("T", " ");
        const b = await getBoard(id); if (!b) return sendJson(res, 404, { error: "This canvas doesn't exist." });
        if ((await versions.list(id)).length >= MAX_VERSIONS) return sendJson(res, 400, { error: "This canvas has " + MAX_VERSIONS + " versions. Delete some old ones first." });
        const v = await versions.create(id, name, snapshotOf(b.state), user.id);
        broadcast(b, { type: "versions_changed" });
        return sendJson(res, 201, v);
      }
      if (vid && !restore && req.method === "GET") {
        const v = await versions.get(id, vid); if (!v) return sendJson(res, 404, { error: "That version is gone." });
        return sendJson(res, 200, { ...versionRow(v), data: v.data });
      }
      if (vid && !restore && req.method === "DELETE") {
        const v = await versions.get(id, vid); if (!v) return sendJson(res, 404, { error: "That version is gone." });
        if (!atLeast(role, "admin") && !(user.id && v.created_by === user.id)) return sendJson(res, 403, { error: "Only admins, or whoever saved it, can delete a version." });
        await versions.remove(id, vid);
        const b = boards.get(id); if (b) broadcast(b, { type: "versions_changed" });
        return sendJson(res, 200, { ok: true });
      }
      if (vid && restore && req.method === "POST") {
        if (!atLeast(role, "edit")) return sendJson(res, 403, { error: "Only editors and admins can restore versions." });
        const v = await versions.get(id, vid); if (!v) return sendJson(res, 404, { error: "That version is gone." });
        const b = await getBoard(id); if (!b) return sendJson(res, 404, { error: "This canvas doesn't exist." });
        // first keep what's there now, so a restore can always be undone
        const backup = await versions.create(id, ("Before restoring \u201c" + v.name + "\u201d").slice(0, 80), snapshotOf(b.state), user.id);
        const ops = [];
        for (const col of COLS) {
          const now = b.state[col] || {}, then = (v.data && v.data[col]) || {};
          for (const docId of Object.keys(now)) if (!then[docId]) ops.push({ action: "delete", col, id: docId });
          for (const [docId, doc] of Object.entries(then)) if (JSON.stringify(now[docId]) !== JSON.stringify(doc)) ops.push({ action: "set", col, id: docId, data: doc });
        }
        applyOps(b, ops, user.id ? user : { id: null });
        broadcast(b, { type: "versions_changed" });
        return sendJson(res, 200, { ok: true, changes: ops.length, backup });
      }
      return sendJson(res, 405, { error: "Not allowed." });
    } catch (e) { return fail(res, e, "Couldn't work with versions."); }
  }

  const m = p.match(/^\/api\/boards\/([A-Za-z0-9_-]{1,40})(\/access|\/request|\/people|\/members)?$/);
  if (m) {
    const id = m[1], sub = m[2] || "";
    const user = await requireUser(req, res); if (!user) return;
    let role;
    try { role = await roleFor(user, id); } catch (e) { return fail(res, e, "Couldn't check your access."); }

    // Delete: admins only.
    if (!sub && req.method === "DELETE") {
      if (!atLeast(role, "admin")) return sendJson(res, 403, { error: "Only admins of this canvas can delete it." });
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

    // Invite suggestions (admins): people you already work with on other canvases, matched by name or email.
    // Never a search of all accounts, so it can't be used to find out who has an account.
    // Who's on the canvas (names and colors, no emails), for @mentions in comments. Anyone who can open it.
    if (sub === "/members" && req.method === "GET") {
      if (!AUTH) return sendJson(res, 200, { members: [] });
      if (!role) return sendJson(res, 403, { error: "You don't have access to this canvas." });
      try {
        const members = await access.members(id);
        const names = await access.profiles(members.map((x) => x.id));
        return sendJson(res, 200, { members: members.map((x) => ({ id: x.id, name: (names[x.id] || {}).name || "Someone", color: (names[x.id] || {}).color || "#0d7480" })) });
      } catch (e) { return fail(res, e, "Couldn't load the people on this canvas."); }
    }
    if (sub === "/people" && req.method === "GET") {
      if (!AUTH) return sendJson(res, 200, { people: [] });
      if (!atLeast(role, "admin")) return sendJson(res, 403, { error: "Only admins of this canvas can invite people." });
      const q = String(url.searchParams.get("q") || "").trim().slice(0, 100).replace(/[%_\\*(),]/g, "");
      try {
        const [list, members] = await Promise.all([access.collaborators(user.id, q, 12), access.members(id)]);
        const on = new Set(members.map((x) => x.id));
        return sendJson(res, 200, { people: list.filter((p) => !on.has(p.id)).slice(0, 8).map((p) => ({
          id: p.id, email: p.email, name: p.display_name || String(p.email || "").split("@")[0],
          color: /^#[0-9a-fA-F]{6}$/.test(p.color || "") ? p.color : "#0d7480",
          avatar: /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\/[^\s"'<>]{1,1000}$/i.test(p.avatar_url || "") ? p.avatar_url : null,
        })) });
      } catch (e) { return fail(res, e, "Couldn't look up people."); }
    }

    // Sharing: see and change who has access (admins only).
    if (sub === "/access") {
      if (!AUTH) return sendJson(res, 400, { error: "Accounts are off." });
      if (!atLeast(role, "admin")) return sendJson(res, 403, { error: "Only admins of this canvas can manage access." });
      if (req.method === "GET") {
        try {
          const [members, invites, requests, link] = await Promise.all([access.members(id), access.invites(id), access.requests(id), linkRole(id)]);
          const names = await access.profiles([...members.map((x) => x.id), ...requests.map((x) => x.id)]);
          const who = (uid) => names[uid] || { name: "Someone", color: "#0d7480" };
          return sendJson(res, 200, {
            you: user.id, link: link || "none",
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
            case "add": {                // someone from the suggestions: joins right away
              if (!validUuid(body.userId) || !r) return sendJson(res, 400, { error: "Pick a person and a role." });
              if (members.some((x) => x.id === body.userId)) return sendJson(res, 400, { error: "They're already on this canvas." });
              if (!(await access.shareACanvas(user.id, body.userId))) return sendJson(res, 403, { error: "You can only add people you already work with. Invite others by email." });
              await access.setMember(id, body.userId, r, user.id); await access.removeRequest(id, body.userId);
              break;
            }
            case "link": {               // anyone with the link: none / view / edit
              if (!LINK_ROLES.includes(body.role)) return sendJson(res, 400, { error: "Pick what people with the link can do." });
              const b = await getBoard(id);
              if (!b) return sendJson(res, 404, { error: "This canvas doesn't exist." });
              if (body.role === "none") delete b.state.link; else b.state.link = body.role;
              save(b); if (!b.clients.size) scheduleUnload(b);
              await refreshAccess(id);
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

  // Delete your account. GET /api/me/delete shows what will happen; DELETE /api/me (body { confirm: "delete" }) does it.
  if (p === "/api/me/delete" && req.method === "GET") {
    if (!AUTH) return sendJson(res, 400, { error: "Accounts are off." });
    const user = await requireUser(req, res); if (!user) return;
    try { return sendJson(res, 200, await accountPlan(user.id)); } catch (e) { return fail(res, e, "Couldn't look up your canvases."); }
  }
  if (p === "/api/me" && req.method === "DELETE") {
    if (!AUTH || !supabase) return sendJson(res, 400, { error: "Accounts can only be deleted when the server uses Supabase." });
    const body = await readBody(req);
    if (String(body.confirm || "").toLowerCase() !== "delete") return sendJson(res, 400, { error: "Type DELETE to confirm." });
    const user = await requireUser(req, res); if (!user) return;
    try { return sendJson(res, 200, await deleteAccount(user)); } catch (e) { return fail(res, e, "Couldn't delete your account. Nothing that was already removed comes back; try again, or write to support@comodel.app."); }
  }

  // Site stats (site admins only).
  if (p === "/api/me" && req.method === "GET") {
    const user = await requireUser(req, res); if (!user) return;
    let siteAdmin = false; try { siteAdmin = await isSiteAdmin(user); } catch (e) { console.error(e.message); }
    return sendJson(res, 200, { siteAdmin });
  }
  if (p === "/api/stats" && req.method === "GET") {
    const user = await requireUser(req, res); if (!user) return;
    try { if (!(await isSiteAdmin(user))) return sendJson(res, 403, { error: "Only site admins can see stats." }); }
    catch (e) { return fail(res, e, "Couldn't check your access."); }
    try { return sendJson(res, 200, await buildStats()); } catch (e) { return fail(res, e, "Couldn't load the stats."); }
  }

  // Pages (each visit is logged for the Stats page).
  // Home: with accounts on, the site's address is the landing page (signed-in people go on to their canvases);
  // canvases are at /b/<id>, so a canvas shared with anyone who has the link never opens by accident here.
  if (p === "/" && AUTH) { logPage(req, res, "home"); return serveFile(res, "landing.html"); }
  // For search engines: only the landing and sign-in pages are worth listing.
  if (p === "/robots.txt") {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end(["User-agent: *", "Allow: /$", "Allow: /login", "Allow: /templates", "Allow: /sql-to-er-diagram", "Disallow: /b/", "Disallow: /boards", "Disallow: /stats", "Disallow: /api/", "Disallow: /mcp", "",
      "Sitemap: https://" + (CANONICAL_HOST || req.headers.host) + "/sitemap.xml", ""].join("\n"));
  }
  // Schema templates: public pages for search ("database schema for an online store"), rendered here in full.
  const tm = p.match(/^\/templates(?:\/([a-z0-9-]{1,60}))?\/?$/);
  if (tm && (req.method === "GET" || req.method === "HEAD")) {
    const html = tm[1] ? TPL.renderTemplate(tm[1], CANONICAL_HOST || req.headers.host) : TPL.renderIndex(CANONICAL_HOST || req.headers.host);
    if (!html) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("No such template. See /templates"); }
    logPage(req, res, tm[1] ? "template" : "templates");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=600" });
    return res.end(req.method === "HEAD" ? undefined : html);
  }
  // SQL to ER diagram: paste SQL, see the diagram (drawn in the browser), open it as a canvas.
  if ((p === "/sql-to-er-diagram" || p === "/sql-to-er-diagram/") && (req.method === "GET" || req.method === "HEAD")) {
    logPage(req, res, "sql-tool");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=600" });
    return res.end(req.method === "HEAD" ? undefined : TPL.renderSqlTool(CANONICAL_HOST || req.headers.host));
  }
  // The public pages worth listing. No <lastmod>: the file's date changes with every deploy even when the page
  // doesn't, and Google learns to ignore dates that move like that.
  if (p === "/sitemap.xml") {
    res.writeHead(200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" });
    return res.end('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      ["/", "/sql-to-er-diagram", "/templates", ...TPL.TEMPLATES.map((t) => "/templates/" + t.slug)].map((u) => "  <url>\n    <loc>https://" + (CANONICAL_HOST || req.headers.host) + u + "</loc>\n  </url>\n").join("") + "</urlset>\n");
  }
  // Canvases, the Canvases list and Stats are never shown in search results, even when a link to one is public
  // (robots.txt only asks crawlers not to visit; this tells them not to list it either).
  const noIndex = () => res.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (p === "/" || /^\/b\/[A-Za-z0-9_-]{1,40}\/?$/.test(p)) { noIndex(); logPage(req, res, "board"); return serveFile(res, "index.html"); }
  if (p === "/boards" || p === "/boards/") { noIndex(); logPage(req, res, "canvases"); return serveFile(res, "boards.html"); }
  if (p === "/try" || p === "/try/") { noIndex(); logPage(req, res, "try"); return serveFile(res, "try.html"); }
  if (p === "/login" || p === "/login/") { noIndex(); logPage(req, res, "login"); return serveFile(res, "login.html"); }
  if (p === "/stats" || p === "/stats/") { noIndex(); visitorOf(req, res); return serveFile(res, "stats.html"); }
  return serveFile(res, p.slice(1));
});

// ---- WebSockets: one room per canvas (ws://host/ws?board=<id>; no id = BOARD_ID, for local runs) ----
const wss = new WebSocketServer({ server });
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (b, msg, except) => b.clients.forEach((c) => c !== except && send(c, msg));
// Who's here: one entry per signed-in person (a person with two tabs counts once), and one per guest tab.
const peerKey = (u) => u && (u.id || (u.guest ? "guest:" + u.gid : null));
// Who a live cursor / "editing" marker belongs to: the tab, the person, and their name and color (from the server).
const presenceOf = (c) => ({ sid: c.sid, by: peerKey(c.user), name: c.user ? (c.user.guest ? "Guest" : c.user.name) : "Someone", color: (c.user && !c.user.guest && c.user.color) || "#6b7785" });
function sendPeers(b) {
  const people = new Map();
  for (const c of b.clients) { const k = peerKey(c.user); if (k && !people.has(k)) people.set(k, { id: k, name: c.user.name, color: c.user.color, avatar: c.user.avatar, role: c.role, guest: !!c.user.guest }); }
  b.clients.forEach((c) => send(c, { type: "peers", count: b.clients.size, people: [...people.values()], you: peerKey(c.user) }));
}
// Someone who opened a link without signing in. One browser is one guest (its visitor cookie, hashed so the cookie
// itself is never sent to others): leaving and coming back, or two tabs, doesn't add a second guest.
const newGuest = (visitor) => ({ id: null, guest: true, gid: visitor ? crypto.createHash("sha256").update("guest:" + visitor).digest("hex").slice(0, 12) : crypto.randomBytes(6).toString("hex"), name: "Guest", color: "#6b7785", email: null });
// Connections that went quiet (a phone that left the page without closing it, a dropped network) are closed after
// a missed ping, so they stop showing as people on the canvas.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch { /* closing anyway */ }
  }
}, Number(process.env.PING_MS) || 30000).unref();

// With accounts on, the first message on a socket must be { type: "auth", token }. No token = a guest
// (only canvases shared with "anyone with the link" let guests in); a token that doesn't check out is refused.
wss.on("connection", (ws, req) => {
  ws.alive = true; ws.on("pong", () => { ws.alive = true; });
  const q = new URL(req.url, "http://x").searchParams;
  const id = q.get("board") || MAIN_ID;
  ws.visitor = visitorOf(req, null);
  ws.reconnect = q.get("r") === "1"; // the page reconnecting after a drop isn't a new visit
  if (!validId(id)) { send(ws, { type: "missing" }); return ws.close(); }
  if (!AUTH) return join(ws, id, null);
  const timer = setTimeout(() => { send(ws, { type: "auth_failed" }); ws.close(); }, 10000);
  ws.once("message", async (raw) => {
    clearTimeout(timer);
    let m = null; try { m = JSON.parse(raw); } catch {}
    let user = null;
    try { if (m && m.type === "auth") user = m.token ? await verifyToken(m.token) : newGuest(ws.visitor); } catch (e) { console.error("Auth check failed:", e.message); }
    if (!user) { send(ws, { type: "auth_failed" }); return ws.close(); }
    join(ws, id, user, m && typeof m.draft === "string" ? m.draft : null);
  });
});

async function join(ws, id, user, draftKey) {
  ws.user = user;
  let b, role;
  try {
    b = await getBoard(id);
    if (b) role = await roleFor(user, id);
    if (b && draftKeyOk(b.state, draftKey)) role = higher(role, "edit");
  } catch (e) { console.error(e.message); send(ws, { type: "error", message: "Couldn't load this canvas. Try again in a moment." }); return ws.close(); }
  if (!b) { send(ws, { type: "missing" }); return ws.close(); }
  if (!role) {
    // not a member: say so (no canvas content) and whether they already asked
    if (user && user.guest) { send(ws, { type: "no_access", guest: true }); return ws.close(); }
    let requested = false; try { requested = await access.hasRequest(id, user.id); } catch {}
    send(ws, { type: "no_access", requested });
    return ws.close();
  }
  if (ws.readyState !== 1) return;
  ws.role = role;
  ws.sid = crypto.randomBytes(6).toString("hex"); // this browser tab (one person can have several)
  clearTimeout(b.unloadTimer);
  b.clients.add(ws);
  send(ws, { type: "init", state: publicState(b.state), board: { id, name: nameOf(id, b.state) }, role });
  if (!ws.reconnect) logEvent({ kind: "canvas_open", user_id: user && user.id, canvas_id: id, visitor: ws.visitor });
  sendPeers(b);
  for (const c of b.clients) if (c !== ws && c.focus) send(ws, { type: "focus", ...presenceOf(c), id: c.focus }); // who is in which table

  ws.on("message", (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "profile" && AUTH && ws.user && ws.user.id) {     // someone changed their name/color: refresh it for everyone
      verifyToken(msg.token, true).then((u) => { if (u && ws.user && u.id === ws.user.id) { ws.user = u; sendPeers(b); } }).catch(() => {});
      return;
    }
    // Presence (everyone, viewers too; never saved): where your mouse is on the canvas, and which table you're
    // working in. The server adds your name and color, so nobody can show up as someone else.
    // Comments (Google Docs style): threads on a table or one of its columns, with replies, resolve and @mentions.
    // Anyone signed in who can open the canvas may comment (viewers too). Your own comments are yours to edit and
    // delete (admins may delete any); editors and the thread's author can resolve it. Sent to everyone as an op.
    if (msg.type === "comment") {
      if (!ws.user || !ws.user.id) return send(ws, { type: "comment_error", message: "Sign in to comment." });
      const cm = b.state.comments = b.state.comments || {};
      const now = new Date().toISOString();
      const text = String(msg.text || "").trim().slice(0, 4000);
      const me = { id: ws.user.id, name: ws.user.name, color: ws.user.color, avatar: ws.user.avatar || null };
      const mentions = Array.isArray(msg.mentions) ? [...new Set(msg.mentions.filter(validUuid))].slice(0, 20) : [];
      const rid = () => crypto.randomBytes(6).toString("hex");
      let id = validId(msg.id) ? msg.id : null;
      const t = id && cm[id];
      switch (msg.action) {
        case "add": {
          if (!text || !validId(msg.entity) || !b.state.entities[msg.entity]) return;
          if (Object.keys(cm).length >= 2000) return send(ws, { type: "comment_error", message: "This canvas has too many comments. Delete some resolved ones first." });
          const attr = validId(msg.attr) && b.state.attrs[msg.attr] && b.state.attrs[msg.attr].entity === msg.entity ? msg.attr : null;
          id = "c" + rid();
          cm[id] = { target: { entity: msg.entity, attr }, author: me, text, at: now, mentions, resolved: false, replies: [] };
          break;
        }
        case "reply":
          if (!t || !text || t.replies.length >= 200) return;
          t.replies.push({ id: rid(), author: me, text, at: now, mentions });
          if (t.resolved) { t.resolved = false; t.resolvedBy = null; t.resolvedAt = null; } // a reply reopens it, as in Google Docs
          break;
        case "edit": {
          if (!t || !text) return;
          const item = msg.reply ? t.replies.find((r) => r.id === msg.reply) : t;
          if (!item || item.author.id !== me.id) return;
          item.text = text; item.mentions = mentions; item.edited = now;
          break;
        }
        case "delete": {
          if (!t) return;
          const admin = atLeast(ws.role, "admin");
          if (msg.reply) {
            const i = t.replies.findIndex((r) => r.id === msg.reply);
            if (i < 0 || (t.replies[i].author.id !== me.id && !admin)) return;
            t.replies.splice(i, 1);
            break;
          }
          if (t.author.id !== me.id && !admin) return;
          delete cm[id]; save(b);
          broadcast(b, { type: "op", action: "delete", col: "comments", id, doc: null, by: me.id });
          return;
        }
        case "resolve": case "reopen":
          if (!t || !(atLeast(ws.role, "edit") || t.author.id === me.id)) return;
          t.resolved = msg.action === "resolve"; t.resolvedBy = t.resolved ? me : null; t.resolvedAt = t.resolved ? now : null;
          break;
        default: return;
      }
      save(b);
      broadcast(b, { type: "op", action: "set", col: "comments", id, doc: cm[id], by: me.id });
      return;
    }
    if (msg.type === "cursor" || msg.type === "focus") {
      const now = Date.now();
      if (msg.type === "cursor" && now - (ws.lastCursor || 0) < 30) return; // at most ~30 a second
      ws.lastCursor = now;
      const who = presenceOf(ws);
      if (msg.type === "cursor") {
        const x = +msg.x, y = +msg.y;
        if (msg.hide || !Number.isFinite(x) || !Number.isFinite(y)) broadcast(b, { type: "cursor", ...who, hide: true }, ws);
        else broadcast(b, { type: "cursor", ...who, x: Math.max(-1e6, Math.min(1e6, x)), y: Math.max(-1e6, Math.min(1e6, y)) }, ws);
      } else {
        ws.focus = validId(msg.id) ? msg.id : null;
        broadcast(b, { type: "focus", ...who, id: ws.focus }, ws);
      }
      return;
    }
    if (!atLeast(ws.role, "edit")) return;     // view-only: nothing below is allowed
    if (msg.type === "drag") {                // live position while someone drags (not saved)
      if (validId(msg.id)) broadcast(b, { type: "drag", id: msg.id, x: +msg.x || 0, y: +msg.y || 0, done: !!msg.done, by: peerKey(ws.user) }, ws);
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
    if (st.draft) {
      if (action === "set" && !st[col][docId] && Object.keys(st[col]).length >= DRAFT_LIMITS[col]) return send(ws, { type: "error", message: "Drafts can hold up to " + DRAFT_LIMITS.entities + " tables. Create an account to keep going." });
      if (JSON.stringify(data).length > 20000) return;
      st.draft.touched = new Date().toISOString();
    }
    if (action === "set") st[col][docId] = data;
    else if (action === "patch") { if (!st[col][docId]) return; st[col][docId] = Object.assign({}, st[col][docId], data); }
    else if (action === "delete") delete st[col][docId];
    else return;
    save(b);
    // everyone, sender included; "by" says who made the change (their circle lights up for a moment)
    broadcast(b, { type: "op", action, col, id: docId, doc: st[col][docId] || null, by: peerKey(ws.user) });
  });

  ws.on("close", () => {
    b.clients.delete(ws);
    broadcast(b, { type: "gone", sid: ws.sid }); // remove their cursor and "editing" marker
    sendPeers(b);
    if (!b.clients.size) scheduleUnload(b);
  });
}

// Check storage works before accepting anyone (locally this also sets up the example canvas the first time).
(async () => {
  try { if (supabase) await store.load(MAIN_ID); else await getBoard(MAIN_ID); }
  catch (e) { console.error(e.message); console.error("Not starting, so saved canvases can't be overwritten. Check the Supabase settings."); process.exit(1); }
  if (AUTH) { setTimeout(() => purgeDrafts().catch((e) => console.error("Draft clean-up failed:", e.message)), 30000); setInterval(() => purgeDrafts().catch((e) => console.error("Draft clean-up failed:", e.message)), 6 * 3600000); }
  server.listen(PORT, () => {
    console.log(`Comodel running (saving to ${supabase ? "Supabase" : DATA_FILE + " and " + BOARDS_DIR}; accounts ${AUTH ? "on" : "off"}).\n  On this computer:  http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`  Same Wi-Fi/LAN:    http://${a.address}:${PORT}`);
  });
})();
