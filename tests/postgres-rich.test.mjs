// Richer schema details on a real PostgreSQL 16 (PGlite): defaults, unique, ON DELETE, indexes, enums.
// Export SQL must run; every migration must run AND end exactly like a fresh build of the new schema.
import { PGlite } from "@electric-sql/pglite";
import { createRequire } from "module";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const dir = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const S = require(dir + "/public/schema-code.js");
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "\n        " + String(extra).slice(0, 1500).replace(/\n/g, "\n        "))); };
async function runAll(...sqls) { const db = new PGlite(); try { for (const q of sqls) await db.exec(q); return { db, ok: true }; } catch (e) { return { db, ok: false, err: e.message }; } }
async function shape(db) {
  const q = async (sql) => (await db.query(sql)).rows.map((r) => Object.values(r).join(" ")).join(" | ");
  return {
    cols: await q(`select table_name, column_name, data_type, udt_name, is_nullable, coalesce(column_default,'-') from information_schema.columns where table_schema='public' order by 1,2`),
    cons: await q(`select conrelid::regclass::text, contype, pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace order by 1,2,3`),
    idx: await q(`select tablename, indexname, indexdef from pg_indexes where schemaname='public' order by 1,2`),
    enums: await q(`select t.typname, string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_type t join pg_enum e on e.enumtypid=t.oid group by 1 order by 1`),
  };
}
const P = (code) => S.parseCode(code);
const mig = (a, b) => S.migrationSql(a, b).sql;
async function migrationCase(label, a, b, data) {
  const r = await runAll(mig([], a), ...(data ? [data] : []), mig(a, b));
  if (!r.ok) { check(label + ": runs", false, r.err + "\n" + mig(a, b)); return; }
  const fresh = await runAll(mig([], b));
  if (!fresh.ok) { check(label + ": fresh build runs", false, fresh.err); return; }
  const [x, y] = [await shape(r.db), await shape(fresh.db)];
  const same = JSON.stringify(x) === JSON.stringify(y);
  check(label + ": runs and ends exactly like a fresh build", same, same ? "" : JSON.stringify({ migrated: x, fresh: y }, null, 1) + "\n" + mig(a, b));
}
const base = `enum task_status (todo, doing, done)
users {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text default 'anon'
  created_at timestamptz not null default now()
}
tasks {
  id serial pk
  owner_id uuid not null > users.id on delete cascade
  reviewer_id uuid > users.id on delete set null
  status task_status not null default todo
  title text
  done boolean default false
  points int default 0
  index (owner_id, status)
}
`;
console.log("Export SQL");
const st = { entities: {}, attrs: {}, links: {}, enums: {} };
const plan = S.planCode(st, P(base));
for (const op of plan.ops) { if (op.action === "set") st[op.col][op.id] = op.data; else if (op.action === "patch") st[op.col][op.id] = { ...st[op.col][op.id], ...op.data }; }
const sql = S.buildSql(st);
const ex = await runAll(sql, `insert into users (email) values ('a@x'); insert into tasks (owner_id) select id from users;`);
check("Export SQL with enums, defaults, unique, ON DELETE and an index runs, and defaults fill in", ex.ok, (ex.err || "") + "\n" + sql);
if (ex.ok) {
  const row = (await ex.db.query("select t.status::text s, t.done, t.points, u.name, u.created_at is not null c from tasks t join users u on u.id=t.owner_id")).rows[0];
  check("...status todo, done false, points 0, name anon, created_at set", row && row.s === "todo" && row.done === false && row.points === 0 && row.name === "anon" && row.c, JSON.stringify(row));
  const dup = await ex.db.query("insert into users (email) values ('a@x')").then(() => "inserted", (e) => e.message);
  check("...email is unique", /duplicate key/.test(dup), dup);
  await ex.db.exec("delete from users");
  const left = (await ex.db.query("select count(*)::int n from tasks")).rows[0].n;
  check("...deleting a user deletes their tasks (ON DELETE CASCADE)", left === 0, left);
  const ix = (await ex.db.query("select indexname from pg_indexes where tablename='tasks'")).rows.map((r) => r.indexname).join(",");
  check("...index tasks_owner_id_status_idx exists", /tasks_owner_id_status_idx/.test(ix), ix);
}
check("Comodel code round trip (canvas -> code -> parse -> code)", S.schemaToCode(st) === S.tablesToCode(P(S.schemaToCode(st))), S.schemaToCode(st));
check("the code of the canvas equals the code typed in (same meaning)", S.schemaToCode(st).replace(/\s+/g, " ").trim() === S.tablesToCode(P(base)).replace(/\s+/g, " ").trim(), S.schemaToCode(st));

console.log("Defaults that could add SQL are written as text");
for (const evil of ["now()); drop table users; --", "1; drop table users", "x' || pg_sleep(1) || '", "$$ drop $$", "'a' -- c", "abc", "it's"]) {
  const d = S.sqlDefault(evil);
  const r = await runAll(`create table t (c text default ${d}); insert into t default values;`);
  const v = r.ok ? (await r.db.query("select c from t")).rows[0].c : null;
  check(`default ${JSON.stringify(evil)} -> ${d}`, r.ok && v === evil.trim(), r.err || v);
}
for (const ok of ["now()", "0", "-1.5", "true", "CURRENT_TIMESTAMP", "'{}'::jsonb", "(now() + interval '1 day')", "gen_random_uuid()"]) check(`default ${ok} stays an expression`, S.sqlDefault(ok) === ok, S.sqlDefault(ok));

console.log("Migrations");
const A = P(base);
const edit = (fn) => P(fn(base));
await migrationCase("add a default", A, edit((s) => s.replace("title text", "title text default 'untitled'")));
await migrationCase("change and remove defaults", A, edit((s) => s.replace("points int default 0", "points int default 1").replace("name text default 'anon'", "name text")));
await migrationCase("change a type that has a default (int -> bigint, default kept)", A, edit((s) => s.replace("points int default 0", "points bigint default 0")), "insert into users (email) values ('a'); insert into tasks (owner_id) select id from users;");
await migrationCase("make a column unique, and one not unique", A, edit((s) => s.replace("title text", "title text unique").replace("email text not null unique", "email text not null")));
await migrationCase("change ON DELETE (cascade -> restrict, set null -> none)", A, edit((s) => s.replace("on delete cascade", "on delete restrict").replace(" on delete set null", "")));
await migrationCase("add, change and remove indexes", A, edit((s) => s.replace("  index (owner_id, status)\n", "  unique index (owner_id, title)\n  index by_status (status)\n")));
await migrationCase("drop a column that's in an index", A, edit((s) => s.replace("  status task_status not null default todo\n", "").replace("index (owner_id, status)", "index (owner_id)")));
await migrationCase("add an enum value in the middle and at the end", A, edit((s) => s.replace("(todo, doing, done)", "(todo, waiting, doing, done, archived)")));
await migrationCase("new enum and a column using it", A, edit((s) => "enum priority (low, high)\n" + s.replace("title text", "title text\n  priority priority not null default low")));
await migrationCase("new column with a default and not null (fills existing rows)", A, edit((s) => s.replace("title text", "title text\n  archived boolean not null default false")), "insert into users (email) values ('a'); insert into tasks (owner_id) select id from users;");
await migrationCase("remove a table with an enum column and its enum", A, P(`users {\n  id uuid pk default gen_random_uuid()\n  email text not null unique\n  name text default 'anon'\n  created_at timestamptz not null default now()\n}\n`));
const removed = S.migrationSql(A, edit((s) => s.replace("(todo, doing, done)", "(todo, done)"))).sql;
check("removing an enum value explains the manual step instead of failing", /PostgreSQL can't remove enum values/.test(removed), removed);
const nul = S.buildSql({ entities: { a: { name: "a", created: 1 }, b: { name: "b", created: 2 } }, attrs: { a1: { entity: "a", name: "id", type: "int", pk: true }, b1: { entity: "b", name: "a_id", type: "int", notnull: true, fk: true, ref: "a1", onDelete: "set null", order: 0 } }, links: {} });
check("on delete set null on a not null column gets a warning", /needs a_id to allow empty values/.test(nul), nul);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
