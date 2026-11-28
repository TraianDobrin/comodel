// Schema Board server: serves the page and syncs the schema over WebSockets.
// Run:  node server.js        (then open http://localhost:3000)
//
// Where the schema is saved:
//   - SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY set  -> one row in the Supabase table "boards" (use this on Render)
//   - otherwise                                       -> the file DATA_FILE (default: schema.json next to this file)
// The first time a board has no saved data, it starts from seed-schema.json.
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "schema.json");
const SEED_FILE = path.join(__dirname, "seed-schema.json");
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/+$/, "");
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const BOARD_ID = process.env.BOARD_ID || "main";
const COLS = ["entities", "attrs", "links"];

let state = { entities: {}, attrs: {}, links: {} };
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

// ---- storage: Supabase (PostgREST) or a local file ----
const supabase = SUPABASE_URL && SUPABASE_KEY ? {
  // Older "service_role" keys are JWTs (eyJ...) and also go in Authorization; newer "sb_secret_..." keys only go in apikey.
  headers: { apikey: SUPABASE_KEY, ...(SUPABASE_KEY.startsWith("eyJ") ? { Authorization: "Bearer " + SUPABASE_KEY } : {}), "Content-Type": "application/json" },
  async load() {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/boards?id=eq.${encodeURIComponent(BOARD_ID)}&select=data`, { headers: this.headers });
    if (!r.ok) throw new Error(`Supabase load failed (${r.status}): ${await r.text()}`);
    const rows = await r.json();
    return rows.length ? rows[0].data : null;
  },
  async save(data) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/boards?on_conflict=id`, {
      method: "POST",
      headers: { ...this.headers, Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({ id: BOARD_ID, data, updated_at: new Date().toISOString() }),
    });
    if (!r.ok) throw new Error(`Supabase save failed (${r.status}): ${await r.text()}`);
  },
} : null;
const fileStore = {
  async load() { return readJson(DATA_FILE); },
  async save(data) { await fs.promises.writeFile(DATA_FILE, JSON.stringify(data, null, 2)); },
};
const store = supabase || fileStore;

// Save shortly after changes (batched), and retry if a save fails.
let saveTimer, saving = false, dirty = false;
function save() { dirty = true; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 500); }
async function flush() {
  if (saving || !dirty) return;
  saving = true; dirty = false;
  try { await store.save(state); }
  catch (e) { console.error(e.message); dirty = true; setTimeout(flush, 5000); }
  finally { saving = false; if (dirty) save(); }
}
// Render stops the server with SIGTERM on deploys and sleep: save before exiting.
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, async () => { clearTimeout(saveTimer); dirty = true; saving = false; await flush(); process.exit(0); });

// ---- static files ----
const server = http.createServer((req, res) => {
  if (req.url === "/healthz") { res.writeHead(200); return res.end("ok"); }
  const file = req.url === "/" ? "index.html" : req.url.slice(1).split("?")[0];
  const full = path.join(__dirname, "public", path.normalize(file));
  if (!full.startsWith(path.join(__dirname, "public"))) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, buf) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const type = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(full)] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type + "; charset=utf-8" });
    res.end(buf);
  });
});

// ---- websockets ----
const wss = new WebSocketServer({ server });
const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (msg, except) => wss.clients.forEach((c) => c !== except && send(c, msg));
const sendPeers = () => wss.clients.forEach((c) => send(c, { type: "peers", count: wss.clients.size }));
const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id);

wss.on("connection", (ws) => {
  send(ws, { type: "init", state });
  sendPeers();

  ws.on("message", (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.type === "drag") {                // live position while someone drags (not saved)
      if (validId(msg.id)) broadcast({ type: "drag", id: msg.id, x: +msg.x || 0, y: +msg.y || 0, done: !!msg.done }, ws);
      return;
    }
    if (msg.type !== "op" || !COLS.includes(msg.col) || !validId(msg.id)) return;
    const { col, id, action } = msg;
    const data = msg.data && typeof msg.data === "object" ? msg.data : {};
    if (action === "set") state[col][id] = data;
    else if (action === "patch") { if (!state[col][id]) return; state[col][id] = Object.assign({}, state[col][id], data); }
    else if (action === "delete") delete state[col][id];
    else return;
    save();
    broadcast({ type: "op", action, col, id, doc: state[col][id] || null }); // everyone, sender included
  });

  ws.on("close", sendPeers);
});

// Load the saved board (or the seed) before accepting anyone.
(async () => {
  let saved;
  try { saved = await store.load(); }
  catch (e) { console.error(e.message); console.error("Not starting, so the saved board can't be overwritten. Check the Supabase settings."); process.exit(1); }
  if (saved) Object.assign(state, saved);
  else { const seed = readJson(SEED_FILE); if (seed) { Object.assign(state, seed); save(); console.log("No saved board yet: started from seed-schema.json."); } }
  for (const c of COLS) state[c] = state[c] || {};

  server.listen(PORT, () => {
    console.log(`Schema Board running (saving to ${supabase ? "Supabase, board \"" + BOARD_ID + "\"" : DATA_FILE}).\n  On this computer:  http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces()))
      for (const a of list || []) if (a.family === "IPv4" && !a.internal) console.log(`  Same Wi-Fi/LAN:    http://${a.address}:${PORT}`);
  });
})();
