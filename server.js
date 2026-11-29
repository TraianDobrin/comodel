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
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "schema.json");
const BOARDS_DIR = process.env.BOARDS_DIR || path.join(__dirname, "boards");
const SEED_FILE = path.join(__dirname, "seed-schema.json");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const MAIN_ID = process.env.BOARD_ID || "main";
const COLS = ["entities", "attrs", "links"];
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id);
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const nameOf = (id, data) => (data && typeof data.name === "string" && data.name.trim()) || (id === MAIN_ID ? "Main canvas" : "Untitled canvas");

// ---- storage: Supabase (PostgREST) or local files ----
const supabase = SUPABASE_URL && SUPABASE_KEY ? {
  // Older "service_role" keys are JWTs (eyJ...) and also go in Authorization; newer "sb_secret_..." keys only go in apikey.
  headers: { apikey: SUPABASE_KEY, ...(SUPABASE_KEY.startsWith("eyJ") ? { Authorization: "Bearer " + SUPABASE_KEY } : {}), "Content-Type": "application/json" },
  async load(id) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/boards?id=eq.${encodeURIComponent(id)}&select=data`, { headers: this.headers });
    if (!r.ok) throw new Error(`Supabase load failed (${r.status}): ${await r.text()}`);
    const rows = await r.json();
    return rows.length ? rows[0].data : null;
  },
  async save(id, data) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/boards?on_conflict=id`, {
      method: "POST",
      headers: { ...this.headers, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id, data, updated_at: new Date().toISOString() }),
    });
    if (!r.ok) throw new Error(`Supabase save failed (${r.status}): ${await r.text()}`);
  },
  async list() {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/boards?select=id,updated_at,name:data->>name&order=updated_at.desc`, { headers: this.headers });
    if (!r.ok) throw new Error(`Supabase list failed (${r.status}): ${await r.text()}`);
    return (await r.json()).map((b) => ({ id: b.id, name: nameOf(b.id, { name: b.name }), updated_at: b.updated_at }));
  },
} : null;
const fileOf = (id) => (id === MAIN_ID ? DATA_FILE : path.join(BOARDS_DIR, id + ".json"));
const fileStore = {
  async load(id) { return readJson(fileOf(id)); },
  async save(id, data) {
    if (id !== MAIN_ID) await fs.promises.mkdir(BOARDS_DIR, { recursive: true });
    await fs.promises.writeFile(fileOf(id), JSON.stringify(data, null, 2));
  },
  async list() {
    const ids = [MAIN_ID];
    try { for (const f of fs.readdirSync(BOARDS_DIR)) if (f.endsWith(".json") && validId(f.slice(0, -5))) ids.push(f.slice(0, -5)); } catch {}
    return ids.filter((id) => fs.existsSync(fileOf(id))).map((id) => ({ id, name: nameOf(id, readJson(fileOf(id))), updated_at: fs.statSync(fileOf(id)).mtime.toISOString() }))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },
};
const store = supabase || fileStore;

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
  if (b.saving || !b.dirty) return;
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

// ---- HTTP: pages, static files, and the small canvases API ----
const sendJson = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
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
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  if (p === "/healthz") { res.writeHead(200); return res.end("ok"); }
  if (p === "/api/boards" && req.method === "GET") {
    try { return sendJson(res, 200, await store.list()); } catch (e) { console.error(e.message); return sendJson(res, 502, { error: "Couldn't load the list of canvases." }); }
  }
  if (p === "/api/boards" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 10000) req.destroy(); });
    req.on("end", async () => {
      let name = ""; try { name = String(JSON.parse(body || "{}").name || ""); } catch {}
      name = name.trim().slice(0, 80) || "Untitled canvas";
      const id = crypto.randomBytes(6).toString("base64url").replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase() || crypto.randomUUID().slice(0, 8);
      try { await store.save(id, { name, entities: {}, attrs: {}, links: {} }); sendJson(res, 201, { id, name }); }
      catch (e) { console.error(e.message); sendJson(res, 502, { error: "Couldn't create the canvas." }); }
    });
    return;
  }
  if (p === "/" || /^\/b\/[A-Za-z0-9_-]{1,40}\/?$/.test(p)) return serveFile(res, "index.html");
  if (p === "/boards" || p === "/boards/") return serveFile(res, "boards.html");
  return serveFile(res, p.slice(1));
});

// ---- WebSockets: one room per canvas (ws://host/ws?board=<id>; no id = main canvas) ----
const wss = new WebSocketServer({ server });
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (b, msg, except) => b.clients.forEach((c) => c !== except && send(c, msg));
const sendPeers = (b) => b.clients.forEach((c) => send(c, { type: "peers", count: b.clients.size }));

wss.on("connection", async (ws, req) => {
  const id = new URL(req.url, "http://x").searchParams.get("board") || MAIN_ID;
  if (!validId(id)) { send(ws, { type: "missing" }); return ws.close(); }
  let b;
  try { b = await getBoard(id); } catch (e) { console.error(e.message); send(ws, { type: "error", message: "Couldn't load this canvas. Try again in a moment." }); return ws.close(); }
  if (!b) { send(ws, { type: "missing" }); return ws.close(); }
  if (ws.readyState !== 1) return;
  clearTimeout(b.unloadTimer);
  b.clients.add(ws);
  send(ws, { type: "init", state: b.state, board: { id, name: nameOf(id, b.state) } });
  sendPeers(b);

  ws.on("message", (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "drag") {                // live position while someone drags (not saved)
      if (validId(msg.id)) broadcast(b, { type: "drag", id: msg.id, x: +msg.x || 0, y: +msg.y || 0, done: !!msg.done }, ws);
      return;
    }
    if (msg.type === "rename") {              // canvas name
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
});

// Check storage works (and load the main canvas) before accepting anyone.
(async () => {
  try { await getBoard(MAIN_ID); }
  catch (e) { console.error(e.message); console.error("Not starting, so saved canvases can't be overwritten. Check the Supabase settings."); process.exit(1); }
  server.listen(PORT, () => {
    console.log(`Schema Board running (saving to ${supabase ? "Supabase" : DATA_FILE + " and " + BOARDS_DIR}).\n  On this computer:  http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`  Same Wi-Fi/LAN:    http://${a.address}:${PORT}`);
  });
})();
