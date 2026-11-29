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

const TYPES = ["int", "bigint", "varchar", "text", "boolean", "date", "timestamp", "decimal", "float", "uuid", "json", "blob", "geography"];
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
      let line = "  " + (a.name || "column") + " " + (TYPES.includes(a.type) ? a.type : "varchar");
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
    if (!TYPES.includes(type.toLowerCase())) fail("unknown type \"" + type + "\". Use one of: " + TYPES.join(", ") + ".");
    if (cur.cols.some((c) => c.name === name)) fail("table \"" + cur.name + "\" has two columns called \"" + name + "\".");
    cur.cols.push({ name, type: type.toLowerCase(), pk: !!pk.trim(), notnull, ref: rt ? { table: rt, col: rc } : null, line: n });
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

function ident(s) { const v = String(s || "x").trim().replace(/[^A-Za-z0-9_]/g, "_"); return /^[0-9]/.test(v) ? "_" + v : v; }
function buildSql(st) {
  const out = [];
  const sqlType = (t) => ({ varchar: "VARCHAR(255)", decimal: "DECIMAL(10,2)", geography: "GEOGRAPHY(POINT, 4326)" }[t] || (t || "varchar").toUpperCase());
  const ents = tablesInOrder(st);
  const pksOf = (eid) => { const p = attrsOf(st, eid).filter(([, a]) => a.pk).map(([, a]) => a); return p.length ? p : [{ name: "id", type: "int" }]; };
  const manualFks = (eid) => {
    const groups = {};
    for (const [, a] of attrsOf(st, eid)) {
      const r = a.fk && a.ref && st.attrs[a.ref]; if (!r || !st.entities[r.entity]) continue;
      (groups[r.entity] = groups[r.entity] || []).push([a, r]);
    }
    return groups;
  };
  const auto = {}; const junctions = [];
  for (const l of Object.values(st.links || {})) {
    if (!st.entities[l.from] || !st.entities[l.to]) continue;
    const kind = KINDS.includes(l.kind) ? l.kind : "1:N";
    if (kind === "N:M") { junctions.push([l.from, l.to]); continue; }
    const child = kind === "N:1" ? l.from : l.to, parent = kind === "N:1" ? l.to : l.from;
    if (manualFks(child)[parent]) continue;
    (auto[child] = auto[child] || []).push({ parent, unique: kind === "1:1" });
  }
  for (const [eid, e] of ents) {
    const cols = attrsOf(st, eid).map(([, a]) => "  " + ident(a.name) + " " + sqlType(a.type) + (a.pk || a.notnull ? " NOT NULL" : ""));
    const pks = attrsOf(st, eid).filter(([, a]) => a.pk).map(([, a]) => ident(a.name));
    const cons = [];
    if (pks.length) cons.push("  PRIMARY KEY (" + pks.join(", ") + ")");
    for (const [pid, pairs] of Object.entries(manualFks(eid))) {
      const T = ident(st.entities[pid].name);
      const targetPks = attrsOf(st, pid).filter(([, a]) => a.pk).map(([id2]) => id2);
      const refIds = pairs.map(([, r]) => Object.keys(st.attrs).find((k) => st.attrs[k] === r));
      const composite = pairs.length > 1 && targetPks.length === pairs.length && new Set(refIds).size === pairs.length && refIds.every((r) => targetPks.includes(r));
      if (composite) cons.push("  FOREIGN KEY (" + pairs.map(([a]) => ident(a.name)).join(", ") + ") REFERENCES " + T + "(" + pairs.map(([, r]) => ident(r.name)).join(", ") + ")");
      else pairs.forEach(([a, r]) => cons.push("  FOREIGN KEY (" + ident(a.name) + ") REFERENCES " + T + "(" + ident(r.name) + ")"));
    }
    (auto[eid] || []).forEach(({ parent, unique }) => {
      const P = st.entities[parent], keys = pksOf(parent);
      const names = keys.map((k) => ident(P.name) + "_" + ident(k.name));
      keys.forEach((k, i) => cols.push("  " + names[i] + " " + sqlType(k.type)));
      cons.push("  FOREIGN KEY (" + names.join(", ") + ") REFERENCES " + ident(P.name) + "(" + keys.map((k) => ident(k.name)).join(", ") + ")");
      if (unique) cons.push("  UNIQUE (" + names.join(", ") + ")");
    });
    out.push("CREATE TABLE " + ident(e.name) + " (\n" + cols.concat(cons).join(",\n") + "\n);");
  }
  for (const [a, b] of junctions) {
    const A = st.entities[a], B = st.entities[b], ka = pksOf(a), kb = pksOf(b);
    const na = ka.map((k) => ident(A.name) + "_" + ident(k.name)), nb = kb.map((k) => ident(B.name) + "_" + ident(k.name));
    const lines = ka.map((k, i) => "  " + na[i] + " " + sqlType(k.type) + " NOT NULL").concat(kb.map((k, i) => "  " + nb[i] + " " + sqlType(k.type) + " NOT NULL"));
    lines.push("  PRIMARY KEY (" + na.concat(nb).join(", ") + ")");
    lines.push("  FOREIGN KEY (" + na.join(", ") + ") REFERENCES " + ident(A.name) + "(" + ka.map((k) => ident(k.name)).join(", ") + ")");
    lines.push("  FOREIGN KEY (" + nb.join(", ") + ") REFERENCES " + ident(B.name) + "(" + kb.map((k) => ident(k.name)).join(", ") + ")");
    out.push("CREATE TABLE " + ident(A.name) + "_" + ident(B.name) + " (\n" + lines.join(",\n") + "\n);");
  }
  return out.join("\n\n") || "-- Add a table first";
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

// A canvas as a list of tables (the shape parseCode returns), straight from the canvas, for exporting.
function tablesOf(st) {
  return tablesInOrder(st).map(([eid, e]) => ({ name: e.name || "table", cols: attrsOf(st, eid).map(([, a]) => {
    const r = a.fk && a.ref && st.attrs[a.ref];
    return { name: a.name || "column", type: TYPES.includes(a.type) ? a.type : "varchar", pk: !!a.pk, notnull: !!a.notnull && !a.pk, ref: r && st.entities[r.entity] ? { table: st.entities[r.entity].name, col: r.name } : null };
  }) }));
}

return { TYPES, IDENT, schemaToCode, parseCode, planCode, checkRefs, buildSql, tablesOf };
});
