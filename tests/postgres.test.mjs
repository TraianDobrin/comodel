// Comodel's SQL on a real PostgreSQL 16 (PGlite): Export SQL and migrations must run, and leave the right schema.
// PGlite has no PostGIS, so the postgis line is skipped and geography is checked as text (noted where it happens).
import { PGlite } from "@electric-sql/pglite";
import { createRequire } from "module";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const dir = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const S = require(dir + "/public/schema-code.js");
const fs = require("fs");
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "\n        " + String(extra).slice(0, 900).replace(/\n/g, "\n        "))); };
const noPostgis = (sql) => sql.replace(/^CREATE EXTENSION IF NOT EXISTS postgis;.*$/m, "").replace(/GEOGRAPHY\(POINT, 4326\)/g, "TEXT");
async function runAll(...sqls) { const db = new PGlite(); try { for (const q of sqls) await db.exec(noPostgis(q)); return { db, ok: true }; } catch (e) { return { db, ok: false, err: e.message, sql: sqls.map(noPostgis).join("\n-----\n") }; } }
// What's in the database: tables, columns (+type, nullable), primary keys, foreign keys
async function shape(db) {
  const cols = (await db.query(`select table_name t, column_name c, data_type d, is_nullable n from information_schema.columns where table_schema='public' order by 1,2`)).rows;
  const pks = (await db.query(`select tc.table_name t, string_agg(k.column_name, ',' order by k.ordinal_position) c from information_schema.table_constraints tc join information_schema.key_column_usage k on k.constraint_name=tc.constraint_name and k.table_name=tc.table_name where tc.constraint_type='PRIMARY KEY' and tc.table_schema='public' group by 1 order by 1`)).rows;
  const fks = (await db.query(`select conrelid::regclass::text t, pg_get_constraintdef(oid) d from pg_constraint where contype='f' and connamespace='public'::regnamespace order by 1,2`)).rows;
  return { cols: cols.map((r) => `${r.t}.${r.c}:${r.d}:${r.n}`).join("|"), pks: pks.map((r) => r.t + "(" + r.c + ")").join("|"), fks: fks.map((r) => r.t + " " + r.d).join("|") };
}
const P = (code) => S.parseCode(code);
const st = JSON.parse(fs.readFileSync(dir + "/seed-schema.json", "utf8")); for (const c of ["entities", "attrs", "links"]) st[c] = st[c] || {};
const tadah = S.tablesOf(st);
const mig = (a, b) => S.migrationSql(a, b).sql;
// migrating a -> b must run AND give exactly what building b from nothing gives
async function migrationCase(label, a, b) {
  const r = await runAll(mig([], a), mig(a, b));
  if (!r.ok) { check(label + ": runs", false, r.err + "\n" + mig(a, b)); return; }
  const fresh = await runAll(mig([], b));
  const [x, y] = [await shape(r.db), await shape(fresh.db)];
  check(label + ": runs and ends exactly like a fresh " + "build", fresh.ok && x.cols === y.cols && x.pks === y.pks && x.fks === y.fks, JSON.stringify({ migrated: x, fresh: y }, null, 1));
}

console.log("Export SQL");
const ex = await runAll(S.buildSql(st));
check("the Tadah canvas's Export SQL runs (tables in any order; composite FK for memories)", ex.ok, ex.err);
if (ex.ok) { const sh = await shape(ex.db); check("...with memories -> pop_participants as ONE two-column foreign key", /memories FOREIGN KEY \(user_id, pop_id\) REFERENCES pop_participants\(user_id, pop_id\)|memories FOREIGN KEY \(pop_id, user_id\) REFERENCES pop_participants\(pop_id, user_id\)/.test(sh.fks), sh.fks); check("...and blob is BYTEA", /pops\.image:bytea/.test(sh.cols), sh.cols.match(/pops\.image[^|]*/)); }
check("geography adds CREATE EXTENSION postgis", /CREATE EXTENSION IF NOT EXISTS postgis/.test(S.buildSql(st)));
const rsv = { entities: { a: { name: "order", created: 1 }, b: { name: "user", created: 2 } }, attrs: { x: { entity: "a", name: "id", type: "int", pk: true, order: 0 }, y: { entity: "a", name: "user", type: "int", order: 1, fk: true, ref: "z" }, w: { entity: "a", name: "select", type: "text", order: 2, note: "it's reserved" }, z: { entity: "b", name: "id", type: "int", pk: true, order: 0 } }, links: {} };
const r5 = await runAll(S.buildSql(rsv)); check("reserved words (order, user, select) are quoted", r5.ok, r5.err);
const cyc = { entities: { a: { name: "a", created: 1 }, b: { name: "b", created: 2 } }, attrs: { a1: { entity: "a", name: "id", type: "int", pk: true, order: 0 }, a2: { entity: "a", name: "b_id", type: "int", order: 1, fk: true, ref: "b1" }, a3: { entity: "a", name: "parent_id", type: "int", order: 2, fk: true, ref: "a1" }, b1: { entity: "b", name: "id", type: "int", pk: true, order: 0 }, b2: { entity: "b", name: "a_id", type: "int", order: 1, fk: true, ref: "a1" }, b3: { entity: "b", name: "code", type: "varchar", order: 2 }, a4: { entity: "a", name: "b_code", type: "varchar", order: 3, fk: true, ref: "b3" } }, links: {} };
const rc = await runAll(S.buildSql(cyc)); check("tables pointing at each other, a self-reference, and a foreign key to a non-key column (UNIQUE added)", rc.ok, rc.err + "\n" + S.buildSql(cyc));
const lk = { entities: { u: { name: "users", created: 1 }, g: { name: "groups", created: 2 }, p: { name: "profiles", created: 3 } }, attrs: { u1: { entity: "u", name: "id", type: "uuid", pk: true, order: 0 }, g1: { entity: "g", name: "id", type: "int", pk: true, order: 0 }, p1: { entity: "p", name: "bio", type: "text", order: 0 } }, links: { l1: { from: "u", to: "g", kind: "N:M" }, l2: { from: "u", to: "p", kind: "1:1" } } };
const rl = await runAll(S.buildSql(lk)); check("hand-drawn links (N:M table in between, 1:1 with UNIQUE)", rl.ok, rl.err + "\n" + S.buildSql(lk));

const mm = { entities: { a: { name: "a", created: 1 }, b: { name: "b", created: 2 } }, attrs: { a1: { entity: "a", name: "id", type: "uuid", pk: true, order: 0 }, b1: { entity: "b", name: "id", type: "int", pk: true, order: 0 }, b2: { entity: "b", name: "a_id", type: "int", order: 1, fk: true, ref: "a1" } }, links: {} };
const rm = await runAll(S.buildSql(mm));
check("a foreign key between mismatched types (int -> uuid) is left out with a comment, the rest runs", rm.ok && /-- left out: b\.a_id is int but a\.id is uuid/.test(S.buildSql(mm)), (rm.err || "") + "\n" + S.buildSql(mm));

console.log("Types");
const allTypes = "every_type {\n" + S.TYPES.filter((t) => t !== "geography").map((t, i) => "  c_" + t + " " + t + (i === 0 ? " pk" : "")).join("\n") + "\n  c_custom1 varchar(100)\n  c_custom2 numeric(12,2)\n  c_list text[]\n  c_ints int[]\n}\n";
const allSt = { entities: { e: { name: "every_type", created: 1 } }, attrs: {}, links: {} };
S.parseCode(allTypes)[0].cols.forEach((c, i) => { allSt.attrs["a" + i] = { entity: "e", name: c.name, type: c.type, pk: c.pk, order: i }; });
const rt = await runAll(S.buildSql(allSt));
check("a table with every type (" + (S.TYPES.length - 1) + " + 4 custom) builds on PostgreSQL", rt.ok, rt.err + "\n" + S.buildSql(allSt));
if (rt.ok) { const sh = await shape(rt.db); check("...with the right real types (timestamptz, jsonb, inet, bytea, interval, ARRAY, numeric)", /c_timestamptz:timestamp with time zone/.test(sh.cols) && /c_jsonb:jsonb/.test(sh.cols) && /c_inet:inet/.test(sh.cols) && /c_blob:bytea/.test(sh.cols) && /c_interval:interval/.test(sh.cols) && /c_list:ARRAY/.test(sh.cols) && /c_custom2:numeric/.test(sh.cols), sh.cols); }
const ser = { entities: { u: { name: "users", created: 1 }, p: { name: "posts", created: 2 } }, attrs: { u1: { entity: "u", name: "id", type: "serial", pk: true, order: 0 }, p1: { entity: "p", name: "id", type: "bigserial", pk: true, order: 0 }, p2: { entity: "p", name: "user_id", type: S.fkType("serial"), order: 1, fk: true, ref: "u1" } }, links: {} };
const rs = await runAll(S.buildSql(ser), "insert into users default values; insert into users default values; insert into posts (user_id) values (2);");
check("serial ids count up, and a foreign key to one is a plain int", rs.ok, rs.err);

console.log("Migrations");
const r1 = await runAll(mig([], tadah)); check("1. building Tadah from nothing runs (composite FK)", r1.ok, r1.err);
check("same schema -> no changes", /No changes/.test(mig(tadah, tadah)));
await migrationCase("3. removing a table together with the table pointing at it", P("posts {\n  id int pk\n}\ncomments {\n  id int pk\n  post_id int > posts.id\n}\nkeep {\n  id int pk\n}\n"), P("keep {\n  id int pk\n}\n"));
const k4 = P("users {\n  id int pk\n}\nposts {\n  id int pk\n  user_id int > users.id\n}\n");
await migrationCase("4a. key change while the pointing column is removed", k4, P("users {\n  id int pk\n  tenant int pk\n}\nposts {\n  id int pk\n}\n"));
await migrationCase("4b. key change while the pointing foreign key is removed", k4, P("users {\n  id int pk\n  tenant int pk\n}\nposts {\n  id int pk\n  user_id int\n}\n"));
await migrationCase("4c. key change while the pointing column changes type", k4, P("users {\n  id uuid pk\n}\nposts {\n  id int pk\n  user_id uuid > users.id\n}\n"));
await migrationCase("4d. key becomes composite and the foreign key follows", k4, P("users {\n  id int pk\n  tenant int pk\n}\nposts {\n  id int pk\n  user_id int > users.id\n  tenant int > users.tenant\n}\n"));
await migrationCase("a type PostgreSQL can't convert (uuid -> bigint) empties the column instead of failing", P("t {\n  id int pk\n  ext uuid\n}\n"), P("t {\n  id int pk\n  ext bigint\n}\n"));
await migrationCase("int id becomes serial (auto-increment), with a foreign key pointing at it", P("users {\n  id int pk\n}\nposts {\n  id int pk\n  user_id int > users.id\n}\n"), P("users {\n  id serial pk\n}\nposts {\n  id int pk\n  user_id int > users.id\n}\n"));
await migrationCase("...and back to int", P("users {\n  id serial pk\n}\nposts {\n  id int pk\n  user_id int > users.id\n}\n"), P("users {\n  id int pk\n}\nposts {\n  id int pk\n  user_id int > users.id\n}\n"));
await migrationCase("a nullable int column becomes serial", P("t {\n  id int pk\n  n int\n}\n"), P("t {\n  id int pk\n  n serial\n}\n"));
await migrationCase("timestamp -> timestamptz, json -> jsonb, text -> varchar(100), varchar -> text[]", P("t {\n  id int pk\n  at timestamp\n  doc json\n  name text\n  tags varchar\n}\n"), P("t {\n  id int pk\n  at timestamptz\n  doc jsonb\n  name varchar(100)\n  tags text[]\n}\n"));
await migrationCase("new columns of the new types on an existing table", P("t {\n  id int pk\n}\n"), P("t {\n  id int pk\n  seq bigserial\n  ip inet\n  wait interval\n  code char\n  small smallint\n  ratio real\n  starts time\n}\n"));
await migrationCase("5. reserved words in migrations", P("x {\n  id int pk\n}\n"), P("order {\n  id int pk\n  user int > x.id\n}\nx {\n  id int pk\n}\n"));
await migrationCase("foreign key to a non-key column (UNIQUE added, then removed)", P("a {\n  id int pk\n  code varchar\n}\nb {\n  id int pk\n}\n"), P("a {\n  id int pk\n  code varchar\n}\nb {\n  id int pk\n  a_code varchar > a.code\n}\n"));
await migrationCase("...and back", P("a {\n  id int pk\n  code varchar\n}\nb {\n  id int pk\n  a_code varchar > a.code\n}\n"), P("a {\n  id int pk\n  code varchar\n}\nb {\n  id int pk\n}\n"));
// Big changes to the real Tadah schema, both ways
const tadahCode = S.schemaToCode(st);
const edit = (re, to) => P(tadahCode.replace(re, to));
const bigB = P(tadahCode
  .replace(/\npops \{[\s\S]*?\n\}\n/, "\n") // remove pops (many tables point at it)
  .replace(/ > pops\.id/g, "")              // so those columns stop pointing at it
  .replace(/(profiles \{\n  id )uuid pk/, "$1bigint pk") // change the most-referenced key's type
  .replace(/ uuid( pk)? > profiles\.id/g, " bigint$1 > profiles.id").replace(/ uuid not null > profiles\.id/g, " bigint not null > profiles.id")
  .replace(/ uuid( pk)? > pop_participants\.user_id/g, " bigint$1 > pop_participants.user_id") // and what points at those
  + "\norder {\n  id int pk\n  user bigint not null > profiles.id\n}\n");
let bigOk = true; try { S.parseCode(S.schemaToCode({ entities: {}, attrs: {}, links: {} })); } catch { bigOk = false; }
await migrationCase("Tadah: remove pops (pointed at by many), change profiles.id's type everywhere, add 'order'", tadah, bigB);
await migrationCase("...and the same change backwards", bigB, tadah);
await migrationCase("Tadah: make pop_participants' key (pop_id, user_id) a single id, memories follows", tadah, edit(/pop_participants \{\n  pop_id uuid pk > pops\.id\n  user_id uuid pk > profiles\.id/, "pop_participants {\n  id uuid pk\n  pop_id uuid not null > pops.id\n  user_id uuid not null > profiles.id"));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
