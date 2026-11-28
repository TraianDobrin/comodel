// Replaces the board with the Tadah MVP schema by sending ops to the running server.
// Run: node load-tadah.js   (server must be running on PORT, default 3000)
const WebSocket = require("ws");
const PORT = process.env.PORT || 3000;

// [name, x, y, columns]; column = [name, type, flags] with flags: "pk", "fk:table.column"
// Layout: people on the left, profiles in the middle, pops and what hangs off a pop on the right.
// Lines are drawn automatically from the FK columns.
// Snapshot of the board on 2026-11-29 (includes your team's edits).
const TABLES = [
  ["pops", 40, 440, [
    ["id","uuid","pk"], ["created_by","uuid","fk:profiles.id"], ["title","text"], ["description","text"], ["visibility","varchar"], ["location","geography"], ["starts_at","timestamp"], ["expires_at","timestamp"], ["capacity","int"], ["created_at","timestamp"], ["requires_approval","boolean"], ["ends_at","timestamp"]]],
  ["achievements", 140, 80, [
    ["id","uuid","pk"], ["name","text"], ["description","text"], ["icon","varchar"]]],
  ["conversations", 440, 720, [
    ["id","uuid","pk"], ["kind","varchar"], ["pop_id","uuid","fk:pops.id"], ["created_at","timestamp"]]],
  ["pop_participants", 440, 1000, [
    ["pop_id","uuid","pk fk:pops.id"], ["user_id","uuid","pk fk:profiles.id"], ["status","varchar"], ["joined_at","timestamp"]]],
  ["memories", 440, 1320, [
    ["user_id","uuid","pk fk:pop_participants.user_id"], ["pop_id","uuid","pk fk:pop_participants.pop_id"], ["photo_path","text"], ["earned_at","timestamp"], ["published_at","timestamp"]]],
  ["user_achievements", 540, 40, [
    ["user_id","uuid","pk fk:profiles.id"], ["achievement_id","uuid","pk fk:achievements.id"], ["progress","int"], ["earned_at","timestamp"], ["show_on_passport","varchar"]]],
  ["conversation_members", 540, 400, [
    ["conversation_id","uuid","pk fk:conversations.id"], ["user_id","uuid","pk fk:profiles.id"], ["joined_at","timestamp"], ["last_read_at","timestamp"]]],
  ["messages", 840, 960, [
    ["id","uuid","pk"], ["conversation_id","uuid","fk:conversations.id"], ["sender_id","uuid","fk:profiles.id"], ["body","text"], ["kind","varchar"], ["created_at","timestamp"], ["deleted_at","timestamp"]]],
  ["friend_requests", 940, 280, [
    ["id","uuid","pk"], ["sender_id","uuid","fk:profiles.id"], ["receiver_id","uuid","fk:profiles.id"], ["status","varchar"], ["created_at","timestamp"]]],
  ["profiles", 940, 600, [
    ["id","uuid","pk"], ["username","varchar"], ["display_name","text"], ["avatar_url","text"], ["birthdate","date"], ["age_verified","boolean"], ["created_at","timestamp"], ["bio","text"]]],
  ["reports", 1240, 960, [
    ["id","uuid","pk"], ["reporter_id","uuid","fk:profiles.id"], ["reported_user_id","uuid","fk:profiles.id"], ["reason","varchar"], ["details","text"], ["status","varchar"], ["created_at","timestamp"], ["reviewed_at","timestamp"]]],
  ["friendships", 1340, 640, [
    ["user_id","uuid","pk fk:profiles.id"], ["friend_id","uuid","pk fk:profiles.id"], ["since","timestamp"]]],
];

// Extra hand-drawn lines (none needed: every relationship is an FK column).
const LINKS = [];

const uid = (() => { let n = 0; return (p) => p + "_" + Date.now().toString(36) + "_" + (n++).toString(36); })();

const ws = new WebSocket("ws://localhost:" + PORT);
ws.on("message", (raw) => {
  const msg = JSON.parse(raw);
  if (msg.type !== "init") return;
  const send = (action, col, id, data) => ws.send(JSON.stringify({ type: "op", action, col, id, data }));

  // 1. clear the board
  for (const col of ["links", "attrs", "entities"]) for (const id of Object.keys(msg.state[col] || {})) send("delete", col, id);

  // 2. tables and columns
  const eid = {}, colId = {}, now = Date.now();
  TABLES.forEach(([name, x, y], i) => { eid[name] = uid("t"); send("set", "entities", eid[name], { name, x, y, created: now + i }); });
  for (const [name, , , cols] of TABLES) cols.forEach(([c]) => { colId[name + "." + c] = uid("c"); });
  for (const [name, , , cols] of TABLES) cols.forEach(([c, type, flags = ""], order) => {
    const fk = (flags.match(/fk:(\S+)/) || [])[1];
    send("set", "attrs", colId[name + "." + c], {
      entity: eid[name], name: c, type, pk: /\bpk\b/.test(flags), order,
      ...(fk ? { fk: true, ref: colId[fk] } : {}),
    });
  });

  // 3. links
  for (const [from, kind, to] of LINKS) send("set", "links", uid("l"), { from: eid[from], to: eid[to], kind });

  setTimeout(() => { console.log("Loaded " + TABLES.length + " tables."); ws.close(); }, 500);
});
ws.on("error", (e) => { console.error("Could not reach the server. Is it running? " + e.message); process.exit(1); });
