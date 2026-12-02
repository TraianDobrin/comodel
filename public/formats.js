// Import and export: SQL (CREATE TABLE) and DBML (dbdiagram.io) to and from Comodel's list of tables
//   [{ name, cols: [{ name, type, pk, notnull, unique, default, ref: { table, col } | null, onDelete }], indexes: [{ name, cols, unique }] }]
//   with .enums = [{ name, values }]   (the shape ComodelSchema.parseCode returns)
// Used in the browser (Import / Export dialogs) and by the server. Nothing here touches a canvas.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api; else root.ComodelFormats = api;
})(typeof self !== "undefined" ? self : this, function () {
"use strict";

const TYPES = ["int", "smallint", "bigint", "serial", "bigserial", "decimal", "real", "float", "varchar", "char", "text", "date", "time", "timestamp", "timestamptz", "interval", "boolean", "uuid", "json", "jsonb", "blob", "inet", "geography"];
// a custom type: one word, optional (size) or (precision,scale), optional [] (same rule as public/schema-code.js)
const CUSTOM_TYPE = /^[A-Za-z_][A-Za-z0-9_]*(\(\d{1,5}(,\d{1,5})?\))?(\[\])?$/;

// Names: letters, digits and _ (that's what Comodel code allows); "user-profile" -> user_profile, "1st" -> _1st.
const cleanName = (s) => { const v = String(s || "").trim().replace(/[^A-Za-z0-9_]/g, "_").replace(/^$/, "x"); return /^[0-9]/.test(v) ? "_" + v : v; };
// "public"."users" / `db`.`users` / [dbo].[users] -> users (the last part, without quotes)
const unquote = (s) => String(s || "").trim().replace(/^["`\[]|["`\]]$/g, "");
const lastPart = (s) => { const parts = splitTop(String(s || "").trim(), "."); return unquote(parts[parts.length - 1]); };

// One SQL / DBML type name (no []) -> a Comodel type, or null when it isn't one of Comodel's.
// Sizes are kept only when they differ from Comodel's own (varchar = 255, char = 1, decimal = 10,2): varchar(100) stays
// varchar(100) as a custom type, so nothing is lost on the way in.
function knownType(base, args) {
  const sized = (name, def) => (args && args !== def ? { type: name + "(" + args + ")" } : null);
  if (/^(bool|boolean|bit)$/.test(base)) return { type: "boolean" };
  if (/^(bigserial|serial8)$/.test(base)) return { type: "bigserial" };
  if (/^(serial|serial4|smallserial|serial2)$/.test(base)) return { type: "serial" };
  if (/^(bigint|int8|long)$/.test(base)) return { type: "bigint" };
  if (/^(smallint|int2|tinyint)$/.test(base)) return { type: "smallint" };
  if (/^(int|integer|int4|mediumint|number|int unsigned|integer unsigned)$/.test(base)) return { type: "int" };
  if (/^(uuid|uniqueidentifier)$/.test(base)) return { type: "uuid" };
  if (/^(varchar|character varying|nvarchar|varchar2|nvarchar2|string)$/.test(base)) return sized("varchar", "255") || { type: "varchar" };
  if (/^(char|character|nchar|bpchar)$/.test(base)) return sized("char", "1") || { type: "char" };
  if (/^(enum|set)$/.test(base)) return { type: "varchar", note: base };
  if (/^(text|tinytext|mediumtext|longtext|clob|ntext)$/.test(base)) return { type: "text" };
  if (/^(timestamptz|timestamp with time zone|datetimeoffset)$/.test(base)) return { type: "timestamptz" };
  if (/^(timestamp|datetime|datetime2|smalldatetime|timestamp without time zone)$/.test(base)) return { type: "timestamp" };
  if (/^(date)$/.test(base)) return { type: "date" };
  if (/^(time|timetz|time with time zone|time without time zone)$/.test(base)) return { type: "time" };
  if (/^(interval)$/.test(base)) return { type: "interval" };
  if (/^(decimal|numeric|dec|fixed)$/.test(base)) return sized(base === "numeric" ? "numeric" : "decimal", "10,2") || { type: "decimal" };
  if (/^(money|smallmoney)$/.test(base)) return { type: "decimal" };
  if (/^(real|float4)$/.test(base)) return { type: "real" };
  if (/^(float|float8|double|double precision)$/.test(base)) return { type: "float" };
  if (/^(json)$/.test(base)) return { type: "json" };
  if (/^(jsonb)$/.test(base)) return { type: "jsonb" };
  if (/^(blob|bytea|binary|varbinary|longblob|mediumblob|tinyblob|image)$/.test(base)) return { type: "blob" };
  if (/^(inet|cidr|inet4|inet6)$/.test(base)) return { type: "inet" }; // inet4/inet6: MariaDB
  if (/^(geography|geometry|point|polygon|linestring)$/.test(base)) return { type: "geography" };
  if (TYPES.includes(base)) return { type: base };
  return null;
}
// Types from SQL / DBML to Comodel's: known ones mapped, other one-word types kept as custom types (citext, hstore, an
// enum's name…), lists kept as lists (text[]); only what can't be a type at all becomes varchar (and is reported).
function mapType(raw) {
  const t = String(raw || "").toLowerCase().replace(/\s+/g, " ").trim();
  if (/^tinyint ?\(1\)/.test(t)) return { type: "boolean" };
  const isList = /\[\]$/.test(t), core = t.replace(/\[\]$/, "").trim();
  const args = ((core.match(/\(([^)]*)\)/) || [])[1] || "").replace(/\s+/g, "");
  const base = core.replace(/\(.*$/, "").replace(/\s+unsigned$/, (m) => (/^(int|integer)$/.test(core.replace(/\(.*$/, "").replace(/\s+unsigned$/, "")) ? m : "")).trim();
  const known = knownType(base, /^\d{1,5}(,\d{1,5})?$/.test(args) ? args : "");
  const asCustom = /^[a-z_][a-z0-9_]*$/.test(base) ? base + (/^\d{1,5}(,\d{1,5})?$/.test(args) ? "(" + args + ")" : "") : null;
  if (isList) {
    const inner = known ? known.type : asCustom;
    return inner && CUSTOM_TYPE.test(inner + "[]") ? { type: inner + "[]" } : { type: "json", note: "list" };
  }
  if (known) return known;
  if (asCustom && CUSTOM_TYPE.test(asCustom)) return { type: asCustom, custom: base };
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
// ON DELETE actions Comodel knows ("" = the database's default)
const onDelete = (v) => { const x = String(v || "").toLowerCase().replace(/[\s_]+/g, " ").trim(); return ["cascade", "set null", "restrict", "no action", "set default"].includes(x) ? x : ""; };
// A DEFAULT's expression starting at s[i]: 'text', (…), a word or word(…), with an optional ::type (also ::schema.type,
// ::character varying). Returns { expr, end } or null.
function readDefault(s, i) {
  while (/\s/.test(s[i] || "")) i++;
  const start = i;
  const paren = () => { let depth = 0, q = false; for (; i < s.length; i++) { const ch = s[i];
    if (q) { if (ch === "'") { if (s[i + 1] === "'") i++; else q = false; } continue; }
    if (ch === "'") { q = true; continue; }
    if (ch === "(") depth++; else if (ch === ")" && --depth === 0) { i++; return true; } } return false; };
  if (s[i] === "'") { i++; let ok = false; for (; i < s.length; i++) if (s[i] === "'") { if (s[i + 1] === "'") { i++; continue; } i++; ok = true; break; } if (!ok) return null; }
  else if (s[i] === "(") { if (!paren()) return null; }
  else { const m = /^[A-Za-z0-9_.+-]+/.exec(s.slice(i)); if (!m) return null; i += m[0].length; if (s[i] === "(" && !paren()) return null; }
  const litEnd = i;
  const cast = /^::(?:[A-Za-z_][\w]*\.)?[A-Za-z_][\w]*(?:\s+(?:varying|precision|with(?:out)?\s+time\s+zone))*(?:\(\d+(?:,\d+)?\))?(?:\[\])?/.exec(s.slice(i));
  if (cast) i += cast[0].length;
  let expr = s.slice(start, i);
  if (s[start] === "'") expr = s.slice(start, litEnd); // 'todo'::status -> 'todo' (the column's type says the rest)
  else expr = expr.replace(/::(?:[A-Za-z_]\w*\.)([A-Za-z_]\w*)/, "::$1"); // ::public.x -> ::x
  return { expr, end: i };
}
// A default as Comodel keeps it: NULL means none; 'x'::text style casts on text are dropped.
const cleanDefault = (v) => { const x = String(v || "").trim(); return /^null$/i.test(x) ? "" : x.slice(0, 200); };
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
      cols.push({ name: cn, type: c.type, pk: !!c.pk, notnull: !!c.notnull && !c.pk, ref: c.ref ? { table: cleanName(c.ref.table), col: c.ref.col ? cleanName(c.ref.col) : null } : null,
        ...(c.unique ? { unique: true } : {}), ...(cleanDefault(c.default) ? { default: cleanDefault(c.default) } : {}), ...(c.ref && onDelete(c.onDelete) ? { onDelete: onDelete(c.onDelete) } : {}) });
    }
    for (const k of t.pk || []) { const c = cols.find((x) => x.name === k); if (c) { c.pk = true; c.notnull = false; } }
    for (const u of t.uniques || []) { // UNIQUE (a): that column; UNIQUE (a, b): a unique index
      const us = u.map(cleanName);
      if (us.length === 1) { const c = cols.find((x) => x.name === us[0]); if (c && !c.pk) c.unique = true; }
      else if (us.length > 1) (t.indexes = t.indexes || []).push({ cols: us, unique: true });
    }
    const indexes = [];
    for (const ix of t.indexes || []) {
      const ic = ix.cols.map(cleanName);
      if (!ic.length || ic.some((cn) => !cols.some((x) => x.name === cn))) { warnings.push(`An index on "${name}" (${ix.cols.join(", ")}) uses columns that aren't there; it was skipped.`); continue; }
      const nm = ix.name ? cleanName(ix.name) : undefined;
      if (indexes.some((x) => x.cols.join() === ic.join() && !!x.unique === !!ix.unique)) continue;
      indexes.push({ ...(nm ? { name: nm } : {}), cols: ic, unique: !!ix.unique });
    }
    byName[name] = { name, cols, fks: t.fks || [], indexes };
    tables.push(byName[name]);
  }
  // table-level foreign keys (FOREIGN KEY (a, b) REFERENCES t (x, y)), and references without a column (-> its key)
  for (const t of tables) for (const fk of t.fks) fk.cols.forEach((cn, i) => { const c = t.cols.find((x) => x.name === cn); if (c) { c.ref = { table: cleanName(fk.table), col: fk.refCols[i] ? cleanName(fk.refCols[i]) : null }; if (onDelete(fk.onDelete)) c.onDelete = onDelete(fk.onDelete); else delete c.onDelete; } });
  for (const t of tables) for (const c of t.cols) if (c.ref && !c.ref.col) {
    const target = byName[c.ref.table], keys = target ? target.cols.filter((x) => x.pk) : [];
    if (keys.length === 1) c.ref.col = keys[0].name;
    else { warnings.push(`"${t.name}.${c.name}" points to "${c.ref.table}" without saying which column; it was kept as a plain column.`); c.ref = null; }
  }
  for (const t of tables) delete t.fks;
  for (const t of tables) for (const c of t.cols) if (!c.ref) delete c.onDelete;
  return tables;
}
// Enum types for the list: names cleaned, duplicates and empty ones dropped.
function finishEnums(list, tables) {
  const out = [];
  for (const e of list) { const name = cleanName(e.name); const values = [...new Set(e.values.map((v) => String(v).trim()).filter(Boolean))].slice(0, 100);
    if (values.length && !out.some((x) => x.name === name)) out.push({ name, values }); }
  tables.enums = out;
  return tables;
}

// ---------- SQL in ----------
function fromSql(text) {
  const warnings = [], raw = [], unknownTypes = new Set(), customTypes = new Set(), enums = [], pending = [];
  // SQL Server scripts separate batches with a line that only says GO: treat it like a ";"
  const stmts = splitTop(stripSqlComments(String(text || "")).replace(/^[ \t]*go[ \t]*$/gim, ";"), ";").map((s) => s.trim()).filter(Boolean);
  const byName = {};
  let others = 0;
  for (const s of stmts) {
    const ct = s.match(new RegExp(String.raw`^create\s+(?:or\s+replace\s+)?(?:(?:global|local)\s+)?(?:temp(?:orary)?\s+|unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(${NAME})\s*\(`, "i"));
    if (ct) {
      const name = lastPart(ct[1]);
      const box = inside(s, ct[0].length - 1);
      if (!box) { warnings.push(`Couldn't read the table "${name}" (unbalanced brackets).`); continue; }
      const t = { name, cols: [], pk: [], fks: [], uniques: [], indexes: [] };
      for (let item of splitTop(box.body, ",")) {
        item = item.trim(); if (!item) continue;
        item = item.replace(new RegExp(String.raw`^constraint\s+${NAME}\s+`, "i"), "");
        let m;
        if ((m = item.match(/^primary\s+key\s*(?:\w+\s*)?\(([^)]*)\)/i))) { t.pk.push(...colList(m[1])); continue; }
        if ((m = item.match(new RegExp(String.raw`^foreign\s+key\s*\(([^)]*)\)\s*references\s+(${NAME})\s*(?:\(([^)]*)\))?([\s\S]*)$`, "i")))) { t.fks.push({ cols: colList(m[1]), table: lastPart(m[2]), refCols: colList(m[3]), onDelete: delOf(m[4]) }); continue; }
        // UNIQUE (a, b) / UNIQUE KEY name (a) (MySQL) / KEY name (a) / INDEX name (a)
        if ((m = item.match(new RegExp(String.raw`^unique(?:\s+(?:key|index))?\s*(?:(${NAME})\s*)?\(([^)]*)\)`, "i")))) { const uc = colList(m[2]); if (uc.length > 1) t.indexes.push({ name: m[1] ? lastPart(m[1]) : undefined, cols: uc, unique: true }); else t.uniques.push(uc); continue; }
        if ((m = item.match(new RegExp(String.raw`^(?:key|index)\s*(?:(${NAME})\s*)?(?:using\s+\w+\s*)?\(([^)]*)\)`, "i")))) { if (/\(/.test(m[2])) warnings.push(`An index on "${name}" uses an expression; it was skipped.`); else t.indexes.push({ name: m[1] ? lastPart(m[1]) : undefined, cols: colList(m[2]) }); continue; }
        if (/^(check|fulltext|spatial|exclude|like|period)\b/i.test(item)) continue;
        // a column: name type [modifiers]
        const cm = item.match(new RegExp(String.raw`^(${NAME})\s+([\s\S]*)$`));
        if (!cm) continue;
        const rest = cm[2];
        const tm = rest.match(/^((?:[A-Za-z_][\w]*\.)?[A-Za-z_][\w]*(?:\s+(?:varying|precision|unsigned|with(?:out)?\s+time\s+zone))*)\s*(\([^)]*\))?\s*(\[\])?/); // (schema.)type
        const typeText = (tm ? tm[1] + (tm[2] || "") + (tm[3] || "") : rest.split(/\s+/)[0]).replace(/^[A-Za-z_]\w*\.(?=[A-Za-z_])/, ""); // public.status -> status
        let mt = mapType(typeText);
        const colName = lastPart(cm[1]);
        // MySQL's inline ENUM('a', 'b'): becomes an enum type named after the table and column
        if (/^enum$/i.test((tm && tm[1]) || "") && tm[2]) {
          const vals = splitTop(tm[2].slice(1, -1), ",").map((v) => v.trim().replace(/^'|'$/g, "").replace(/''/g, "'")).filter(Boolean);
          if (vals.length) { const en = cleanName(name + "_" + colName); enums.push({ name: en, values: vals }); mt = { type: en }; }
        }
        if (mt.unknown) unknownTypes.add(mt.unknown);
        if (mt.custom) customTypes.add(mt.custom);
        const mods = tm ? rest.slice(tm[0].length) : rest;
        const ref = mods.match(new RegExp(String.raw`\breferences\s+(${NAME})\s*(?:\(\s*([^)]*)\))?`, "i"));
        const col = { name: colName, type: mt.type, pk: /\bprimary\s+key\b/i.test(mods), notnull: /\bnot\s+null\b/i.test(mods), ref: ref ? { table: lastPart(ref[1]), col: ref[2] ? lastPart(ref[2].split(",")[0]) : null } : null,
          unique: /\bunique\b/i.test(mods.replace(/'(?:[^']|'')*'/g, "''")), onDelete: ref ? delOf(mods) : "" };
        const dm = /\bdefault\b/i.exec(mods.replace(/'(?:[^']|'')*'/g, (q) => " ".repeat(q.length)));
        if (dm) {
          if (/^\s*next\s+value\s+for\b/i.test(mods.slice(dm.index + 7))) toSerial(col); // DEFAULT NEXT VALUE FOR seq (no brackets)
          else { const d = readDefault(mods, dm.index + 7); if (d) setDefault(col, d.expr); }
        }
        if (/\bauto_increment\b|\bidentity\b|\bgenerated\s+(?:always|by\s+default)\s+as\s+identity\b/i.test(mods)) toSerial(col);
        t.cols.push(col);
      }
      if (byName[name]) warnings.push(`Table "${name}" is created twice; the second one was skipped.`);
      else { byName[name] = t; raw.push(t); }
      continue;
    }
    // CREATE TYPE x AS ENUM ('a', 'b')
    const ce = s.match(new RegExp(String.raw`^create\s+type\s+(${NAME})\s+as\s+enum\s*\(`, "i"));
    if (ce) { const box = inside(s, ce[0].length - 1); if (box) enums.push({ name: lastPart(ce[1]), values: splitTop(box.body, ",").map((v) => v.trim().replace(/^'|'$/g, "").replace(/''/g, "'")).filter(Boolean) }); continue; }
    // CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS] [name] ON [ONLY] table [USING method] (columns) [WHERE …]
    const ci = s.match(new RegExp(String.raw`^create\s+(unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:(${NAME})\s+)?on\s+(?:only\s+)?(${NAME})\s*(?:using\s+\w+\s*)?\(`, "i"));
    if (ci) {
      const box = inside(s, ci[0].length - 1);
      const items = box ? splitTop(box.body, ",").map((x) => x.trim()) : [];
      if (!items.length || items.some((x) => /\(/.test(x))) { warnings.push(`Index ${ci[2] ? lastPart(ci[2]) + " " : ""}on "${lastPart(ci[3])}" uses an expression; it was skipped.`); continue; }
      if (box && /\bwhere\b/i.test(s.slice(box.end))) warnings.push(`Index ${ci[2] ? lastPart(ci[2]) : ""} on "${lastPart(ci[3])}" only covers some rows (WHERE …); it was kept as a plain index.`);
      pending.push({ table: lastPart(ci[3]), ix: { name: ci[2] ? lastPart(ci[2]) : undefined, cols: colList(items.join(",")), unique: !!ci[1] } });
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
        else if (t && (m = part.match(new RegExp(String.raw`^foreign\s+key\s*\(([^)]*)\)\s*references\s+(${NAME})\s*(?:\(([^)]*)\))?([\s\S]*)$`, "i")))) t.fks.push({ cols: colList(m[1]), table: lastPart(m[2]), refCols: colList(m[3]), onDelete: delOf(m[4]) });
        else if (t && (m = part.match(/^unique\s*\(([^)]*)\)/i))) { const uc = colList(m[1]); if (uc.length > 1) t.indexes.push({ cols: uc, unique: true }); else t.uniques.push(uc); }
        else if (t && (m = part.match(new RegExp(String.raw`^alter\s+(?:column\s+)?(${NAME})\s+set\s+default\s+([\s\S]*)$`, "i")))) { const c = t.cols.find((x) => cleanName(x.name) === cleanName(lastPart(m[1]))); const d = readDefault(m[2], 0); if (c && d) setDefault(c, d.expr); }
      }
      continue;
    }
    others++;
  }
  for (const p of pending) { const t = byName[p.table]; if (t) t.indexes.push(p.ix); else warnings.push(`An index is on "${p.table}", which isn't in the import.`); }
  const enumNames = new Set(enums.map((e) => cleanName(e.name)));
  for (const n of enumNames) customTypes.delete(n); // types that are enums made in the same script
  if (unknownTypes.size) warnings.push("These types became varchar: " + [...unknownTypes].join(", ") + ".");
  if (customTypes.size) warnings.push("Kept as custom types (make sure your database has them): " + [...customTypes].join(", ") + ".");
  if (!raw.length) warnings.push("No CREATE TABLE statements found.");
  return { tables: finishEnums(enums, finish(raw, warnings)), warnings };
}
const delOf = (text) => { const m = /\bon\s+delete\s+(cascade|set\s+null|set\s+default|restrict|no\s+action)\b/i.exec(text || ""); return m ? onDelete(m[1]) : ""; };
// nextval('…_seq') is what a serial column looks like once made: back to serial
// Sequences become serial: nextval('…_seq') (Postgres, MariaDB) and NEXT VALUE FOR seq (MariaDB, SQL Server).
// MySQL/MariaDB functions that PostgreSQL spells differently are rewritten, so the Postgres export runs.
function setDefault(col, expr) {
  if (/^\(?\s*(nextval\s*\(|next\s+value\s+for\b)/i.test(expr)) return toSerial(col);
  const mysqlish = { "uuid()": "gen_random_uuid()", "current_timestamp()": "CURRENT_TIMESTAMP", "now()": "now()", "localtimestamp()": "LOCALTIMESTAMP", "curdate()": "CURRENT_DATE", "current_date()": "CURRENT_DATE", "utc_timestamp()": "(now() at time zone 'utc')" };
  const k = expr.replace(/^\((.*)\)$/, "$1").replace(/\s+/g, "").toLowerCase();
  col.default = mysqlish[k] || expr;
}
function toSerial(col) { if (col.type === "int" || col.type === "smallint") col.type = "serial"; else if (col.type === "bigint") col.type = "bigserial"; delete col.default; }

// ---------- DBML in (dbdiagram.io) ----------
function fromDbml(text) {
  const warnings = [], raw = [], unknownTypes = new Set(), customTypes = new Set(), alias = {}, refs = [];
  const src = String(text || "").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/'''[\s\S]*?'''/g, "''").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const enums = new Set(), enumList = [];
  const re = /\b(table|enum|ref|tablegroup|project|note|records)\b\s*([^{\n:]*?)\s*(:\s*([^\n{]*))?\s*\{/gi;
  let m;
  while ((m = re.exec(src))) {
    const kind = m[1].toLowerCase();
    const box = inside(src, m.index + m[0].length - 1, "{", "}");
    if (!box) break;
    re.lastIndex = box.end + 1;
    if (kind === "enum") {
      const en = lastPart(m[2].trim()); enums.add(en);
      enumList.push({ name: en, values: box.body.split("\n").map((l) => l.replace(/\[.*$/, "").trim()).filter(Boolean).map((v) => unquote(v)) });
      continue;
    }
    if (kind === "ref") { box.body.split("\n").map((l) => l.trim()).filter(Boolean).forEach((l) => refs.push(l)); continue; }
    if (kind !== "table") continue;
    const head = (m[2] + (m[3] || "")).replace(/\[.*$/, "").trim(); // drop table settings like [headercolor: #fff]
    const am = head.match(/^(.*?)\s+as\s+(\S+)$/i);
    const name = lastPart(am ? am[1] : head);
    if (am) alias[unquote(am[2])] = name;
    const t = { name, cols: [], pk: [], fks: [], indexes: [] };
    let body = box.body;
    // indexes { (a, b) [pk]  (a, b) [unique, name: 'x']  email }
    body = body.replace(/\bindexes\s*\{([\s\S]*?)\}/gi, (all, idx) => {
      for (const line of idx.split("\n")) {
        const im = line.match(/^\s*\(([^)]*)\)\s*(?:\[([^\]]*)\])?\s*$/) || line.match(/^\s*([A-Za-z0-9_"]+)\s*(?:\[([^\]]*)\])?\s*$/);
        if (!im) { if (line.trim()) warnings.push(`An index on "${name}" uses an expression; it was skipped.`); continue; }
        const set = im[2] || "";
        if (/\b(pk|primary key)\b/i.test(set)) { t.pk.push(...colList(im[1])); continue; }
        const nm = set.match(/\bname\s*:\s*(['"])(.*?)\1/i);
        t.indexes.push({ name: nm ? nm[2] : undefined, cols: colList(im[1]), unique: /\bunique\b/i.test(set) });
      }
      return "";
    });
    body = body.replace(/\bnote\s*:\s*'[^']*'/gi, "");
    for (let line of body.split("\n")) {
      line = line.trim(); if (!line) continue;
      const cm = line.match(/^("[^"]+"|`[^`]+`|[A-Za-z0-9_]+)\s+("[^"]+"|`[^`]+`|[A-Za-z0-9_.]+(?:\s*\([^)]*\))?(?:\[\])?)\s*(?:\[([\s\S]*)\])?\s*$/);
      if (!cm) continue;
      const typeText = unquote(cm[2]);
      let mt = mapType(typeText);
      if (enums.has(lastPart(typeText))) mt = { type: cleanName(lastPart(typeText)) };
      else if (mt.unknown) unknownTypes.add(mt.unknown);
      else if (mt.custom) customTypes.add(mt.custom);
      const c = { name: unquote(cm[1]), type: mt.type, pk: false, notnull: false, ref: null };
      for (const set of splitTop(cm[3] || "", ",").map((x) => x.trim())) {
        if (/^(pk|primary key)$/i.test(set)) c.pk = true;
        else if (/^not null$/i.test(set)) c.notnull = true;
        else if (/^unique$/i.test(set)) c.unique = true;
        else if (/^increment$/i.test(set)) toSerial(c);
        else if (/^default\s*:/i.test(set)) { const v = set.replace(/^default\s*:\s*/i, "").trim(); c.default = /^`[\s\S]*`$/.test(v) ? v.slice(1, -1) : v.replace(/^"(.*)"$/, "'$1'"); }
        else if (/^ref\s*:/i.test(set)) refs.push({ inline: true, table: name, col: c.name, text: set.replace(/^ref\s*:\s*/i, "") });
      }
      t.cols.push(c);
    }
    raw.push(t);
  }
  // Ref name: a.b > c.d   (also inside Ref { } blocks, and inline  ref: > c.d  on a column)
  const target = (s) => { const p = splitTop(s.trim(), "."); if (p.length < 2) return null; const col = unquote(p.pop()), tbl = unquote(p.pop()); return { table: alias[tbl] || tbl, cols: col.replace(/^\(|\)$/g, "").split(",").map((x) => unquote(x.trim())) }; };
  const byName = Object.fromEntries(raw.map((t) => [t.name, t]));
  const link = (from, to, del) => { // from = the FK side
    const t = byName[from.table];
    if (!t) { warnings.push(`A reference starts at "${from.table}", which isn't in the import.`); return; }
    t.fks.push({ cols: from.cols, table: to.table, refCols: to.cols, onDelete: del });
  };
  for (let r of src.match(/(^|\n)\s*ref\b[^\n{]*:[^\n{]*/gi) || []) refs.push(r.replace(/^\s*ref\b[^:]*:/i, "").trim());
  for (const r of refs) {
    const isInline = typeof r === "object";
    const text2 = isInline ? r.text : r;
    const settings = (String(text2).match(/\[([^\]]*)\]/) || [])[1] || "";
    const del = onDelete((settings.match(/\bdelete\s*:\s*([a-z ]+?)\s*(?:,|$)/i) || [])[1]);
    const rm = String(text2).replace(/\[[^\]]*\]/g, "").match(/^\s*(?:(\S+?)\s*)?(<>|>|<|-)\s*(\S+)\s*$/);
    if (!rm) continue;
    const op = rm[2];
    const left = isInline ? { table: r.table, cols: [r.col] } : target(rm[1] || "");
    const right = target(rm[3]);
    if (!left || !right) continue;
    if (op === "<>") { warnings.push(`Many-to-many reference ${left.table} <> ${right.table} was skipped: add a table in between.`); continue; }
    if (op === "<") link(right, left, del); else link(left, right, del); // ">" and "-": the left side holds the foreign key
  }
  if (unknownTypes.size) warnings.push("These types became varchar: " + [...unknownTypes].join(", ") + ".");
  if (customTypes.size) warnings.push("Kept as custom types (make sure your database has them): " + [...customTypes].join(", ") + ".");
  if (!raw.length) warnings.push("No Table blocks found.");
  return { tables: finishEnums(enumList, finish(raw, warnings)), warnings };
}

// ---------- out ----------
// Comodel code: written by public/schema-code.js, so every place writes it the same way.
function toCode(tables) {
  const CS = typeof module === "object" && module.exports ? require("./schema-code.js") : self.ComodelSchema;
  return CS.tablesToCode(tables);
}
// DBML defaults: 'text', numbers, true/false/null as they are; anything else is an expression in `backticks`.
const dbmlDefault = (v) => (/^'(?:[^']|'')*'$/.test(v) ? "'" + v.slice(1, -1).replace(/''/g, "\\'") + "'" : /^[-+]?\d+(\.\d+)?$|^(true|false|null)$/i.test(v) ? v : "`" + v.replace(/`/g, "") + "`");
const dq = (s) => "'" + String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\s*\n\s*/g, " ") + "'";
function toDbml(tables) {
  const refs = []; // references with ON DELETE go in Ref lines (DBML's inline ref can't carry settings)
  const enums = (tables.enums || []).map((e) => "Enum " + e.name + " {\n" + e.values.map((v) => "  " + (/^[A-Za-z0-9_]+$/.test(v) ? v : '"' + v.replace(/"/g, "") + '"')).join("\n") + "\n}\n");
  const body = tables.map((t) => {
    const keys = t.cols.filter((c) => c.pk);
    const lines = t.cols.map((c) => {
      const set = [];
      if (c.pk && keys.length === 1) set.push("pk");
      if (c.notnull) set.push("not null");
      if (c.unique && !c.pk) set.push("unique");
      if (c.default) set.push("default: " + dbmlDefault(c.default));
      if (c.ref && !c.onDelete) set.push("ref: > " + c.ref.table + "." + c.ref.col);
      if (c.ref && c.onDelete) refs.push("Ref: " + t.name + "." + c.name + " > " + c.ref.table + "." + c.ref.col + " [delete: " + c.onDelete + "]");
      if (c.note) set.push("note: " + dq(c.note));
      return "  " + c.name + " " + c.type + (set.length ? " [" + set.join(", ") + "]" : "");
    });
    const idx = [];
    if (keys.length > 1) idx.push("    (" + keys.map((c) => c.name).join(", ") + ") [pk]");
    for (const ix of t.indexes || []) { const set = [...(ix.unique ? ["unique"] : []), ...(ix.name ? ["name: '" + ix.name + "'"] : [])]; idx.push("    " + (ix.cols.length > 1 ? "(" + ix.cols.join(", ") + ")" : ix.cols[0]) + (set.length ? " [" + set.join(", ") + "]" : "")); }
    if (idx.length) lines.push("", "  indexes {", ...idx, "  }");
    if (t.note) lines.push("", "  Note: " + dq(t.note));
    return "Table " + t.name + " {\n" + lines.join("\n") + "\n}\n";
  });
  return [...enums, ...body, ...(refs.length ? [refs.join("\n") + "\n"] : [])].join("\n");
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
