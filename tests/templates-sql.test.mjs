// Every template's SQL runs on a real PostgreSQL 16 (PGlite), and every table has its explanation.
import { PGlite } from "@electric-sql/pglite";
import { createRequire } from "module";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const dir = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const S = require(dir + "/public/schema-code.js"), T = require(dir + "/templates.js"), L = require(dir + "/template-layouts.json");
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "\n        " + String(extra).slice(0, 1500))); };
check("slugs are unique", new Set(T.map((t) => t.slug)).size === T.length);
for (const t of T) {
  let tables;
  try { tables = S.parseCode(t.code); } catch (e) { check(t.slug + ": parses", false, e.message); continue; }
  const db = new PGlite();
  try { await db.exec(S.migrationSql([], tables).sql); check(t.slug + ": SQL runs on PostgreSQL", true); } catch (e) { check(t.slug + ": SQL runs on PostgreSQL", false, e.message); }
  const missing = tables.map((x) => x.name).filter((n) => !t.tables[n]);
  const noPos = tables.map((x) => x.name).filter((n) => !(L[t.slug] && L[t.slug][n]));
  check(t.slug + ": opens with its tidied layout (every table has a saved position; after changing a template, open it, Tidy up, and update template-layouts.json)", !noPos.length, noPos.join(", "));
  check(t.slug + ": every table is explained", !missing.length, missing.join(", "));
  check(t.slug + ": has an intro, notes and a description", t.intro.length && t.notes.length && t.description.length > 80 && t.description.length < 230, t.description.length);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
