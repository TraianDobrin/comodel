// Comodel's schema code, SQL and "apply code": used by the server (MCP endpoint) and in the browser (import/export).
// Same rules as the Code panel and the SQL button in public/index.html; keep the two in step.
//
//   enum status (todo, doing, done)
//   table_name {
//     column type [pk] [not null] [unique] [default value] [> other_table.column [on delete cascade]]
//     [unique] index [name] (column, column)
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

// What happens to rows pointing at a row that's deleted (ON DELETE). "" = PostgreSQL's default (no action).
const ON_DELETE = ["cascade", "set null", "restrict", "no action", "set default"];
const normDelete = (v) => { const x = String(v || "").toLowerCase().replace(/[\s_]+/g, " ").trim(); return ON_DELETE.includes(x) ? x : ""; };
// A column's default, as typed (one line, at most 200 characters).
const cleanDefault = (v) => String(v == null ? "" : v).replace(/[\r\n]+/g, " ").trim().slice(0, 200);
const cleanValues = (vals) => { const out = []; for (const v of Array.isArray(vals) ? vals : []) { const x = String(v == null ? "" : v).replace(/[\r\n]+/g, " ").trim().slice(0, 63); if (x && !out.includes(x)) out.push(x); } return out.slice(0, 100); };
// One default expression starting at s[i]: 'text', (…), word or word(…), each with an optional ::type.
// Returns [text, next index] or null.
function readExpr(s, i) {
  const start = i;
  const paren = () => { let depth = 0, q = false; for (; i < s.length; i++) { const ch = s[i];
    if (q) { if (ch === "'") { if (s[i + 1] === "'") i++; else q = false; } continue; }
    if (ch === "'") { q = true; continue; }
    if (ch === "(") depth++; else if (ch === ")" && --depth === 0) { i++; return true; } } return false; };
  if (s[i] === "'") { i++; let ok = false; for (; i < s.length; i++) if (s[i] === "'") { if (s[i + 1] === "'") { i++; continue; } i++; ok = true; break; } if (!ok) return null; }
  else if (s[i] === "(") { if (!paren()) return null; }
  else { const m = /^[^\s()'>,]+/.exec(s.slice(i)); if (!m) return null; i += m[0].length; if (s[i] === "(" && !paren()) return null; }
  const cast = /^::[A-Za-z_][A-Za-z0-9_]*(\[\])?/.exec(s.slice(i)); if (cast) i += cast[0].length;
  return [s.slice(start, i), i];
}
// A default as it's written in Comodel code: as it is when it reads back the same, otherwise in quotes.
const codeDefault = (v) => { const r = readExpr(v, 0); return r && r[1] === v.length ? v : "'" + v.replace(/'/g, "''") + "'"; };
const codeValue = (v) => (/^[A-Za-z0-9_]+$/.test(v) ? v : "'" + v.replace(/'/g, "''") + "'");
// "a, 'b c', d" -> ["a", "b c", "d"]
function splitValues(text) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < text.length; i++) { const ch = text[i];
    if (q) { if (ch === "'") { if (text[i + 1] === "'") { cur += "'"; i++; } else q = false; } else cur += ch; continue; }
    if (ch === "'") { q = true; continue; }
    if (ch === ",") { out.push(cur.trim()); cur = ""; continue; }
    cur += ch; }
  if (q) throw new Error("a value's quote isn't closed");
  out.push(cur.trim());
  return out.filter((v) => v !== "");
}

const attrsOf = (st, eid) => Object.entries(st.attrs || {}).filter(([, a]) => a.entity === eid).sort((a, b) => (a[1].order || 0) - (b[1].order || 0));
const tablesInOrder = (st) => Object.entries(st.entities || {}).sort((a, b) => (a[1].created || 0) - (b[1].created || 0));

// Names on the canvas that exports write differently: not letters, digits and _ ("icon-path" -> icon_path), or the
// same name twice in a table (-> name_2). Never silent: every export says so in a comment, and the canvas marks them.
function renamedNames(st) {
  const cn = canvasNames(st), out = [];
  for (const [eid, e] of tablesInOrder(st)) {
    if ((e.name || "table") !== cn.table[eid]) out.push({ kind: "table", id: eid, from: e.name || "", to: cn.table[eid], label: e.name || "(no name)" });
    for (const [aid, a] of attrsOf(st, eid)) if ((a.name || "column") !== cn.col[aid]) out.push({ kind: "column", id: aid, from: a.name || "", to: cn.col[aid], label: cn.table[eid] + "." + (a.name || "(no name)") });
  }
  return out;
}
const renamedNote = (st, mark) => { const r = renamedNames(st); return r.length ? mark + " Names changed to work in SQL (rename them on the canvas to match): " + r.map((x) => (x.label + " → " + x.to).replace(/[\r\n]+/g, " ")).join(", ") + "\n" : ""; };
function schemaToCode(st) { const code = tablesToCode(tablesOf(st)); return code ? renamedNote(st, "//") + code : code; }
function tablesToCode(tables) {
  const out = [];
  for (const e of tables.enums || []) out.push("enum " + e.name + " (" + e.values.map(codeValue).join(", ") + ")");
  if (out.length) out.push("");
  for (const t of tables) {
    out.push(t.name + " {");
    for (const c of t.cols) {
      let line = "  " + c.name + " " + c.type;
      if (c.pk) line += " pk"; else if (c.notnull) line += " not null";
      if (c.unique && !c.pk) line += " unique";
      if (c.default) line += " default " + codeDefault(c.default);
      if (c.ref) line += " > " + c.ref.table + "." + c.ref.col + (c.onDelete ? " on delete " + c.onDelete : "");
      out.push(line);
    }
    for (const ix of t.indexes || []) out.push("  " + (ix.unique ? "unique " : "") + "index " + (ix.name ? ix.name + " " : "") + "(" + ix.cols.join(", ") + ")");
    out.push("}", "");
  }
  return out.length ? out.join("\n").trimEnd() + "\n" : "";
}

// Returns [{ name, line, cols: [{ name, type, pk, notnull, unique, default, ref: {table, col} | null, onDelete, line }],
// indexes: [{ name, cols, unique }] }] with .enums = [{ name, values }], or throws "Line N: ..."
// opts.refs === false: check only the code itself, not that foreign keys point at tables in it (for merging).
// opts.fixNames: names that aren't letters, digits and _ (icon-path, 1st) are fixed (icon_path, _1st) and listed in
// .notes, as SQL and DBML imports do; otherwise they're an error that says how to fix them.
const asIdent = (s) => { const v = String(s || "").replace(/[^A-Za-z0-9_]/g, "_") || "x"; return /^[0-9]/.test(v) ? "_" + v : v; };
// Names -> valid and unique ones, in the same order. Names that are already valid keep theirs; the others are fixed
// (icon-path -> icon_path), and get _2, _3… when that's taken (icon-path next to icon_path -> icon_path_2).
function uniqueNames(raws) {
  const out = new Array(raws.length), taken = new Set();
  raws.forEach((r, i) => { if (IDENT.test(r || "") && !taken.has(r)) { out[i] = r; taken.add(r); } });
  raws.forEach((r, i) => { if (out[i]) return; const base = asIdent(r || "x"); let n = base, k = 2; while (taken.has(n)) n = base + "_" + k++; out[i] = n; taken.add(n); });
  return out;
}
// The names a canvas's tables and columns are written with (valid and unique, even if someone typed "icon-path").
function canvasNames(st) {
  const ents = tablesInOrder(st), table = {}, col = {};
  uniqueNames(ents.map(([, e]) => e.name || "table")).forEach((n, i) => { table[ents[i][0]] = n; });
  for (const [eid] of ents) { const as = attrsOf(st, eid); uniqueNames(as.map(([, a]) => a.name || "column")).forEach((n, i) => { col[as[i][0]] = n; }); }
  return { table, col };
}
// a // or # comment, but not inside 'quotes' (a default like 'a#b' stays whole)
function stripComment(raw) { let q = false; for (let i = 0; i < raw.length; i++) { const ch = raw[i]; if (ch === "'") q = !q; else if (!q && (ch === "#" || (ch === "/" && raw[i + 1] === "/"))) return raw.slice(0, i); } return raw; }
function parseCode(text, opts = {}) {
  const tables = [], seen = new Set(), enums = [], notes = [];
  let cur = null;
  String(text || "").split("\n").forEach((raw, i) => {
    const n = i + 1, line = stripComment(raw).trim();
    if (!line) return;
    const fail = (m) => { throw new Error("Line " + n + ": " + m); };
    // later: a table or column name, fixed once every name is known (with fixNames)
    const named = (name, what, later) => {
      if (IDENT.test(name)) return name;
      const fixed = asIdent(name);
      if (!opts.fixNames) fail("\"" + name + "\" isn't a valid " + what + " name: use letters, digits and _ only, like " + fixed + ".");
      if (later) return name;
      notes.push({ from: name, to: fixed, line: n });
      return fixed;
    };
    if (line === "}") { if (!cur) fail("there's a } without a table before it."); cur = null; return; }
    const open = line.match(/^([^\s{]+)\s*\{\s*$/);
    if (open) {
      if (cur) fail("table \"" + cur.name + "\" isn't closed with } before \"" + open[1] + "\" starts.");
      const tn = named(open[1], "table", true);
      if (seen.has(tn)) fail("there are two tables called \"" + tn + "\".");
      seen.add(tn); cur = { name: tn, line: n, cols: [], indexes: [] }; tables.push(cur); return;
    }
    const en = !cur && line.match(/^enum\s+(\S+)\s*\((.*)\)\s*$/i);
    if (en) {
      en[1] = named(en[1], "enum");
      if (enums.some((e) => e.name === en[1])) fail("there are two enums called \"" + en[1] + "\".");
      let values; try { values = splitValues(en[2]); } catch (e) { fail(e.message + "."); }
      if (!values.length) fail("enum \"" + en[1] + "\" needs at least one value, like  enum status (todo, done).");
      if (new Set(values).size !== values.length) fail("enum \"" + en[1] + "\" has the same value twice.");
      enums.push({ name: en[1], values: cleanValues(values) }); return;
    }
    if (!cur) fail("expected a table like  users {  (or an enum like  enum status (todo, done)) but found \"" + line + "\".");
    const ix = line.match(/^(unique\s+)?index(?:\s+([^\s(]+))?\s*\(([^)]*)\)\s*$/i);
    if (ix) {
      const cols = ix[3].split(",").map((x) => x.trim()).filter(Boolean).map((x) => named(x, "column", true));
      if (ix[2]) ix[2] = named(ix[2], "index");
      if (!cols.length) fail("an index needs at least one column, like  index (user_id, created_at).");
      cur.indexes.push({ name: ix[2] || undefined, cols, unique: !!ix[1], line: n }); return;
    }
    const m = line.match(/^(\S+)\s+(\S+)(.*)$/);
    if (!m) fail("expected  name type [pk] [not null] [unique] [default value] [> table.column]  but found \"" + line + "\".");
    const [, rawName, type, rest] = m;
    const name = named(rawName, "column", true);
    const col = { name, type: normType(type), pk: false, notnull: false, ref: null, line: n };
    let nul = false;
    for (let j = 0; j < rest.length;) {
      if (/\s/.test(rest[j])) { j++; continue; }
      const r = rest.slice(j); let k;
      if ((k = /^pk\b/i.exec(r))) col.pk = true;
      else if ((k = /^(not\s+null|notnull|nn)\b/i.exec(r))) col.notnull = true;
      else if ((k = /^null\b/i.exec(r))) nul = true;
      else if ((k = /^unique\b/i.exec(r))) col.unique = true;
      else if ((k = /^default\s+/i.exec(r))) {
        const e = readExpr(rest, j + k[0].length);
        if (!e) fail("couldn't read the default of \"" + name + "\". Write text in 'quotes', or a number, true/false, or a function like now().");
        col.default = cleanDefault(e[0]); j = e[1]; continue;
      }
      else if ((k = /^>\s*([^\s.>]+)\.([^\s.>]+)/.exec(r))) col.ref = { table: named(k[1], "table", true), col: named(k[2], "column", true) };
      else if ((k = /^on\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)\b/i.exec(r))) {
        if (!col.ref) fail("\"on delete\" goes after the foreign key, like  > users.id on delete cascade.");
        col.onDelete = normDelete(k[1]);
      }
      else fail("expected  name type [pk] [not null] [unique] [default value] [> table.column [on delete cascade]]  but found \"" + line + "\".");
      j += k[0].length;
    }
    if (col.pk && nul) fail("\"" + name + "\" is a key column, so it can't be null.");
    if (col.pk) col.notnull = false;
    if (!isType(type)) fail("\"" + type + "\" isn't a type. Use one of: " + TYPES.join(", ") + ", or a custom one written as one word like citext, varchar(100), text[] or an enum's name.");
    if (cur.cols.some((c) => c.name === name)) fail("table \"" + cur.name + "\" has two columns called \"" + name + "\".");
    cur.cols.push(col);
  });
  if (cur) throw new Error("Line " + cur.line + ": table \"" + cur.name + "\" is missing its closing }.");
  if (opts.fixNames) { // fix table and column names, keeping valid ones, and point references and indexes at the new names
    const tMap = {}, cMap = {};
    uniqueNames(tables.map((t) => t.name)).forEach((fin, i) => { const t = tables[i]; if (fin !== t.name) notes.push({ from: t.name, to: fin, line: t.line }); tMap[t.name] = fin; t.name = fin; });
    for (const t of tables) {
      cMap[t.name] = {};
      uniqueNames(t.cols.map((c) => c.name)).forEach((fin, i) => { const c = t.cols[i]; if (fin !== c.name) notes.push({ from: c.name, to: fin, line: c.line }); cMap[t.name][c.name] = fin; c.name = fin; });
    }
    for (const t of tables) {
      for (const c of t.cols) if (c.ref) { const rt = tMap[c.ref.table] || asIdent(c.ref.table); c.ref = { table: rt, col: (cMap[rt] || {})[c.ref.col] || asIdent(c.ref.col) }; }
      for (const ix of t.indexes) ix.cols = ix.cols.map((cn) => cMap[t.name][cn] || asIdent(cn));
    }
  }
  for (const t of tables) for (const ix of t.indexes) for (const cn of ix.cols) if (!t.cols.some((c) => c.name === cn)) throw new Error("Line " + ix.line + ": table \"" + t.name + "\" has no column \"" + cn + "\" for its index.");
  tables.enums = enums;
  tables.notes = notes.sort((a, b) => a.line - b.line).map((x) => "Line " + x.line + ": \"" + x.from + "\" became " + x.to + (asIdent(x.from) === x.to ? " (names use letters, digits and _)." : " (" + asIdent(x.from) + " was taken)."));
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
// Roughly how tall a new table is on the canvas (header, key bar, rows, the "→ target" line under foreign keys,
// details and index lines), so tables added in a column don't land on top of each other.
const tableHeight = (t) => 96 + t.cols.reduce((h, c) => h + 27 + (c.ref ? 22 : 0) + (c.default || c.unique || c.onDelete ? 16 : 0), 0) + 20 * (t.indexes || []).length;
function planCode(st, tables, opts = {}) {
  const ops = []; let added = 0, changed = 0, removed = 0;
  const newT = new Set();
  const attrs = { ...st.attrs };
  const cn = canvasNames(st);
  const byName = {}; for (const [eid, nm] of Object.entries(cn.table)) byName[nm] = eid;
  const eidOf = {}, aidOf = {};
  let nx = 0, ny = 40, created = Date.now();
  for (const t of tables) {
    eidOf[t.name] = byName[t.name] || null;
    const existing = eidOf[t.name] ? Object.fromEntries(attrsOf(st, eidOf[t.name]).map(([aid]) => [cn.col[aid], aid])) : {};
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
      newT.add(t.name);
      ny = snap(ny + tableHeight(t) + 60); added++;
    }
    for (const c of t.cols) if (!aidOf[t.name + "." + c.name]) aidOf[t.name + "." + c.name] = uid() + "n";
  }
  // a foreign key's target: a column in the code, or (merge) a column of a table already on the canvas
  const refAid = (table, col) => {
    if (aidOf[table + "." + col]) return aidOf[table + "." + col];
    const eid = byName[table];
    const hit = eid && attrsOf(st, eid).find(([aid]) => cn.col[aid] === col);
    return hit ? hit[0] : "";
  };
  for (const t of tables) {
    const eid = eidOf[t.name];
    if (!newT.has(t.name) && st.entities[eid] && st.entities[eid].name !== t.name) { ops.push({ action: "patch", col: "entities", id: eid, data: { name: t.name } }); changed++; }
    const before = attrsOf(st, eid).map(([aid]) => aid);
    const orderChanged = t.cols.some((c, i) => before[i] !== aidOf[t.name + "." + c.name]) || before.length !== t.cols.length;
    t.cols.forEach((c, order) => {
      const aid = aidOf[t.name + "." + c.name];
      const want = { entity: eid, name: c.name, type: c.type, pk: c.pk, notnull: c.notnull, order, fk: !!c.ref, ref: c.ref ? refAid(c.ref.table, c.ref.col) : "",
        unique: !!c.unique && !c.pk, default: cleanDefault(c.default), onDelete: c.ref ? normDelete(c.onDelete) : "" };
      const have = attrs[aid];
      if (!have) { ops.push({ action: "set", col: "attrs", id: aid, data: want }); added++; return; }
      const diff = {};
      if (have.name !== want.name) diff.name = want.name; // e.g. "icon-path" on the canvas, icon_path in the code
      if (have.type !== want.type) diff.type = want.type;
      if (!!have.pk !== want.pk) diff.pk = want.pk;
      if (!!have.notnull !== want.notnull) diff.notnull = want.notnull;
      if (!!have.fk !== want.fk || (want.fk && have.ref !== want.ref)) { diff.fk = want.fk; diff.ref = want.ref; }
      if (!!have.unique !== want.unique) diff.unique = want.unique;
      if ((have.default || "") !== want.default) diff.default = want.default;
      if ((have.onDelete || "") !== want.onDelete) diff.onDelete = want.onDelete;
      if (orderChanged && have.order !== order) diff.order = order;
      if (Object.keys(diff).length) { ops.push({ action: "patch", col: "attrs", id: aid, data: diff }); if (Object.keys(diff).some((k) => k !== "order")) changed++; }
    });
    const keep = new Set(t.cols.map((c) => aidOf[t.name + "." + c.name]));
    for (const [aid] of attrsOf(st, eid)) if (!keep.has(aid)) { ops.push({ action: "delete", col: "attrs", id: aid }); removed++; }
    // indexes: kept on the table, by column id (so renaming a column keeps its index)
    const wantIx = (t.indexes || []).map((ix) => ({ name: ix.name || "", unique: !!ix.unique, cols: ix.cols.map((cn) => aidOf[t.name + "." + cn]).filter(Boolean) })).filter((ix) => ix.cols.length);
    const haveIx = (st.entities[eid] && st.entities[eid].indexes) || [];
    if (JSON.stringify(haveIx) !== JSON.stringify(wantIx) && (wantIx.length || haveIx.length)) {
      ops.push({ action: "patch", col: "entities", id: eid, data: { indexes: wantIx } });
      if (!newT.has(t.name)) changed++;
    }
  }
  // enum types, matched by name
  const wantE = tables.enums || [], haveE = {};
  for (const [id, e] of Object.entries(st.enums || {})) if (e && e.name) haveE[e.name] = id;
  for (const e of wantE) {
    const id = haveE[e.name];
    if (!id) { ops.push({ action: "set", col: "enums", id: uid(), data: { name: e.name, values: cleanValues(e.values) } }); added++; }
    else if (JSON.stringify(cleanValues(st.enums[id].values)) !== JSON.stringify(cleanValues(e.values))) { ops.push({ action: "patch", col: "enums", id, data: { values: cleanValues(e.values) } }); changed++; }
  }
  if (!opts.keepOthers) for (const [name, id] of Object.entries(haveE)) if (!wantE.some((e) => e.name === name)) { ops.push({ action: "delete", col: "enums", id }); removed++; }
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
  const cn = canvasNames(st);
  const names = {}; for (const nm of Object.values(cn.table)) names[nm] = (names[nm] || 0) + 1;
  const byName = {}; for (const [eid, nm] of Object.entries(cn.table)) byName[nm] = eid;
  for (const t of tables) for (const c of t.cols) if (c.ref) {
    const inCode = tables.find((x) => x.name === c.ref.table);
    if (inCode) { if (!inCode.cols.some((x) => x.name === c.ref.col)) throw new Error("Line " + c.line + ": table \"" + c.ref.table + "\" has no column \"" + c.ref.col + "\"."); continue; }
    if (!names[c.ref.table]) throw new Error("Line " + c.line + ": \"" + c.ref.table + "\" isn't a table in the code or on the canvas.");
    if (names[c.ref.table] > 1) throw new Error("Line " + c.line + ": the canvas has several tables called \"" + c.ref.table + "\"; rename them first.");
    if (!attrsOf(st, byName[c.ref.table]).some(([aid]) => cn.col[aid] === c.ref.col)) throw new Error("Line " + c.line + ": table \"" + c.ref.table + "\" on the canvas has no column \"" + c.ref.col + "\".");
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
// A default in SQL. Written as an expression only when it clearly is one (a number, 'text', true/false/null, a
// keyword like CURRENT_TIMESTAMP, a function call like now(), something in (brackets), or any of those ::cast) and
// nothing in it could end the statement; anything else is written as text in quotes. So a default typed by someone
// else on a shared canvas can never add its own SQL to your export.
function safeExpr(s) {
  let q = false, depth = 0;
  for (let i = 0; i < s.length; i++) { const ch = s[i];
    if (q) { if (ch === "'") { if (s[i + 1] === "'") i++; else q = false; } continue; }
    if (ch === "'") { q = true; continue; }
    if (ch === ";" || ch === "\\" || ch === '"' || ch === "$" || (ch === "-" && s[i + 1] === "-") || (ch === "/" && s[i + 1] === "*")) return false;
    if (ch === "(") depth++; else if (ch === ")" && --depth < 0) return false; }
  return !q && depth === 0;
}
function sqlDefault(v) {
  const s = cleanDefault(v);
  if (!s) return "";
  const cast = String.raw`(::[A-Za-z_][A-Za-z0-9_]*(\[\])?)?`;
  if (safeExpr(s) && (/^[-+]?\d+(\.\d+)?$/.test(s) || new RegExp("^'(?:[^']|'')*'" + cast + "$").test(s)
    || /^(null|true|false|current_timestamp|current_date|current_time|localtimestamp|localtime|current_user)$/i.test(s)
    || new RegExp("^[A-Za-z_][A-Za-z0-9_.]*\\s*\\(.*\\)" + cast + "$").test(s) || new RegExp("^\\(.*\\)" + cast + "$").test(s))) return s;
  return sqlStr(s);
}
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
        const del = cs.map((c) => normDelete(c.onDelete)).find(Boolean) || "";
        groups.push({ table: t.name, cols: cs.map((c) => c.name), refTable: target, refCols: order, name: pgName(t.name, cs.map((c) => c.name), "fkey"), onDelete: del,
          nullProblem: (del === "set null" && cs.some((c) => c.pk || c.notnull)) });
      }
    }
  }
  const sig = (g) => g.table + "(" + g.cols.join(",") + ")>" + g.refTable + "(" + g.refCols.join(",") + ")" + (g.onDelete ? " " + g.onDelete : "");
  groups.forEach((g) => { g.sig = sig(g); });
  const uniques = new Map();
  for (const g of groups) {
    const keys = byName[g.refTable].cols.filter((x) => x.pk).map((x) => x.name);
    const isKey = keys.length === g.refCols.length && g.refCols.every((r) => keys.includes(r));
    if (!isKey) { const u = { table: g.refTable, cols: g.refCols, name: pgName(g.refTable, g.refCols, "key") }; uniques.set(u.table + "(" + u.cols.join(",") + ")", u); }
  }
  return { groups, uniques };
}
// Every UNIQUE constraint: the ones foreign keys need, plus columns marked unique (a lone key column already is).
function uniquesOf(tables, fk) {
  const all = new Map(fk.uniques);
  for (const t of tables) {
    const keys = t.cols.filter((c) => c.pk).map((c) => c.name);
    for (const c of t.cols) if (c.unique && !(keys.length === 1 && keys[0] === c.name)) all.set(t.name + "(" + c.name + ")", { table: t.name, cols: [c.name], name: pgName(t.name, [c.name], "key") });
  }
  return all;
}
// Indexes of a table as SQL, by name (PostgreSQL's own naming when it has none: tasks_project_id_idx).
function indexesOf(t) {
  const out = [];
  for (const ix of t.indexes || []) {
    const cols = ix.cols.filter((cn) => t.cols.some((c) => c.name === cn));
    if (!cols.length) continue;
    const name = ix.name && IDENT.test(ix.name) ? ix.name : pgName(t.name, cols, "idx");
    if (out.some((x) => x.name === name)) continue;
    out.push({ table: t.name, name, cols, unique: !!ix.unique, sql: `CREATE ${ix.unique ? "UNIQUE " : ""}INDEX ${qi(name)} ON ${qi(t.name)} (${cols.map(qi).join(", ")});` });
  }
  return out;
}
const enumSql = (e) => `CREATE TYPE ${qi(e.name)} AS ENUM (${e.values.map(sqlStr).join(", ")});`;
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
const defaultOf = (c) => (c.default && !SERIAL[c.type] ? " DEFAULT " + sqlDefault(c.default) : ""); // serial makes its own
const createTable = (t, uniqueCols) => {
  const lines = t.cols.map((c) => "  " + qi(c.name) + " " + sqlType(c.type) + defaultOf(c) + (c.pk || c.notnull ? " NOT NULL" : ""));
  const keys = t.cols.filter((c) => c.pk).map((c) => qi(c.name));
  if (keys.length) lines.push("  PRIMARY KEY (" + keys.join(", ") + ")");
  for (const u of uniqueCols || []) lines.push("  UNIQUE (" + u.map(qi).join(", ") + ")");
  return "CREATE TABLE " + qi(t.name) + " (\n" + lines.join(",\n") + "\n);";
};
const addFkSql = (g) => `ALTER TABLE ${qi(g.table)} ADD CONSTRAINT ${qi(g.name)} FOREIGN KEY (${g.cols.map(qi).join(", ")}) REFERENCES ${qi(g.refTable)}(${g.refCols.map(qi).join(", ")})${g.onDelete ? " ON DELETE " + g.onDelete.toUpperCase() : ""};`
  + (g.nullProblem ? " -- ON DELETE SET NULL needs " + g.cols.join(", ") + " to allow empty values (not null is on)" : "");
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
  const all = tables.concat(extra);
  all.enums = tablesOf(st).enums;
  return all;
}

// Export SQL: every table first, then the foreign keys, so the order of tables never matters (pg_dump does the same).
function buildSql(st) {
  const tables = sqlTables(st);
  if (!tables.length) return "-- Add a table first";
  const fk = fkGroups(tables), groups = fk.groups, uniques = uniquesOf(tables, fk);
  const out = ["-- " + tables.length + " table" + (tables.length === 1 ? "" : "s") + ", for PostgreSQL. Foreign keys are added after all the tables exist." + (renamedNote(st, "\n--") ? renamedNote(st, "\n--").trimEnd() : "")];
  if (tables.some((t) => t.cols.some((c) => c.type === "geography"))) out.push("CREATE EXTENSION IF NOT EXISTS postgis; -- for geography columns (on Supabase: Database -> Extensions -> postgis)");
  if ((tables.enums || []).length) out.push(tables.enums.map(enumSql).join("\n"));
  for (const t of tables) {
    const uq = [...(t.uniqueSets || []), ...[...uniques.values()].filter((u) => u.table === t.name).map((u) => u.cols)];
    const seen = new Set(), uqs = uq.filter((u) => { const k = u.join(","); if (seen.has(k)) return false; seen.add(k); return true; });
    out.push(createTable(t, uqs));
  }
  const comments = tables.flatMap(commentSql);
  if (comments.length) out.push(comments.join("\n"));
  const fkLines = groups.map((g) => { const p = fkProblem(tables, g); return p ? "-- left out: " + p + " (PostgreSQL needs matching types; fix the types on the canvas)\n-- " + addFkSql(g) : addFkSql(g); });
  if (fkLines.length) out.push(fkLines.join("\n"));
  const idx = tables.flatMap((t) => indexesOf(t).map((x) => x.sql));
  if (idx.length) out.push(idx.join("\n"));
  return out.join("\n\n") + "\n";
}

// Renamed tables and columns between two versions, found by id: the SQL to rename them (and the constraints and
// indexes PostgreSQL named after them), and `a` with the new names, so the rest of the comparison sees no difference.
// A name that's taken on the other side (two names swapped, say) isn't treated as a rename.
function renamesOf(a, b) {
  const out = { a, sql: [], changes: [] };
  const byId = (list) => new Map(list.filter((x) => x.id).map((x) => [x.id, x]));
  const aT = byId(a), names = (list) => new Set(list.map((x) => x.name));
  const aNames = names(a), bNames = names(b);
  const tRen = new Map(), cRen = new Map(); // old table name -> new; "table.col" (old names) -> new col name
  for (const tb of b) { const ta = aT.get(tb.id); if (!ta) continue;
    if (ta.name !== tb.name && !aNames.has(tb.name) && !bNames.has(ta.name)) tRen.set(ta.name, tb.name);
    if (ta.name !== tb.name && tRen.get(ta.name) !== tb.name) continue; // matched by name instead (see above)
    const aC = byId(ta.cols), aCn = names(ta.cols), bCn = names(tb.cols);
    for (const c of tb.cols) { const o = aC.get(c.id);
      if (o && o.name !== c.name && !aCn.has(c.name) && !bCn.has(o.name)) cRen.set(ta.name + "." + o.name, c.name); }
  }
  if (!tRen.size && !cRen.size) return out;
  const tn = (t) => tRen.get(t) || t, cn = (t, c) => cRen.get(t + "." + c) || c;
  const a2 = a.map((t) => ({ ...t, name: tn(t.name),
    cols: t.cols.map((c) => ({ ...c, name: cn(t.name, c.name), ref: c.ref ? { table: tn(c.ref.table), col: cn(c.ref.table, c.ref.col) } : c.ref })),
    indexes: (t.indexes || []).map((ix) => ({ ...ix, cols: ix.cols.map((c) => cn(t.name, c)) })) }));
  a2.enums = a.enums; out.a = a2;
  for (const [o, n] of tRen) { out.sql.push(`ALTER TABLE ${qi(o)} RENAME TO ${qi(n)};`); out.changes.push({ kind: "change", text: `Renamed table ${o} → ${n}` }); }
  for (const [k, n] of cRen) { const [t, o] = [k.slice(0, k.indexOf(".")), k.slice(k.indexOf(".") + 1)];
    out.sql.push(`ALTER TABLE ${qi(tn(t))} RENAME COLUMN ${qi(o)} TO ${qi(n)};`); out.changes.push({ kind: "change", text: `${tn(t)}: renamed column ${o} → ${n}` }); }
  // PostgreSQL keeps the old names of keys, constraints and indexes; rename the ones named after a table or column
  const rc = (t, o, n) => { if (o !== n) out.sql.push(`ALTER TABLE ${qi(t)} RENAME CONSTRAINT ${qi(o)} TO ${qi(n)};`); };
  a.forEach((t, i) => { if (t.cols.some((c) => c.pk)) rc(a2[i].name, pgName(t.name, [], "pkey"), pgName(a2[i].name, [], "pkey")); });
  const f1 = fkGroups(a), f2 = fkGroups(a2);
  f1.groups.forEach((g, i) => { if (!fkProblem(a, g)) rc(f2.groups[i].table, g.name, f2.groups[i].name); });
  const u1 = [...uniquesOf(a, f1).values()], u2 = [...uniquesOf(a2, f2).values()];
  if (u1.length === u2.length) u1.forEach((u, i) => rc(u2[i].table, u.name, u2[i].name));
  a.forEach((t, i) => t.cols.forEach((c, j) => { if (!SERIAL[c.type]) return; const o = pgName(t.name, [c.name], "seq"), n = pgName(a2[i].name, [a2[i].cols[j].name], "seq");
    if (o !== n) out.sql.push(`ALTER SEQUENCE ${qi(o)} RENAME TO ${qi(n)};`); })); // serial columns own a sequence named after them
  a.forEach((t, i) => { const x1 = indexesOf(t), x2 = indexesOf(a2[i]);
    if (x1.length === x2.length) x1.forEach((x, j) => { if (x.name !== x2[j].name) out.sql.push(`ALTER INDEX ${qi(x.name)} RENAME TO ${qi(x2[j].name)};`); }); });
  return out;
}

// Migration SQL (PostgreSQL) that turns schema `a` into schema `b` (lists of tables, as tablesOf returns), plus a
// plain-language list of the changes. Tables and columns are matched by what they are on the canvas (their ids, kept in
// saved versions), so a rename is RENAME TO / RENAME COLUMN and keeps the data; without ids they're matched by name.
// Order: foreign keys that are in the way go first (any that touch a removed or changed table/column, or a changed
// key), then keys, tables and columns change, then keys and foreign keys are added back, and removed tables go last.
function migrationSql(a0, b, labels = {}) {
  const ren = renamesOf(a0, b), a = ren.a;
  const A = Object.fromEntries(a.map((t) => [t.name, t])), B = Object.fromEntries(b.map((t) => [t.name, t]));
  const changes = [...ren.changes];
  const nn = (c) => !!(c.pk || c.notnull || SERIAL[c.type]); // serial columns are always NOT NULL
  const keysOf = (t) => t.cols.filter((c) => c.pk).map((c) => c.name);
  const removedT = new Set(a.filter((t) => !B[t.name]).map((t) => t.name));
  const keyChanged = new Set(b.filter((t) => A[t.name] && keysOf(A[t.name]).join(",") !== keysOf(t).join(",")).map((t) => t.name));
  const touchedCol = new Set(); // "table.col" removed or with a new type
  for (const tb of b) { const ta = A[tb.name]; if (!ta) continue;
    for (const o of ta.cols) { const c = tb.cols.find((x) => x.name === o.name); if (!c || c.type !== o.type) touchedCol.add(tb.name + "." + o.name); } }
  const fa = fkGroups(a), fb = fkGroups(b);
  const ua = uniquesOf(a, fa), ub = uniquesOf(b, fb);
  // foreign keys between mismatched types were left out of the SQL, so they don't exist to drop or keep
  const aReal = fa.groups.filter((g) => !fkProblem(a, g));
  const bSigs = new Set(fb.groups.map((g) => g.sig)), aSigs = new Set(aReal.map((g) => g.sig));
  const inTheWay = (g) => removedT.has(g.table) || removedT.has(g.refTable) || keyChanged.has(g.refTable) || keyChanged.has(g.table)
    || g.cols.some((c) => touchedCol.has(g.table + "." + c)) || g.refCols.some((c) => touchedCol.has(g.refTable + "." + c));
  const dropFks = aReal.filter((g) => !bSigs.has(g.sig) || inTheWay(g));
  const dropped = new Set(dropFks.map((g) => g.sig));
  const addFks = fb.groups.filter((g) => !aSigs.has(g.sig) || dropped.has(g.sig));
  const dropU = [...ua.entries()].filter(([k, u]) => !ub.has(k) || removedT.has(u.table) || keyChanged.has(u.table) || u.cols.some((c) => touchedCol.has(u.table + "." + c))).map(([, u]) => u);
  const droppedU = new Set(dropU.map((u) => u.name));
  const addU = [...ub.entries()].filter(([k, u]) => (!ua.has(k) || droppedU.has(u.name)) && !removedT.has(u.table)).map(([, u]) => u);
  // indexes, by table and name; one whose columns or uniqueness changed is dropped and made again
  const ixA = new Map(a.flatMap((t) => indexesOf(t).map((x) => [x.table + "/" + x.name, x]))), ixB = new Map(b.flatMap((t) => indexesOf(t).map((x) => [x.table + "/" + x.name, x])));
  const ixSame = (x, y) => x && y && x.sql === y.sql;
  const dropIx = [...ixA.entries()].filter(([k, x]) => !removedT.has(x.table) && !ixSame(x, ixB.get(k))).map(([, x]) => x);
  const addIx = [...ixB.entries()].filter(([k, x]) => !ixSame(x, ixA.get(k))).map(([, x]) => x);
  for (const x of dropIx) if (!ixB.has(x.table + "/" + x.name)) changes.push({ kind: "remove", text: `${x.table}: removed index ${x.name}` });
  for (const x of addIx) changes.push({ kind: ixA.has(x.table + "/" + x.name) ? "change" : "add", text: `${x.table}: ${ixA.has(x.table + "/" + x.name) ? "changed" : "new"} ${x.unique ? "unique " : ""}index ${x.name} (${x.cols.join(", ")})` });
  // enum types, by name
  const EA = Object.fromEntries((a.enums || []).map((e) => [e.name, e])), EB = Object.fromEntries((b.enums || []).map((e) => [e.name, e]));
  const enumNew = [], enumAlter = [], enumDrop = [];
  for (const e of b.enums || []) {
    const o = EA[e.name];
    if (!o) { enumNew.push(enumSql(e)); changes.push({ kind: "add", text: `New enum ${e.name} (${e.values.join(", ")})` }); continue; }
    if (o.values.join("\u0000") === e.values.join("\u0000")) continue;
    const kept = e.values.filter((v) => o.values.includes(v));
    if (kept.join("\u0000") === o.values.join("\u0000")) { // only new values: PostgreSQL can add them where they go
      e.values.forEach((v, i) => { if (o.values.includes(v)) return;
        const next = e.values.slice(i + 1).find((x) => o.values.includes(x));
        enumAlter.push(`ALTER TYPE ${qi(e.name)} ADD VALUE ${sqlStr(v)}${next ? " BEFORE " + sqlStr(next) : ""};`); });
      changes.push({ kind: "change", text: `Enum ${e.name}: new value${e.values.length - o.values.length === 1 ? "" : "s"} ${e.values.filter((v) => !o.values.includes(v)).join(", ")}` });
    } else {
      enumAlter.push(`-- ${e.name}: values were removed, renamed or reordered (${o.values.join(", ")} → ${e.values.join(", ")}). PostgreSQL can't remove enum values:\n-- rename the old type, create the new one, change the columns over (USING col::text::${ident(e.name)}), then drop the old type.`);
      changes.push({ kind: "change", text: `Enum ${e.name}: ${o.values.join(", ")} → ${e.values.join(", ")} (needs a manual step)` });
    }
  }
  for (const e of a.enums || []) if (!EB[e.name]) { enumDrop.push(`DROP TYPE ${qi(e.name)};`); changes.push({ kind: "remove", text: `Removed enum ${e.name}` }); }
  const s = { dropIx: dropIx.map((x) => `DROP INDEX IF EXISTS ${qi(x.name)};`), addIx: addIx.map((x) => x.sql),
    dropFk: dropFks.filter((g) => !removedT.has(g.table)).map((g) => `ALTER TABLE ${qi(g.table)} DROP CONSTRAINT ${qi(g.name)};`),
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
        s.columns.push(`ALTER TABLE ${T} ADD COLUMN ${qi(c.name)} ${sqlType(c.type)}${defaultOf(c)}${nn(c) ? " NOT NULL" : ""};` + (nn(c) && !defaultOf(c) && !SERIAL[c.type] ? " -- existing rows need a value: add a DEFAULT, or fill it in first" : ""));
        if (c.note) s.comments.push("COMMENT ON COLUMN " + T + "." + qi(c.name) + " IS " + sqlStr(c.note) + ";");
        continue;
      }
      const da = (!SERIAL[o.type] && o.default) || "", db = (!SERIAL[c.type] && c.default) || "";
      let defaultGone = false;
      if (o.type !== c.type) {
        changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${o.type} → ${c.type}` });
        if (da) { s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} DROP DEFAULT;`); defaultGone = true; } // the old default may not fit the new type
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
      if (da !== db) changes.push({ kind: "change", text: `${tb.name}.${c.name}: default ${da || "none"} → ${db || "none"}` });
      if (db && (defaultGone || da !== db)) s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} SET DEFAULT ${sqlDefault(db)};`);
      else if (!db && da && !defaultGone) s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} DROP DEFAULT;`);
      if (!!o.unique !== !!c.unique && !c.pk) changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${c.unique ? "now unique" : "no longer unique"}` });
      if (nn(o) !== nn(c) && !(c.pk && !o.pk) && !(SERIAL[c.type] && !SERIAL[o.type])) { // the key / identity make it NOT NULL anyway
        changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${nn(c) ? "now required (not null)" : "can now be empty"}` });
        s.columns.push(`ALTER TABLE ${T} ALTER COLUMN ${qi(c.name)} ${nn(c) ? "SET" : "DROP"} NOT NULL;`);
      }
      const ra = o.ref ? o.ref.table + "." + o.ref.col : "", rb = c.ref ? c.ref.table + "." + c.ref.col : "";
      if (ra !== rb) changes.push({ kind: "change", text: `${tb.name}.${c.name}: ${rb ? (ra ? "now points to " + rb : "new foreign key → " + rb) : "no longer points to " + ra}` });
      else if (rb && (o.onDelete || "") !== (c.onDelete || "")) changes.push({ kind: "change", text: `${tb.name}.${c.name}: on delete ${c.onDelete || "no action"}` });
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
    ...part("Renames (they keep the data)", ren.sql),
    ...part("Enum types (a new value can't be used in the same transaction it's added in)", [...enumNew, ...enumAlter]),
    ...part("Indexes that change or go", s.dropIx),
    ...part("Foreign keys in the way of the changes (added back below if they still exist)", s.dropFk),
    ...part("Unique constraints no longer needed", s.dropU), ...part("Primary keys that change", s.dropPk),
    ...part("New tables", s.create), ...part("Columns", s.columns), ...part("Primary keys", s.addPk),
    ...part("Unique constraints", s.addU),
    ...part("Foreign keys", s.addFk), ...part("Indexes", s.addIx), ...part("Notes", s.comments), ...part("Removed tables", s.drop),
    ...part("Removed enum types", enumDrop)].join("\n") + "\n";
  return { sql, changes };
}

// A canvas as a list of tables (the shape parseCode returns), straight from the canvas, for exporting.
function tablesOf(st) {
  const cn = canvasNames(st); // names as written: valid and unique (so the code, SQL and DBML always read back)
  const list = tablesInOrder(st).map(([eid, e]) => ({ name: cn.table[eid], note: String(e.note || "").trim() || undefined, cols: attrsOf(st, eid).map(([aid, a]) => {
    const r = a.fk && a.ref && st.attrs[a.ref];
    const ref = r && st.entities[r.entity] ? { table: cn.table[r.entity], col: cn.col[a.ref] } : null;
    return { name: cn.col[aid], type: isType(a.type) ? normType(a.type) : "varchar", pk: !!a.pk, notnull: !!a.notnull && !a.pk, note: String(a.note || "").trim() || undefined, ref,
      unique: !!a.unique && !a.pk || undefined, default: cleanDefault(a.default) || undefined, onDelete: (ref && normDelete(a.onDelete)) || undefined };
  }), indexes: (Array.isArray(e.indexes) ? e.indexes : []).map((ix) => ({
    name: ix && IDENT.test(ix.name || "") ? ix.name : undefined, unique: !!(ix && ix.unique),
    cols: ((ix && ix.cols) || []).map((aid) => st.attrs[aid] && st.attrs[aid].entity === eid ? cn.col[aid] : null).filter(Boolean),
  })).filter((ix) => ix.cols.length) }));
  const hide = (o, id) => Object.defineProperty(o, "id", { value: id, enumerable: false });
  tablesInOrder(st).forEach(([eid], i) => { hide(list[i], eid); attrsOf(st, eid).forEach(([aid], j) => hide(list[i].cols[j], aid)); });
  list.enums = Object.values(st.enums || {}).filter((e) => e && IDENT.test(e.name || "")).map((e) => ({ name: e.name, values: cleanValues(e.values) })).filter((e) => e.values.length).sort((x, y) => x.name.localeCompare(y.name));
  return list;
}

return { uniqueNames, asIdent, renamedNames, renamedNote, TYPES, TYPE_GROUPS, TYPE_HINTS, ON_DELETE, isType, normType, isCustom, fkType, IDENT, schemaToCode, tablesToCode, parseCode, planCode, checkRefs, buildSql, tablesOf, migrationSql, sqlDefault, cleanValues };
});
