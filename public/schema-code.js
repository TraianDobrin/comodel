// Comodel's schema code, SQL and "apply code": used by the server (MCP endpoint) and in the browser (import/export).
// Same rules as the Code panel and the SQL button in public/index.html; keep the two in step.
//
//   table_name {
//     column type [pk] [not null] [> other_table.column]
//   }
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api; else root.ComodelSchema = api;
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

// Column types. The canvas shows them in these groups; anything else that looks like a type is a "custom" type,
// written to SQL as it is (citext, varchar(100), text[], an enum's name, …).
const TYPE_GROUPS = [
  ["Numbers", ["int", "smallint", "bigint", "serial", "bigserial", "decimal", "real", "float"]],
  ["Text", ["varchar", "char", "text"]],
  ["Date and time", ["date", "time", "timestamp", "timestamptz", "interval"]],
  ["Other", ["boolean", "uuid", "json", "jsonb", "blob", "inet", "geography"]],
];
const TYPES = TYPE_GROUPS.flatMap(([, list]) => list);
const TYPE_HINTS = { serial: "auto-increment int", bigserial: "auto-increment bigint", float: "double precision", real: "single precision",
  timestamptz: "timestamp with time zone", blob: "binary data (bytea), e.g. a photo", inet: "IP address", jsonb: "binary JSON (Postgres)", char: "fixed length" };
// one word (letters, digits, _), optional (size) or (precision,scale), optional [] for a list; no spaces
const CUSTOM_TYPE = /^[A-Za-z_][A-Za-z0-9_]*(\(\d{1,5}(,\d{1,5})?\))?(\[\])?$/;
const isType = (t) => TYPES.includes(String(t || "").toLowerCase()) || CUSTOM_TYPE.test(String(t || ""));
const normType = (t) => { const v = String(t || "").trim(); return TYPES.includes(v.toLowerCase()) ? v.toLowerCase() : v; };
const isCustom = (t) => !TYPES.includes(String(t || "").toLowerCase());
const SERIAL = { serial: "int", bigserial: "bigint" };
// a column pointing at another one takes its type, but never its auto-increment
const fkType = (t) => SERIAL[t] || t || "int";
const KINDS = ["1:1", "1:N", "N:1", "N:M"];
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CARD_W = 250;
const snap = (v) => Math.round(v / 11) * 11;
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const attrsOf = (st, eid) => Object.entries(st.attrs || {}).filter(([, a]) => a.entity === eid).sort((a, b) => (a[1].order || 0) - (b[1].order || 0));
const tablesInOrder = (st) => Object.entries(st.entities || {}).sort((a, b) => (a[1].created || 0) - (b[1].created || 0));

function schemaToCode(st) {
  const out = [];
  for (const [eid, e] of tablesInOrder(st)) {
    out.push((e.name || "table") + " {");
    for (const [, a] of attrsOf(st, eid)) {
      let line = "  " + (a.name || "column") + " " + (isType(a.type) ? normType(a.type) : "varchar");
      if (a.pk) line += " pk";
      else if (a.notnull) line += " not null";
      const r = a.fk && a.ref && st.attrs[a.ref];
      if (r && st.entities[r.entity]) line += " > " + st.entities[r.entity].name + "." + r.name;
      out.push(line);
    }
    out.push("}", "");
  }
  return out.length ? out.join("\n").trimEnd() + "\n" : "";
}

// Returns [{ name, line, cols: [{ name, type, pk, notnull, ref: {table, col} | null, line }] }] or throws "Line N: ..."
// opts.refs === false: check only the code itself, not that foreign keys point at tables in it (for merging).
function parseCode(text, opts = {}) {
  const tables = [], seen = new Set();
  let cur = null;
  String(text || "").split("\n").forEach((raw, i) => {
    const n = i + 1, line = raw.replace(/\/\/.*$|#.*$/, "").trim();
    if (!line) return;
    const fail = (m) => { throw new Error("Line " + n + ": " + m); };
    if (line === "}") { if (!cur) fail("there's a } without a table before it."); cur = null; return; }
    const open = line.match(/^([^\s{]+)\s*\{\s*$/);
    if (open) {
      if (cur) fail("table \"" + cur.name + "\" isn't closed with } before \"" + open[1] + "\" starts.");
      if (!IDENT.test(open[1])) fail("\"" + open[1] + "\" isn't a valid table name (letters, digits, _).");
      if (seen.has(open[1])) fail("there are two tables called \"" + open[1] + "\".");
      seen.add(open[1]); cur = { name: open[1], line: n, cols: [] }; tables.push(cur); return;
    }
    if (!cur) fail("expected a table like  users {  but found \"" + line + "\".");
    const m = line.match(/^(\S+)\s+(\S+)((?:\s+pk)?)((?:\s+(?:not\s+null|notnull|nn|null))?)\s*(?:>\s*([A-Za-z0-9_]+)\.([A-Za-z0-9_]+))?\s*$/i);
    if (!m) fail("expected  name type [pk] [not null] [> table.column]  but found \"" + line + "\".");
    const [, name, type, pk, nul, rt, rc] = m;
    if (pk.trim() && /^\s*null$/i.test(nul)) fail("\"" + name + "\" is a key column, so it can't be null.");
    const notnull = /not|nn/i.test(nul) && !pk.trim();
    if (!IDENT.test(name)) fail("\"" + name + "\" isn't a valid column name.");
    if (!isType(type)) fail("\"" + type + "\" isn't a type. Use one of: " + TYPES.join(", ") + ", or a custom one written as one word like citext, varchar(100) or text[].");
    if (cur.cols.some((c) => c.name === name)) fail("table \"" + cur.name + "\" has two columns called \"" + name + "\".");
    cur.cols.push({ name, type: normType(type), pk: !!pk.trim(), notnull, ref: rt ? { table: rt, col: rc } : null, line: n });
  });
  if (cur) throw new Error("Line " + cur.line + ": table \"" + cur.name + "\" is missing its closing }.");
  if (opts.refs !== false) for (const t of tables) for (const c of t.cols) if (c.ref) {
    const tt = tables.find((x) => x.name === c.ref.table);
    if (!tt) throw new Error("Line " + c.line + ": \"" + c.ref.table + "\" isn't a table in the code.");
    if (!tt.cols.some((x) => x.name === c.ref.col)) throw new Error("Line " + c.line + ": table \"" + c.ref.table + "\" has no column \"" + c.ref.col + "\".");
  }
  return tables;
}

// The smallest set of changes that turns the canvas into the parsed code (tables and columns matched by name, so
// positions are kept). Returns { ops: [{ action: "set"|"patch"|"delete", col, id, data? }], added, changed, removed }.
// The ops are the same ones the board sends, so everyone with the canvas open sees them live.
// opts.keepOthers: tables not in the code stay (merge); foreign keys may then point at tables already on the canvas.
function planCode(st, tables, opts = {}) {
  const ops = []; let added = 0, changed = 0, removed = 0;
  const attrs = { ...st.attrs };
  const byName = {}; for (const [eid, e] of Object.entries(st.entities || {})) byName[e.name] = eid;
  const eidOf = {}, aidOf = {};
  let nx = 0, ny = 40, created = Date.now();
  for (const t of tables) {
    eidOf[t.name] = byName[t.name] || null;
    const existing = eidOf[t.name] ? Object.fromEntries(attrsOf(st, eidOf[t.name]).map(([aid, a]) => [a.name, aid])) : {};
    for (const c of t.cols) aidOf[t.name + "." + c.name] = existing[c.name] || null;
  }
  if (tables.some((t) => !eidOf[t.name])) { // new tables go in a column to the right of everything
    for (const e of Object.values(st.entities || {})) nx = Math.max(nx, (e.x || 0) + CARD_W);
    nx = snap(nx + 120);
  }
  for (const t of tables) {
    if (!eidOf[t.name]) {
      eidOf[t.name] = uid();
      ops.push({ action: "set", col: "entities", id: eidOf[t.name], data: { name: t.name, x: nx, y: ny, created: created++ } });
      ny = snap(ny + 60 + 34 * Math.max(1, t.cols.length) + 60); added++;
    }
    for (const c of t.cols) if (!aidOf[t.name + "." + c.name]) aidOf[t.name + "." + c.name] = uid() + "n";
  }
  // a foreign key's target: a column in the code, or (merge) a column of a table already on the canvas
  const refAid = (table, col) => {
    if (aidOf[table + "." + col]) return aidOf[table + "." + col];
    const eid = byName[table];
    const hit = eid && attrsOf(st, eid).find(([, a]) => a.name === col);
    return hit ? hit[0] : "";
  };
  for (const t of tables) {
    const eid = eidOf[t.name];
    const before = attrsOf(st, eid).map(([aid]) => aid);
    const orderChanged = t.cols.some((c, i) => before[i] !== aidOf[t.name + "." + c.name]) || before.length !== t.cols.length;
    t.cols.forEach((c, order) => {
      const aid = aidOf[t.name + "." + c.name];
      const want = { entity: eid, name: c.name, type: c.type, pk: c.pk, notnull: c.notnull, order, fk: !!c.ref, ref: c.ref ? refAid(c.ref.table, c.ref.col) : "" };
      const have = attrs[aid];
      if (!have) { ops.push({ action: "set", col: "attrs", id: aid, data: want }); added++; return; }
      const diff = {};
      if (have.type !== want.type) diff.type = want.type;
      if (!!have.pk !== want.pk) diff.pk = want.pk;
      if (!!have.notnull !== want.notnull) diff.notnull = want.notnull;
      if (!!have.fk !== want.fk || (want.fk && have.ref !== want.ref)) { diff.fk = want.fk; diff.ref = want.ref; }
      if (orderChanged && have.order !== order) diff.order = order;
      if (Object.keys(diff).length) { ops.push({ action: "patch", col: "attrs", id: aid, data: diff }); if (Object.keys(diff).some((k) => k !== "order")) changed++; }
    });
    const keep = new Set(t.cols.map((c) => aidOf[t.name + "." + c.name]));
    for (const [aid] of attrsOf(st, eid)) if (!keep.has(aid)) { ops.push({ action: "delete", col: "attrs", id: aid }); removed++; }
  }
  const keepT = new Set(tables.map((t) => eidOf[t.name]));
  if (!opts.keepOthers) for (const eid of Object.keys(st.entities || {})) if (!keepT.has(eid)) {
    for (const [aid] of attrsOf(st, eid)) ops.push({ action: "delete", col: "attrs", id: aid });
    for (const [lid, l] of Object.entries(st.links || {})) if (l.from === eid || l.to === eid) ops.push({ action: "delete", col: "links", id: lid });
    ops.push({ action: "delete", col: "entities", id: eid }); removed++;
  }
  return { ops, added, changed, removed };
}

// Merge: check that each foreign key in the code points at a table/column in the code or already on the canvas.
function checkRefs(st, tables) {
  const names = {}; for (const e of Object.values(st.entities || {})) names[e.name] = (names[e.name] || 0) + 1;
  const byName = {}; for (const [eid, e] of Object.entries(st.entities || {})) byName[e.name] = eid;
  for (const t of tables) for (const c of t.cols) if (c.ref) {
    const inCode = tables.find((x) => x.name === c.ref.table);
    if (inCode) { if (!inCode.cols.some((x) => x.name === c.ref.col)) throw new Error("Line " + c.line + ": table \"" + c.ref.table + "\" has no column \"" + c.ref.col + "\"."); continue; }
    if (!names[c.ref.table]) throw new Error("Line " + c.line + ": \"" + c.ref.table + "\" isn't a table in the code or on the canvas.");
    if (names[c.ref.table] > 1) throw new Error("Line " + c.line + ": the canvas has several tables called \"" + c.ref.table + "\"; rename them first.");
    if (!attrsOf(st, byName[c.ref.table]).some(([, a]) => a.name === c.ref.col)) throw new Error("Line " + c.line + ": table \"" + c.ref.table + "\" on the canvas has no column \"" + c.ref.col + "\".");
  }
}

// ---------- SQL (PostgreSQL) ----------
// Names: letters, digits and _; PostgreSQL's reserved words (order, user, table, …) are quoted.
function ident(s) { const v = String(s || "x").trim().replace(/[^A-Za-z0-9_]/g, "_"); return /^[0-9]/.test(v) ? "_" + v : v; }
const PG_RESERVED = new Set(("all analyse analyze and any array as asc asymmetric authorization binary both case cast check collate collation column " +
  "concurrently constraint create cross current_catalog current_date current_role current_schema current_time current_timestamp current_user " +
  "default deferrable desc distinct do else end except false fetch for foreign freeze from full grant group having ilike in initially inner " +
  "intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null offset on only or order " +
  "outer overlaps placing primary references returning right select session_user similar some symmetric system_user table tablesample then " +
  "to trailing true union unique user using variadic verbose when where window with").split(" "));
const qi = (s) => { const v = ident(s); return PG_RESERVED.has(v.toLowerCase()) ? '"' + v + '"' : v; };
const SQL_TYPES = { varchar: "VARCHAR(255)", char: "CHAR(1)", decimal: "DECIMAL(10,2)", float: "DOUBLE PRECISION", blob: "BYTEA", geography: "GEOGRAPHY(POINT, 4326)" };
const sqlType = (t) => SQL_TYPES[t] || (TYPES.includes(t) ? String(t).toUpperCase() : String(t || "varchar")); // custom types as written
const sqlStr = (t) => "'" + String(t).trim().replace(/'/g, "''") + "'";
// PostgreSQL's own way of naming constraints (users_pkey, posts_user_id_fkey, memories_user_id_pop_id_fkey), kept to
// its 63-character limit, so the names in a migration match tables made from Comodel's SQL.
function pgName(table, cols, suffix) {
  let a = ident(table), b = cols.map(ident).join("_");
  while ((a + (b ? "_" + b : "") + "_" + suffix).length > 63) { if (a.length >= b.length) a = a.slice(0, -1); else b = b.slice(0, -1); }
  return a + (b ? "_" + b : "") + "_" + suffix;
}
// Foreign keys of a list of tables. Columns that together point at another table's whole (composite) key make ONE
// constraint; every other foreign key column is its own constraint. A target that isn't that table's key needs a
// UNIQUE constraint there (PostgreSQL insists), which `uniques` lists.
function fkGroups(tables) {
  const byName = Object.fromEntries(tables.map((t) => [t.name, t]));
  const groups = [];
  for (const t of tables) {
    const byTarget = {};
    for (const c of t.cols) if (c.ref && byName[c.ref.table] && byName[c.ref.table].cols.some((x) => x.name === c.ref.col)) (byTarget[c.ref.table] = byTarget[c.ref.table] || []).push(c);
    for (const [target, cols] of Object.entries(byTarget)) {
      const keys = byName[target].cols.filter((x) => x.pk).map((x) => x.name);
      const refs = cols.map((c) => c.ref.col);
      const composite = cols.length > 1 && keys.length === cols.length && new Set(refs).size === refs.length && refs.every((r) => keys.includes(r));
      const sets = composite ? [cols] : cols.map((c) => [c]);
      for (const set of sets) {
        const order = composite ? keys : [set[0].ref.col]; // the target's key order
        const cs = composite ? order.map((k) => set.find((c) => c.ref.col === k)) : set;
        groups.push({ table: t.name, cols: cs.map((c) => c.name), refTable: target, refCols: order, name: pgName(t.name, cs.map((c) => c.name), "fkey") });
      }
    }
  }
  const sig = (g) => g.table + "(" + g.cols.join(",") + ")>" + g.refTable + "(" + g.refCols.join(",") + ")";
  groups.forEach((g) => { g.sig = sig(g); });
  const uniques = new Map();
  for (const g of groups) {
    const keys = byName[g.refTable].cols.filter((x) => x.pk).map((x) => x.name);
    const isKey = keys.length === g.refCols.length && g.refCols.every((r) => keys.includes(r));
    if (!isKey) { const u = { table: g.refTable, cols: g.refCols, name: pgName(g.refTable, g.refCols, "key") }; uniques.set(u.table + "(" + u.cols.join(",") + ")", u); }
  }
  return { groups, uniques };
}
// A foreign key needs comparable types on both ends (same type, int/bigint, or varchar/text).
const FAMILY = { int: "int", smallint: "int", bigint: "int", serial: "int", bigserial: "int", varchar: "str", char: "str", text: "str",
  date: "time", timestamp: "time", timestamptz: "time", real: "flt", float: "flt", json: "json", jsonb: "json" };
const fkTypesMatch = (x, y) => String(x).toLowerCase() === String(y).toLowerCase() || (FAMILY[x] && FAMILY[x] === FAMILY[y]);
function fkProblem(tables, g) {
  const t = tables.find((x) => x.name === g.table), r = tables.find((x) => x.name === g.refTable);
  for (let i = 0; i < g.cols.length; i++) {
    const c = t.cols.find((x) => x.name === g.cols[i]), rc = r.cols.find((x) => x.name === g.refCols[i]);
    if (c && rc && !fkTypesMatch(c.type, rc.type)) return `${g.table}.${c.name} is ${c.type} but ${g.refTable}.${rc.name} is ${rc.type}`;
  }
  return null;
}
// ALTER COLUMN ... TYPE: how to convert what's there, or NULL when PostgreSQL can't (uuid -> bigint, say).
const NUM = ["int", "smallint", "bigint", "decimal", "real", "float"], TIME = ["date", "timestamp", "timestamptz"], STR = ["varchar", "char", "text"];
function castUsing(col, from, to) {
  const c = qi(col), T = sqlType(to);
  if (isCustom(from) || isCustom(to)) return { expr: c + "::" + T, check: true }; // can't know: try a plain cast
  if ((from === "json" || from === "jsonb") && (to === "json" || to === "jsonb")) return { expr: c + "::" + T };
  if (from === "time" && to === "interval") return { expr: c + "::" + T };
  if ((from === "timestamp" || from === "timestamptz") && to === "time") return { expr: c + "::" + T };
  if (STR.includes(to) || STR.includes(from)) return { expr: c + "::" + T };
  if (NUM.includes(from) && NUM.includes(to)) return { expr: c + "::" + T };
  if (TIME.includes(from) && TIME.includes(to)) return { expr: c + "::" + T };
  if (from === "boolean" && (to === "int" || to === "bigint")) return { expr: c + "::int::" + T };
  if ((from === "int" || from === "bigint") && to === "boolean") return { expr: c + "::int::boolean" };
  return { expr: "NULL", lost: true };
}
const createTable = (t, uniqueCols) => {
  const lines = t.cols.map((c) => "  " + qi(c.name) + " " + sqlType(c.type) + (c.pk || c.notnull ? " NOT NULL" : ""));
  const keys = t.cols.filter((c) => c.pk).map((c) => qi(c.name));
  if (keys.length) lines.push("  PRIMARY KEY (" + keys.join(", ") + ")");
  for (const u of uniqueCols || []) lines.push("  UNIQUE (" + u.map(qi).join(", ") + ")");
  return "CREATE TABLE " + qi(t.name) + " (\n" + lines.join(",\n") + "\n);";
};
const addFkSql = (g) => `ALTER TABLE ${qi(g.table)} ADD CONSTRAINT ${qi(g.name)} FOREIGN KEY (${g.cols.map(qi).join(", ")}) REFERENCES ${qi(g.refTable)}(${g.refCols.map(qi).join(", ")});`;
const commentSql = (t) => [
  ...(t.note ? ["COMMENT ON TABLE " + qi(t.name) + " IS " + sqlStr(t.note) + ";"] : []),
  ...t.cols.filter((c) => c.note).map((c) => "COMMENT ON COLUMN " + qi(t.name) + "." + qi(c.name) + " IS " + sqlStr(c.note) + ";"),
];

// A canvas's tables as SQL tables: its own columns, plus what hand-drawn links stand for (a foreign key column for
// 1:N / N:1 / 1:1, a table in between for N:M).
function sqlTables(st) {
  const tables = tablesOf(st).map((t) => ({ ...t, cols: t.cols.map((c) => ({ ...c })), uniqueSets: [] }));
  const byId = {}; tablesInOrder(st).forEach(([eid], i) => { byId[eid] = tables[i]; });
  const keysOf = (t) => { const k = t.cols.filter((c) => c.pk); return k.length ? k : [{ name: "id", type: "int" }]; };
  const hasFk = (child, parent) => child.cols.some((c) => c.ref && c.ref.table === parent.name);
  const extra = [];
  for (const l of Object.values(st.links || {})) {
    const A = byId[l.from], B = byId[l.to]; if (!A || !B) continue;
    const kind = KINDS.includes(l.kind) ? l.kind : "1:N";
    if (kind === "N:M") {
      const ka = keysOf(A), kb = keysOf(B);
      extra.push({ name: ident(A.name) + "_" + ident(B.name), cols: [
        ...ka.map((k) => ({ name: ident(A.name) + "_" + ident(k.name), type: k.type, pk: true, ref: { table: A.name, col: k.name } })),
        ...kb.map((k) => ({ name: ident(B.name) + "_" + ident(k.name), type: k.type, pk: true, ref: { table: B.name, col: k.name } })) ], uniqueSets: [] });
      continue;
    }
    const child = kind === "N:1" ? A : B, parent = kind === "N:1" ? B : A;
    if (hasFk(child, parent)) continue; // a hand-made foreign key already says it
    const keys = keysOf(parent), names = keys.map((k) => ident(parent.name) + "_" + ident(k.name));
    keys.forEach((k, i) => { if (!child.cols.some((c) => c.name === names[i])) child.cols.push({ name: names[i], type: k.type, ref: { table: parent.name, col: k.name } }); });
    if (kind === "1:1") child.uniqueSets.push(names);
  }
  return tables.concat(extra);
}

// Export SQL: every table first, then the foreign keys, so the order of tables never matters (pg_dump does the same).
function buildSql(st) {
  const tables = sqlTables(st);
  if (!tables.length) return "-- Add a table first";
  const { groups, uniques } = fkGroups(tables);
  const out = ["-- " + tables.length + " table" + (tables.length === 1 ? "" : "s") + ", for PostgreSQL. Foreign keys are added after all the tables exist."];
  if (tables.some((t) => t.cols.some((c) => c.type === "geography"))) out.push("CREATE EXTENSION IF NOT EXISTS postgis; -- for geography columns (on Supabase: Database -> Extensions -> postgis)");
  for (const t of tables) {
    const uq = [...(t.uniqueSets || []), ...[...uniques.values()].filter((u) => u.table === t.name).map((u) => u.cols)];
    const seen = new Set(), uqs = uq.filter((u) => { const k = u.join(","); if (seen.has(k)) return false; seen.add(k); return true; });
    out.push(createTable(t, uqs));
  }
  const comments = tables.flatMap(commentSql);
  if (comments.length) out.push(comments.join("\n"));
  const fkLines = groups.map((g) => { const p = fkProblem(tables, g); return p ? "-- left out: " + p + " (PostgreSQL needs matching types; fix the types on the canvas)\n-- " + addFkSql(g) : addFkSql(g); });
  if (fkLines.length) out.push(fkLines.join("\n"));
  return out.join("\n\n") + "\n";
}

// Migration SQL (PostgreSQL) that turns schema `a` into schema `b` (lists of tables, as tablesOf returns), plus a
// plain-language list of the changes. Tables and columns are matched by name, so a rename shows as removed + added.
// Order: foreign keys that are in the way go first (any that touch a removed or changed table/column, or a changed
// key), then keys, tables and columns change, then keys and foreign keys are added back, and removed tables go last.
function migrationSql(a, b, labels = {}) {
  const A = Object.fromEntries(a.map((t) => [t.name, t])), B = Object.fromEntries(b.map((t) => [t.name, t]));
  const changes = [];
  const nn = (c) => !!(c.pk || c.notnull || SERIAL[c.type]); // serial columns are always NOT NULL
  const keysOf = (t) => t.cols.filter((c) => c.pk).map((c) => c.name);
  const removedT = new Set(a.filter((t) => !B[t.name]).map((t) => t.name));
  const keyChanged = new Set(b.filter((t) => A[t.name] && keysOf(A[t.name]).join(",") !== keysOf(t).join(",")).map((t) => t.name));
  const touchedCol = new Set(); // "table.col" removed or with a new type
  for (const tb of b) { const ta = A[tb.name]; if (!ta) continue;
    for (const o of ta.cols) { const c = tb.cols.find((x) => x.name === o.name); if (!c || c.type !== o.type) touchedCol.add(tb.name + "." + o.name); } }
  const fa = fkGroups(a), fb = fkGroups(b);
  // foreign keys between mismatched types were left out of the SQL, so they don't exist to drop or keep
  const aReal = fa.groups.filter((g) => !fkProblem(a, g));
  const bSigs = new Set(fb.groups.map((g) => g.sig)), aSigs = new Set(aReal.map((g) => g.sig));
  const inTheWay = (g) => removedT.has(g.table) || removedT.has(g.refTable) || keyChanged.has(g.refTable) || keyChanged.has(g.table)
    || g.cols.some((c) => touchedCol.has(g.table + "." + c)) || g.refCols.some((c) => touchedCol.has(g.refTable + "." + c));
  const dropFks = aReal.filter((g) => !bSigs.has(g.sig) || inTheWay(g));
  const dropped = new Set(dropFks.map((g) => g.sig));
  const addFks = fb.groups.filter((g) => !aSigs.has(g.sig) || dropped.has(g.sig));
  const dropU = [...fa.uniques.entries()].filter(([k, u]) => !fb.uniques.has(k) || removedT.has(u.table) || keyChanged.has(u.table) || u.cols.some((c) => touchedCol.has(u.table + "." + c))).map(([, u]) => u);
  const droppedU = new Set(dropU.map((u) => u.name));
  const addU = [...fb.uniques.entries()].filter(([k, u]) => (!fa.uniques.has(k) || droppedU.has(u.name)) && !removedT.has(u.table)).map(([, u]) => u);
  const s = { dropFk: dropFks.filter((g) => !removedT.has(g.table)).map((g) => `ALTER TABLE ${qi(g.table)} DROP CONSTRAINT ${qi(g.name)};`),
    dropU: dropU.filter((u) => !removedT.has(u.table)).map((u) => `ALTER TABLE ${qi(u.table)} DROP CONSTRAINT ${qi(u.name)};`),
    dropPk: [], create: [], columns: [], addPk: [], addU: [], addFk: [], comments: [], drop: [] };
  // removed tables: their own foreign keys go first too, so they can be dropped in any order
  for (const g of dropFks) if (removedT.has(g.table)) s.dropFk.push(`ALTER TABLE ${qi(g.table)} DROP CONSTRAINT ${qi(g.name)};`);
  for (const t of b) if (!A[t.name]) {
    changes.push({ kind: "add", text: `New table ${t.name} (${t.cols.length} column${t.cols.length === 1 ? "" : "s"})` });
    s.create.push(createTable(t));
    s.comments.push(...commentSql(t));
  }
  for (const t of a) if (!B[t.name]) { changes.push({ kind: "remove", text: `Removed table ${t.name}` }); s.drop.push("DROP TABLE " + qi(t.name) + ";"); }
  for (const tb of b) {
    const ta = A[tb.name]; if (!ta) continue;
    const T = qi(tb.name);
    const CA = Object.fromEntries(ta.cols.map((c) => [c.name, c])), CB = Object.fromEntries(tb.cols.map((c) => [c.name, c]));
    const ka = keysOf(ta), kb = keysOf(tb);
    if (keyChanged.has(tb.name)) {
      changes.push({ kind: "change", text: `${tb.name}: primary key ${ka.length ? "(" + ka.join(", ") + ")" : "none"} → ${kb.length ? "(" + kb.join(", ") + ")" : "none"}` });
      if (ka.length) s.dropPk.push(`ALTER TABLE ${T} DROP CONSTRAINT ${qi(pgName(tb.name, [], "pkey"))};`);
      if (kb.length) s.addPk.push(`ALTER TABLE ${T} ADD PRIMARY KEY (${kb.map(qi).join(", ")});`);
    }
    if ((ta.note || "") !== (tb.note || "")) s.comments.push("COMMENT ON TABLE " + T + " IS " + (tb.note ? sqlStr(tb.note) : "NULL") + ";");
    for (const c of tb.cols) {
      const o = CA[c.name];
      if (!o) {
        changes.push({ kind: "add", text: `${tb.name}: new column ${c.name} ${c.type}${nn(c) ? " (not null)" : ""}` });
        s.columns.push(`ALTER TABLE ${T} ADD COLUMN ${qi(c.name)} ${sqlType(c.type)}${nn(c) ? " NOT NULL" : ""};` + (nn(c) ? " -- existing rows need a value: add a DEFAULT, or fill it in first" : ""));
        if (c.note) s.comments.push("COMMENT ON COLUMN " + T + "." + qi(c.name) + " IS " + sqlStr(c.note) + ";");
        continue;
      }
      if (o.type !== c.type) {
        changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${o.type} → ${c.type}` });
        // serial/bigserial only exist when a column is made: an existing column becomes an identity column instead
        const from = SERIAL[o.type] || o.type, to = SERIAL[c.type] || c.type;
        if (SERIAL[o.type] && !SERIAL[c.type]) s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} DROP DEFAULT; -- no longer auto-increment`);
        if (from !== to) {
          const cv = castUsing(c.name, from, to);
          if (cv.lost) changes.push({ kind: "remove", text: `${tb.name}.${c.name}: ${o.type} can't be converted to ${c.type}; its values will be emptied` });
          s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} TYPE ${sqlType(to)} USING ${cv.expr};` + (cv.lost ? ` -- PostgreSQL can't turn ${o.type} into ${c.type}: existing values are emptied. Write your own USING … to keep them.` : cv.check ? " -- check this conversion: Comodel can't tell whether these types convert" : ""));
        }
        if (SERIAL[c.type] && !SERIAL[o.type]) {
          if (!nn(o)) s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} SET NOT NULL;`);
          s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} ADD GENERATED BY DEFAULT AS IDENTITY; -- auto-increment (the modern form of ${c.type})`);
        }
      }
      if (nn(o) !== nn(c) && !(c.pk && !o.pk) && !(SERIAL[c.type] && !SERIAL[o.type])) { // the key / identity make it NOT NULL anyway
        changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${nn(c) ? "now required (not null)" : "can now be empty"}` });
        s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} ${nn(c) ? "SET" : "DROP"} NOT NULL;`);
      }
      const ra = o.ref ? o.ref.table + "." + o.ref.col : "", rb = c.ref ? c.ref.table + "." + c.ref.col : "";
      if (ra !== rb) changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${rb ? (ra ? "now points to " + rb : "new foreign key → " + rb) : "no longer points to " + ra}` });
      if ((o.note || "") !== (c.note || "")) s.comments.push("COMMENT ON COLUMN " + T + "." + qi(c.name) + " IS " + (c.note ? sqlStr(c.note) : "NULL") + ";");
    }
    for (const o of ta.cols) if (!CB[o.name]) {
      changes.push({ kind: "remove", text: `${tb.name}: removed column ${o.name}` });
      s.columns.push(`ALTER TABLE ${T} DROP COLUMN ${qi(o.name)};`);
    }
  }
  s.addU = addU.map((u) => `ALTER TABLE ${qi(u.table)} ADD CONSTRAINT ${qi(u.name)} UNIQUE (${u.cols.map(qi).join(", ")});`);
  s.addFk = addFks.map((g) => { const p = fkProblem(b, g); return p ? "-- left out: " + p + " (PostgreSQL needs matching types; fix the types on the canvas)\n-- " + addFkSql(g) : addFkSql(g); });
  const noteOnly = !changes.length && s.comments.length;
  if (!changes.length && !noteOnly) return { sql: "-- No changes.\n", changes };
  if (noteOnly) changes.push({ kind: "change", text: "Notes changed" });
  const head = [`-- Migration: "${labels.from || "before"}" → "${labels.to || "after"}" (PostgreSQL)`, "-- Review it before running it, and back up your data first."];
  if (changes.some((c) => /^New table/.test(c.text)) && changes.some((c) => /^Removed table/.test(c.text)))
    head.push("-- A renamed table shows up as removed + new. If you renamed one, use  ALTER TABLE old_name RENAME TO new_name;  instead.");
  const needsPostgis = b.some((t) => t.cols.some((c) => c.type === "geography")) && !a.some((t) => t.cols.some((c) => c.type === "geography"));
  const part = (title, list) => (list.length ? ["", "-- " + title, ...list] : []);
  const sql = [...head,
    ...(needsPostgis ? ["", "CREATE EXTENSION IF NOT EXISTS postgis; -- for geography columns (on Supabase: Database -> Extensions -> postgis)"] : []),
    ...part("Foreign keys in the way of the changes (added back below if they still exist)", s.dropFk),
    ...part("Unique constraints no longer needed", s.dropU), ...part("Primary keys that change", s.dropPk),
    ...part("New tables", s.create), ...part("Columns", s.columns), ...part("Primary keys", s.addPk),
    ...part("Unique constraints (foreign keys need them on the columns they point at)", s.addU),
    ...part("Foreign keys", s.addFk), ...part("Notes", s.comments), ...part("Removed tables", s.drop)].join("\n") + "\n";
  return { sql, changes };
}

// A canvas as a list of tables (the shape parseCode returns), straight from the canvas, for exporting.
function tablesOf(st) {
  return tablesInOrder(st).map(([eid, e]) => ({ name: e.name || "table", note: String(e.note || "").trim() || undefined, cols: attrsOf(st, eid).map(([, a]) => {
    const r = a.fk && a.ref && st.attrs[a.ref];
    return { name: a.name || "column", type: isType(a.type) ? normType(a.type) : "varchar", pk: !!a.pk, notnull: !!a.notnull && !a.pk, note: String(a.note || "").trim() || undefined, ref: r && st.entities[r.entity] ? { table: st.entities[r.entity].name, col: r.name } : null };
  }) }));
}

return { TYPES, TYPE_GROUPS, TYPE_HINTS, isType, normType, isCustom, fkType, IDENT, schemaToCode, parseCode, planCode, checkRefs, buildSql, tablesOf, migrationSql };
});
