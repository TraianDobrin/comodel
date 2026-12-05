// Renames in Versions → compare, on a real PostgreSQL 16 (PGlite): a renamed table or column must become
// RENAME TO / RENAME COLUMN, keep its rows, and end exactly like a fresh build of the new version (constraint and
// index names included).
import { PGlite } from "@electric-sql/pglite";
import { createRequire } from "module";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const dir = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const S = require(dir + "/public/schema-code.js");
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "\n        " + String(extra).slice(0, 2000).replace(/\n/g, "\n        "))); };
async function shape(db) {
  const q = async (sql) => (await db.query(sql)).rows.map((r) => Object.values(r).join(" ")).join(" | ");
  return {
    cols: await q(`select table_name, column_name, data_type, is_nullable, coalesce(column_default,'-') from information_schema.columns where table_schema='public' order by 1,2`),
    cons: await q(`select conrelid::regclass::text, conname, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace order by 1,2`),
    idx: await q(`select tablename, indexname, indexdef from pg_indexes where schemaname='public' order by 1,2`),
  };
}

// A canvas, the way the page stores it (ids for tables and columns)
const base = () => ({
  entities: { u: { name: "users", created: 1 }, p: { name: "posts", created: 2 } },
  attrs: {
    uid: { entity: "u", name: "id", type: "int", pk: true, order: 0 },
    uem: { entity: "u", name: "email", type: "text", notnull: true, unique: true, order: 1 },
    pid: { entity: "p", name: "id", type: "serial", pk: true, order: 0 },
    pau: { entity: "p", name: "author_id", type: "int", notnull: true, fk: true, ref: "uid", onDelete: "cascade", order: 1 },
    pti: { entity: "p", name: "title", type: "text", order: 2 },
  }, links: {},
});
base.idx = (st) => { st.entities.p.indexes = [{ cols: ["pau", "pti"] }]; return st; };
const DATA = `insert into users values (1, 'a@x.test'), (2, 'b@x.test'); insert into posts (author_id, title) values (1, 'hello'), (2, 'world');`;

async function renameCase(label, before, after, rows) {
  const a = S.tablesOf(before), b = S.tablesOf(after);
  const m = S.migrationSql(a, b);
  check(label + ": no DROP COLUMN / DROP TABLE", !/DROP (COLUMN|TABLE)/.test(m.sql), m.sql);
  const db = new PGlite();
  try { await db.exec(S.migrationSql([], a).sql); await db.exec(DATA); await db.exec(m.sql); }
  catch (e) { check(label + ": runs", false, e.message + "\n" + m.sql); return; }
  const fresh = new PGlite(); await fresh.exec(S.migrationSql([], b).sql);
  const [x, y] = [await shape(db), await shape(fresh)];
  check(label + ": ends exactly like a fresh build (names of keys and indexes too)", JSON.stringify(x) === JSON.stringify(y), JSON.stringify({ migrated: x, fresh: y }, null, 1) + "\n" + m.sql);
  const got = (await db.query(rows)).rows.map((r) => Object.values(r).join(",")).join(" | ");
  check(label + ": rows kept", got === "1,hello | 2,world", got);
  return m;
}

console.log("Renames keep the data");
let st = base.idx(base()); st.attrs.uid.name = "user_id";
const m1 = await renameCase("rename a key column others point at", base.idx(base()), st, "select u.user_id, p.title from posts p join users u on u.user_id = p.author_id order by 1");
check("…the changes list says renamed, not removed + added", m1 && m1.changes.some((c) => c.text === "users: renamed column id → user_id") && !m1.changes.some((c) => /removed|new column/.test(c.text)), m1 && JSON.stringify(m1.changes));

st = base.idx(base()); st.entities.u.name = "members";
const m2 = await renameCase("rename a table others point at", base.idx(base()), st, "select m.id, p.title from posts p join members m on m.id = p.author_id order by 1");
check("…the changes list says renamed table", m2 && m2.changes.some((c) => c.text === "Renamed table users → members"), m2 && JSON.stringify(m2.changes));

st = base.idx(base()); st.entities.p.name = "articles"; st.attrs.pau.name = "writer_id"; st.attrs.pti.name = "headline";
await renameCase("rename a table and its indexed, foreign-key columns", base.idx(base()), st, "select a.writer_id, a.headline from articles a order by 1");

st = base.idx(base()); st.attrs.uem.name = "mail";
await renameCase("rename a unique column", base.idx(base()), st, "select p.author_id, p.title from posts p order by 1");

st = base.idx(base()); st.attrs.pti.name = "body"; st.attrs.pti.type = "varchar";
await renameCase("rename and change type at once", base.idx(base()), st, "select author_id, body from posts order by 1");

console.log("Not renames");
st = base(); st.attrs.pti.name = "id"; st.attrs.pid.name = "title"; st.attrs.pid.type = "serial";
const swap = S.migrationSql(S.tablesOf(base()), S.tablesOf(st));
check("two names swapped is not guessed as a rename", !/RENAME COLUMN/.test(swap.sql), swap.sql);
const noIds = S.migrationSql(S.parseCode("users {\n  id int pk\n}\n"), S.parseCode("users {\n  user_id int pk\n}\n"));
check("lists without ids (code, imports) still compare by name", /DROP COLUMN/.test(noIds.sql) && !/RENAME/.test(noIds.sql), noIds.sql);
const same = S.migrationSql(S.tablesOf(base.idx(base())), S.tablesOf(base.idx(base())));
check("nothing renamed: no changes", same.sql === "-- No changes.\n", same.sql);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
