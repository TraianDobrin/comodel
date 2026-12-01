// Comodel MCP server: lets AI assistants (Claude, Cursor, ...) read and change canvases, at POST /mcp.
// Transport: MCP "Streamable HTTP" without sessions (each request is answered with plain JSON).
// Sign-in: a personal access token ("cm_...") created in the profile menu, sent as  Authorization: Bearer cm_...
// The assistant acts as the token's owner, with that person's role on each canvas (view / edit / admin).
"use strict";

const schema = require("./public/schema-code.js");

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const CODE_HELP = "Comodel code: enum types first, then one block per table.\n" +
  "  enum status (todo, doing, 'in review')\n" +
  "  table_name {\n    column type [pk] [not null] [unique] [default value] [> other_table.column [on delete cascade|set null|restrict|no action|set default]]\n    [unique] index [name] (column, column)\n  }\n" +
  "Types: " + schema.TYPES.join(", ") + ", an enum's name, or any other type written as one word (citext, varchar(100), text[]). `pk` marks primary key columns (several = composite key; always NOT NULL). " +
  "Columns can be empty (NULL) unless marked `not null`. `unique`: no two rows share the value. `default`: a number, true/false, 'text in quotes', or a function like now() or gen_random_uuid(). " +
  "`> table.column` makes a foreign key; `on delete` says what happens to these rows when the row they point at is deleted. `index (a, b)` speeds up lookups by those columns (`unique index` also forbids duplicates). " +
  "Tables, columns and enums are matched by name.";

const canvasArg = { type: "string", description: "The canvas: its id (from list_canvases, or the part after /b/ in its link) or its exact name." };
const TOOLS = [
  { name: "list_canvases", title: "List canvases", description: "List the Comodel canvases you can open, with each one's id, name and your role (view, edit or admin).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "get_schema", title: "Read a canvas", description: "Read a canvas's database schema as Comodel code (tables, columns, types, keys, foreign keys).\n\n" + CODE_HELP,
    inputSchema: { type: "object", properties: { canvas: canvasArg }, required: ["canvas"], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "get_sql", title: "Get SQL", description: "Get the PostgreSQL for a canvas (enum types, CREATE TABLE with defaults and unique columns, foreign keys with ON DELETE, indexes), the same as Export -> SQL.",
    inputSchema: { type: "object", properties: { canvas: canvasArg }, required: ["canvas"], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: "update_schema", title: "Change a canvas", description: "Change a canvas by sending Comodel code. Everyone who has the canvas open sees the changes live. Needs edit access.\n" +
      "mode \"merge\" (default): only the tables in the code are added or changed (a table in the code replaces that table's columns); other tables stay as they are.\n" +
      "mode \"replace\": the code is the whole schema; tables not in it are removed. Read the schema first with get_schema.\n\n" + CODE_HELP,
    inputSchema: { type: "object", properties: { canvas: canvasArg, code: { type: "string", description: "Comodel code for the tables to add or change (merge) or the whole schema (replace)." }, mode: { type: "string", enum: ["merge", "replace"], default: "merge" } }, required: ["canvas", "code"], additionalProperties: false },
    annotations: { destructiveHint: true, idempotentHint: true } },
  { name: "create_canvas", title: "Create a canvas", description: "Create a new canvas (you become its admin), optionally filled with Comodel code. Returns its id and link.\n\n" + CODE_HELP,
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Name of the new canvas." }, code: { type: "string", description: "Optional Comodel code for its tables." } }, required: ["name"], additionalProperties: false } },
];

// ctx: { canvasesOf(user), roleFor(user, id), getBoard(id), applyOps(board, ops, user), createCanvas(user, name), siteUrl }
function createMcp(ctx) {
  const text = (t, isError) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
  const atLeast = (role, need) => ({ view: 1, edit: 2, admin: 3 }[role] || 0) >= ({ view: 1, edit: 2, admin: 3 }[need]);

  async function resolve(user, ref) {
    const r = String(ref || "").trim();
    if (!r) throw new Error("Say which canvas: its id or exact name (list_canvases shows them).");
    const list = await ctx.canvasesOf(user);
    const hit = list.find((c) => c.id === r) || list.filter((c) => c.name.toLowerCase() === r.toLowerCase());
    const one = Array.isArray(hit) ? (hit.length === 1 ? hit[0] : null) : hit;
    if (Array.isArray(hit) && hit.length > 1) throw new Error("Several canvases are called \"" + r + "\". Use the id: " + hit.map((c) => c.id).join(", ") + ".");
    if (one) return one;
    // not in your list: maybe a canvas shared with anyone who has the link
    if (/^[A-Za-z0-9_-]{1,40}$/.test(r)) { const role = await ctx.roleFor(user, r); if (role && (await ctx.getBoard(r))) return { id: r, name: r, role }; }
    throw new Error("No canvas \"" + r + "\" that you can open. list_canvases shows the ones you can.");
  }

  async function call(user, name, args) {
    args = args && typeof args === "object" ? args : {};
    if (name === "list_canvases") {
      const list = await ctx.canvasesOf(user);
      if (!list.length) return text("You don't have any canvases yet. create_canvas makes one.");
      return text(list.map((c) => `- ${c.name}  (id: ${c.id}, your role: ${c.role})  ${ctx.siteUrl}/b/${c.id}`).join("\n"));
    }
    if (name === "get_schema" || name === "get_sql") {
      const c = await resolve(user, args.canvas);
      const b = await ctx.getBoard(c.id);
      if (!b) return text("That canvas doesn't exist any more.", true);
      const tables = Object.keys(b.state.entities || {}).length;
      if (name === "get_sql") return text(schema.buildSql(b.state));
      return text(`Canvas "${c.name}" (id ${c.id}), your role: ${c.role}, ${tables} table${tables === 1 ? "" : "s"}.\n\n` + (schema.schemaToCode(b.state) || "(no tables yet)\n"));
    }
    if (name === "update_schema") {
      const c = await resolve(user, args.canvas);
      if (!atLeast(c.role, "edit")) return text(`You can only view "${c.name}", so it can't be changed. Ask one of its admins for edit access.`, true);
      const b = await ctx.getBoard(c.id);
      if (!b) return text("That canvas doesn't exist any more.", true);
      return text(applyCode(b, user, String(args.code || ""), args.mode === "replace" ? "replace" : "merge", c), false);
    }
    if (name === "create_canvas") {
      const cname = String(args.name || "").trim().slice(0, 80);
      if (!cname) return text("Give the new canvas a name.", true);
      if (args.code) schema.parseCode(String(args.code)); // check the code before creating anything
      const { id } = await ctx.createCanvas(user, cname);
      let note = "";
      if (args.code) { const b = await ctx.getBoard(id); note = "\n" + applyCode(b, user, String(args.code), "replace", { id, name: cname }); }
      return text(`Created "${cname}" (id ${id}): ${ctx.siteUrl}/b/${id}${note}`);
    }
    throw Object.assign(new Error("Unknown tool: " + name), { rpc: -32602 });
  }

  // Parse, plan and apply; errors in the code come back as a clear message (nothing is changed then).
  function applyCode(b, user, code, mode, c) {
    // throws "Line N: ..." for bad code; in merge mode references are checked below, together with the kept tables
    const tables = schema.parseCode(code, { refs: mode !== "merge" });
    // merge: tables not in the code stay as they are; foreign keys may point at them
    if (mode === "merge") schema.checkRefs(b.state, tables);
    const plan = schema.planCode(b.state, tables, { keepOthers: mode === "merge" });
    if (plan.ops.length > 5000) throw new Error("That's too many changes at once (" + plan.ops.length + "). Split it up.");
    if (plan.ops.length) ctx.applyOps(b, plan.ops, user);
    const total = plan.added + plan.changed + plan.removed;
    const summary = total ? [plan.added && plan.added + " added", plan.changed && plan.changed + " changed", plan.removed && plan.removed + " removed"].filter(Boolean).join(", ") : "no changes";
    return `Updated "${c.name}" (${mode}): ${summary}. Open it: ${ctx.siteUrl}/b/${c.id}`;
  }

  // One JSON-RPC message -> a response object, or null for notifications.
  async function handle(msg, user) {
    const id = msg && Object.prototype.hasOwnProperty.call(msg, "id") ? msg.id : undefined;
    const reply = (result) => (id === undefined ? null : { jsonrpc: "2.0", id, result });
    const error = (code, message) => (id === undefined ? null : { jsonrpc: "2.0", id, error: { code, message } });
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return { jsonrpc: "2.0", id: id === undefined ? null : id, error: { code: -32600, message: "Invalid request" } };
    const params = msg.params || {};
    switch (msg.method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return reply({
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "comodel", title: "Comodel", version: "1.0.0" },
          instructions: "Comodel is a shared canvas for database schemas. Use list_canvases to find a canvas, get_schema to read it, " +
            "update_schema to change it (merge mode by default, so other tables are kept), get_sql for SQL, create_canvas for a new one. " +
            "Changes show live to everyone on the canvas. " + CODE_HELP,
        });
      }
      case "ping": return reply({});
      case "tools/list": return reply({ tools: TOOLS });
      case "tools/call": {
        try { return reply(await call(user, params.name, params.arguments)); }
        catch (e) {
          if (e.rpc) return error(e.rpc, e.message);
          return reply(text(e.message || "Something went wrong.", true)); // tool errors go back to the assistant to fix
        }
      }
      default:
        if (msg.method.startsWith("notifications/")) return null;
        return error(-32601, "Method not found: " + msg.method);
    }
  }
  return { handle, TOOLS };
}

module.exports = { createMcp };
