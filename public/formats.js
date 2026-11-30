// Import and export: SQL (CREATE TABLE) and DBML (dbdiagram.io) to and from Comodel's list of tables
//   [{ name, cols: [{ name, type, pk, notnull, ref: { table, col } | null }] }]   (the shape ComodelSchema.parseCode returns)
// Used in the browser (Import / Export dialogs) and by the server. Nothing here touches a canvas.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api; else root.ComodelFormats = api;
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

const TYPES = ["int", "bigint", "varchar", "text", "boolean", "date", "timestamp", "decimal", "float", "uuid", "json", "blob", "geography"];

// Names: letters, digits and _ (that's what Comodel code allows); "user-profile" -> user_profile, "1st" -> _1st.
const cleanName = (s) => { const v = String(s || "").trim().replace(/[^A-Za-z0-9_]/g, "_").replace(/^$/, "x"); return /^[0-9]/.test(v) ? "_" + v : v; };
// "public"."users" / `db`.`users` / [dbo].[users] -> users (the last part, without quotes)
const unquote = (s) => String(s || "").trim().replace(/^["`\[]|["`\]]$/g, "");
const lastPart = (s) => { const parts = splitTop(String(s || "").trim(), "."); return unquote(parts[parts.length - 1]); };

// Types from SQL / DBML to Comodel's types; anything else becomes varchar (and is reported).
function mapType(raw) {
  const t = String(raw || "").toLowerCase().replace(/\s+/g, " ").trim();
  const base = t.replace(/\(.*$/, "").replace(/\[\]$/, "").trim();
  if (/\[\]$/.test(t)) return { type: "json", note: "array" };
  if (/^tinyint ?\(1\)/.test(t) || /^(bool|boolean|bit)$/.test(base)) return { type: "boolean" };
  if (/^(bigint|int8|bigserial|serial8|long)$/.test(base)) return { type: "bigint" };
  if (/^(int|integer|int2|int4|smallint|tinyint|mediumint|serial|serial4|smallserial|number)$/.test(base) || /^(int|integer) unsigned$/.test(base)) return { type: "int" };
  if (/^(uuid|uniqueidentifier)$/.test(base)) return { type: "uuid" };
  if (/^(varchar|character varying|char|character|nvarchar|nchar|varchar2|nvarchar2|string|citext|enum|set)$/.test(base)) return { type: "varchar" };
  if (/^(text|tinytext|mediumtext|longtext|clob|ntext)$/.test(base)) return { type: "text" };
  if (/^(timestamp|timestamptz|datetime|datetime2|smalldatetime|datetimeoffset|timestamp with time zone|timestamp without time zone)$/.test(base)) return { type: "timestamp" };
  if (/^(date)$/.test(base)) return { type: "date" };
  if (/^(time|timetz|time with time zone|time without time zone|interval)$/.test(base)) return { type: "varchar", note: base };
  if (/^(decimal|numeric|money|smallmoney|dec|fixed)$/.test(base)) return { type: "decimal" };
  if (/^(float|float4|float8|double|double precision|real)$/.test(base)) return { type: "float" };
  if (/^(json|jsonb)$/.test(base)) return { type: "json" };
  if (/^(blob|bytea|binary|varbinary|longblob|mediumblob|tinyblob|image)$/.test(base)) return { type: "blob" };
  if (/^(geography|geometry|point|polygon|linestring)$/.test(base)) return { type: "geography" };
  if (TYPES.includes(base)) return { type: base };
  return { type: "varchar", unknown: base || t };
}

// Split at a separator, but not inside quotes or brackets.
function splitTop(s, sep) {
  const out = []; let cur = "", depth = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { cur += ch; if (ch === "\\" && q !== "]" && i + 1 < s.length) { cur += s[++i]; } else if (ch === q && s[i + 1] === q && q !== "]") { cur += s[++i]; } else if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { q = ch; cur += ch; continue; }
    if (ch === "[") { q = "]"; cur += ch; continue; }
    if (ch === "(" || ch === "{") depth++;
    if (ch === ")" || ch === "}") depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}
// The text between the "(" at index `open` and its matching ")".
function inside(s, open, o = "(", c = ")") {
  let depth = 0, q = null;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === "\\") i++; else if (ch === q) q = null; continue; } // \' inside a string isn't its end
    if (ch === "'" || ch === '"' || ch === "`") { q = ch; continue; }
    if (ch === o) depth++;
    else if (ch === c && --depth === 0) return { body: s.slice(open + 1, i), end: i };
  }
  return null;
}
const stripSqlComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:'"])--[^\n]*/g, "$1").replace(/(^|\s)#[^\n]*/g, "$1");
const NAME = String.raw`(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z0-9_$]+)(?:\s*\.\s*(?:"[^"]+"|\x60[^\x60]+\x60|\[[^\]]+\]|[A-Za-z0-9_$]+))*`;
const colList = (s) => splitTop(s || "", ",").map((x) => cleanName(lastPart(x.trim().split(/\s+/)[0]))).filter(Boolean);

// Finish: table-level keys and references applied, references checked, names cleaned, duplicates reported.
function finish(raw, warnings) {
  const tables = [], byName = {};
  for (const t of raw) {
    const name = cleanName(t.name);
    if (byName[name]) { warnings.push(`Table "${name}" appears twice; the second one was skipped.`); continue; }
    const cols = [];
    for (const c of t.cols) {
      const cn = cleanName(c.name);
      if (cols.some((x) => x.name === cn)) { warnings.push(`"${name}.${cn}" appears twice; the second one was skipped.`); continue; }
      cols.push({ name: cn, type: c.type, pk: !!c.pk, notnull: !!c.notnull && !c.pk, ref: c.ref ? { table: cleanName(c.ref.table), col: c.ref.col ? cleanName(c.ref.col) : null } : null });
    }
    for (const k of t.pk || []) { const c = cols.find((x) => x.name === k); if (c) { c.pk = true; c.notnull = false; } }
    byName[name] = { name, cols, fks: t.fks || [] };
    tables.push(byName[name]);
  }
  // table-level foreign keys (FOREIGN KEY (a, b) REFERENCES t (x, y)), and references without a column (-> its key)
  for (const t of tables) for (const fk of t.fks) fk.cols.forEach((cn, i) => { const c = t.cols.find((x) => x.name === cn); if (c) c.ref = { table: cleanName(fk.table), col: fk.refCols[i] ? cleanName(fk.refCols[i]) : null }; });
  for (const t of tables) for (const c of t.cols) if (c.ref && !c.ref.col) {
    const target = byName[c.ref.table], keys = target ? target.cols.filter((x) => x.pk) : [];
    if (keys.length === 1) c.ref.col = keys[0].name;
    else { warnings.push(`"${t.name}.${c.name}" points to "${c.ref.table}" without saying which column; it was kept as a plain column.`); c.ref = null; }
  }
  for (const t of tables) delete t.fks;
  return tables;
}

// ---------- SQL in ----------
function fromSql(text) {
  const warnings = [], raw = [], unknownTypes = new Set();
  const stmts = splitTop(stripSqlComments(String(text || "")), ";").map((s) => s.trim()).filter(Boolean);
  const byName = {};
  let others = 0;
  for (const s of stmts) {
    const ct = s.match(new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:(?:global|local)\s+)?(?:temp(?:orary)?\s+|unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${NAME})\s*\(`, "i"));
    if (ct) {
      const name = lastPart(ct[1]);
      const box = inside(s, ct[0].length - 1);
      if (!box) { warnings.push(`Couldn't read the table "${name}" (unbalanced brackets).`); continue; }
      const t = { name, cols: [], pk: [], fks: [] };
      for (let item of splitTop(box.body, ",")) {
        item = item.trim(); if (!item) continue;
        item = item.replace(new RegExp(String.raw`^constraint\s+${NAME}\s+`, "i"), "");
        let m;
        if ((m = item.match(/^primary\s+key\s*(?:\w+\s*)?\(([^)]*)\)/i))) { t.pk.push(...colList(m[1])); continue; }
        if ((m = item.match(new RegExp(String.raw`^foreign\s+key\s*\(([^)]*)\)\s*references\s+(${NAME})\s*(?:\(([^)]*)\))?`, "i")))) { t.fks.push({ cols: colList(m[1]), table: lastPart(m[2]), refCols: colList(m[3]) }); continue; }
        if (/^(unique|check|index|key|fulltext|spatial|exclude|like|period)\b/i.test(item)) continue;
        // a column: name type [modifiers]
        const cm = item.match(new RegExp(String.raw`^(${NAME})\s+([\s\S]*)$`));
        if (!cm) continue;
        const rest = cm[2];
        const tm = rest.match(/^([A-Za-z_][\w]*(?:\s+(?:varying|precision|unsigned|with(?:out)?\s+time\s+zone))*)\s*(\([^)]*\))?\s*(\[\])?/);
        const typeText = tm ? tm[1] + (tm[2] || "") + (tm[3] || "") : rest.split(/\s+/)[0];
        const mt = mapType(typeText);
        if (mt.unknown) unknownTypes.add(mt.unknown);
        const mods = tm ? rest.slice(tm[0].length) : rest;
        const ref = mods.match(new RegExp(String.raw`\breferences\s+(${NAME})\s*(?:\(\s*([^)]*)\))?`, "i"));
        t.cols.push({ name: lastPart(cm[1]), type: mt.type, pk: /\bprimary\s+key\b/i.test(mods), notnull: /\bnot\s+null\b/i.test(mods), ref: ref ? { table: lastPart(ref[1]), col: ref[2] ? lastPart(ref[2].split(",")[0]) : null } : null });
      }
      if (byName[name]) warnings.push(`Table "${name}" is created twice; the second one was skipped.`);
      else { byName[name] = t; raw.push(t); }
      continue;
    }
    // ALTER TABLE x ADD [CONSTRAINT n] FOREIGN KEY / PRIMARY KEY (pg_dump and many tools add keys this way)
    const at = s.match(new RegExp(String.raw`^alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(${NAME})\s+([\s\S]*)$`, "i"));
    if (at) {
      const t = byName[lastPart(at[1])];
      for (let part of splitTop(at[2], ",")) {
        part = part.trim().replace(/^add\s+/i, "").replace(new RegExp(String.raw`^constraint\s+${NAME}\s+`, "i"), "");
        let m;
        if (t && (m = part.match(/^primary\s+key\s*\(([^)]*)\)/i))) t.pk.push(...colList(m[1]));
        else if (t && (m = part.match(new RegExp(String.raw`^foreign\s+key\s*\(([^)]*)\)\s*references\s+(${NAME})\s*(?:\(([^)]*)\))?`, "i")))) t.fks.push({ cols: colList(m[1]), table: lastPart(m[2]), refCols: colList(m[3]) });
      }
      continue;
    }
    others++;
  }
  if (unknownTypes.size) warnings.push("These types became varchar: " + [...unknownTypes].join(", ") + ".");
  if (!raw.length) warnings.push("No CREATE TABLE statements found.");
  return { tables: finish(raw, warnings), warnings };
}

// ---------- DBML in (dbdiagram.io) ----------
function fromDbml(text) {
  const warnings = [], raw = [], unknownTypes = new Set(), alias = {}, refs = [];
  const src = String(text || "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/'''[\s\S]*?'''/g, "''").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const enums = new Set();
  const re = /\b(table|enum|ref|tablegroup|project|note|records)\b\s*([^{\n:]*?)\s*(:\s*([^\n{]*))?\s*\{/gi;
  let m;
  while ((m = re.exec(src))) {
    const kind = m[1].toLowerCase();
    const box = inside(src, m.index + m[0].length - 1, "{", "}");
    if (!box) break;
    re.lastIndex = box.end + 1;
    if (kind === "enum") { enums.add(lastPart(m[2].trim())); continue; }
    if (kind === "ref") { box.body.split("\n").map((l) => l.trim()).filter(Boolean).forEach((l) => refs.push(l)); continue; }
    if (kind !== "table") continue;
    const head = (m[2] + (m[3] || "")).replace(/\[.*$/, "").trim(); // drop table settings like [headercolor: #fff]
    const am = head.match(/^(.*?)\s+as\s+(\S+)$/i);
    const name = lastPart(am ? am[1] : head);
    if (am) alias[unquote(am[2])] = name;
    const t = { name, cols: [], pk: [], fks: [] };
    let body = box.body;
    // indexes { (a, b) [pk] }  ->  composite primary key
    body = body.replace(/\bindexes\s*\{([\s\S]*?)\}/gi, (all, idx) => {
      for (const line of idx.split("\n")) { const im = line.match(/^\s*\(([^)]*)\)\s*\[([^\]]*)\]/) || line.match(/^\s*([A-Za-z0-9_"`]+)\s*\[([^\]]*)\]/); if (im && /\b(pk|primary key)\b/i.test(im[2])) t.pk.push(...colList(im[1])); }
      return "";
    });
    body = body.replace(/\bnote\s*:\s*'[^']*'/gi, "");
    for (let line of body.split("\n")) {
      line = line.trim(); if (!line) continue;
      const cm = line.match(/^("[^"]+"|`[^`]+`|[A-Za-z0-9_]+)\s+("[^"]+"|`[^`]+`|[A-Za-z0-9_.]+(?:\s*\([^)]*\))?(?:\[\])?)\s*(?:\[([\s\S]*)\])?\s*$/);
      if (!cm) continue;
      const typeText = unquote(cm[2]);
      let mt = mapType(typeText);
      if (enums.has(lastPart(typeText))) mt = { type: "varchar" };
      else if (mt.unknown) unknownTypes.add(mt.unknown);
      const c = { name: unquote(cm[1]), type: mt.type, pk: false, notnull: false, ref: null };
      for (const set of splitTop(cm[3] || "", ",").map((x) => x.trim())) {
        if (/^(pk|primary key)$/i.test(set)) c.pk = true;
        else if (/^not null$/i.test(set)) c.notnull = true;
        else if (/^ref\s*:/i.test(set)) refs.push({ inline: true, table: name, col: c.name, text: set.replace(/^ref\s*:\s*/i, "") });
      }
      t.cols.push(c);
    }
    raw.push(t);
  }
  // Ref name: a.b > c.d   (also inside Ref { } blocks, and inline  ref: > c.d  on a column)
  const target = (s) => { const p = splitTop(s.trim(), "."); if (p.length < 2) return null; const col = unquote(p.pop()), tbl = unquote(p.pop()); return { table: alias[tbl] || tbl, cols: col.replace(/^\(|\)$/g, "").split(",").map((x) => unquote(x.trim())) }; };
  const byName = Object.fromEntries(raw.map((t) => [t.name, t]));
  const link = (from, to) => { // from = the FK side
    const t = byName[from.table];
    if (!t) { warnings.push(`A reference starts at "${from.table}", which isn't in the import.`); return; }
    t.fks.push({ cols: from.cols, table: to.table, refCols: to.cols });
  };
  for (let r of src.match(/(^|\n)\s*ref\b[^\n{]*:[^\n{]*/gi) || []) refs.push(r.replace(/^\s*ref\b[^:]*:/i, "").trim());
  for (const r of refs) {
    const isInline = typeof r === "object";
    const text2 = isInline ? r.text : r;
    const rm = String(text2).replace(/\[[^\]]*\]/g, "").match(/^\s*(?:(\S+?)\s*)?(<>|>|<|-)\s*(\S+)\s*$/);
    if (!rm) continue;
    const op = rm[2];
    const left = isInline ? { table: r.table, cols: [r.col] } : target(rm[1] || "");
    const right = target(rm[3]);
    if (!left || !right) continue;
    if (op === "<>") { warnings.push(`Many-to-many reference ${left.table} <> ${right.table} was skipped: add a table in between.`); continue; }
    if (op === "<") link(right, left); else link(left, right); // ">" and "-": the left side holds the foreign key
  }
  if (unknownTypes.size) warnings.push("These types became varchar: " + [...unknownTypes].join(", ") + ".");
  if (!raw.length) warnings.push("No Table blocks found.");
  return { tables: finish(raw, warnings), warnings };
}

// ---------- out ----------
function toCode(tables) {
  return tables.map((t) => t.name + " {\n" + t.cols.map((c) => "  " + c.name + " " + c.type + (c.pk ? " pk" : c.notnull ? " not null" : "") + (c.ref ? " > " + c.ref.table + "." + c.ref.col : "")).join("\n") + "\n}\n").join("\n");
}
const dq = (s) => "'" + String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\s*\n\s*/g, " ") + "'";
function toDbml(tables) {
  return tables.map((t) => {
    const keys = t.cols.filter((c) => c.pk);
    const lines = t.cols.map((c) => {
      const set = [];
      if (c.pk && keys.length === 1) set.push("pk");
      if (c.notnull) set.push("not null");
      if (c.ref) set.push("ref: > " + c.ref.table + "." + c.ref.col);
      if (c.note) set.push("note: " + dq(c.note));
      return "  " + c.name + " " + c.type + (set.length ? " [" + set.join(", ") + "]" : "");
    });
    if (keys.length > 1) lines.push("", "  indexes {", "    (" + keys.map((c) => c.name).join(", ") + ") [pk]", "  }");
    if (t.note) lines.push("", "  Note: " + dq(t.note));
    return "Table " + t.name + " {\n" + lines.join("\n") + "\n}\n";
  }).join("\n");
}

// Which format a text is in: "sql", "dbml", "comodel" or null.
function detect(text) {
  const s = String(text || "");
  if (/\bcreate\s+(?:or\s+replace\s+)?(?:\w+\s+)*table\b/i.test(s)) return "sql";
  if (/(^|\n)\s*table\s+[^\n{]+\{/i.test(s) && /(^|\n)\s*Table\b/.test(s)) return "dbml";
  if (/(^|\n)\s*[A-Za-z_][A-Za-z0-9_]*\s*\{\s*(\n|$)/.test(s)) return "comodel";
  if (/(^|\n)\s*(ref|enum)\b/i.test(s)) return "dbml";
  return null;
}

return { mapType, fromSql, fromDbml, toCode, toDbml, detect, cleanName };
});
