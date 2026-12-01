// Converter checks: realistic SQL (Postgres pg_dump, MySQL, SQLite) and DBML samples, plus round trips.
const path = require("path");
const dir = process.argv[2] || path.join(__dirname, "..");
const F = require(path.join(dir, "public/formats.js"));
const S = require(path.join(dir, "public/schema-code.js"));
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "  -> " + JSON.stringify(extra).slice(0, 400))); };
const T = (r, name) => r.tables.find((t) => t.name === name);
const C = (r, t, c) => (T(r, t) || { cols: [] }).cols.find((x) => x.name === c);
const valid = (tables) => { try { S.parseCode(F.toCode(tables)); return true; } catch (e) { return e.message; } };

console.log("Postgres (pg_dump style)");
const pg = F.fromSql(`
-- PostgreSQL database dump
SET statement_timeout = 0;
CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(255) NOT NULL,
    display_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    tags text[],
    score double precision
);
CREATE TABLE public.posts (
    id bigint NOT NULL,
    author_id uuid NOT NULL,
    title character varying(200),
    body text,
    data jsonb
);
CREATE TABLE public.post_likes (
    post_id bigint NOT NULL,
    user_id uuid NOT NULL,
    liked_at timestamp without time zone
);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.posts ADD CONSTRAINT posts_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.post_likes ADD CONSTRAINT post_likes_pkey PRIMARY KEY (post_id, user_id);
ALTER TABLE ONLY public.posts ADD CONSTRAINT posts_author_fk FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.post_likes ADD CONSTRAINT pl_post FOREIGN KEY (post_id) REFERENCES public.posts(id);
ALTER TABLE ONLY public.post_likes ADD CONSTRAINT pl_user FOREIGN KEY (user_id) REFERENCES public.users(id);
CREATE INDEX posts_author_idx ON public.posts USING btree (author_id);
`);
check("3 tables, schema prefix dropped", pg.tables.map((t) => t.name).join(",") === "users,posts,post_likes", pg.tables.map((t) => t.name));
check("types mapped (uuid, varchar, timestamptz, text[] kept as a list, double->float, jsonb)", C(pg, "users", "id").type === "uuid" && C(pg, "users", "email").type === "varchar" && C(pg, "users", "created_at").type === "timestamptz" && C(pg, "users", "tags").type === "text[]" && C(pg, "users", "score").type === "float" && C(pg, "posts", "data").type === "jsonb", pg.tables.map((t) => t.cols.map((c) => c.name + ":" + c.type).join(",")));
check("NOT NULL read", C(pg, "users", "email").notnull && !C(pg, "users", "display_name").notnull);
check("keys from ALTER TABLE (incl. composite)", C(pg, "users", "id").pk && C(pg, "post_likes", "post_id").pk && C(pg, "post_likes", "user_id").pk);
check("foreign keys from ALTER TABLE", C(pg, "posts", "author_id").ref.table === "users" && C(pg, "post_likes", "post_id").ref.table === "posts" && C(pg, "post_likes", "user_id").ref.col === "id");
check("result is valid Comodel code", valid(pg.tables) === true, valid(pg.tables));

console.log("MySQL");
const my = F.fromSql("CREATE TABLE `orgs` (\n  `id` int(11) NOT NULL AUTO_INCREMENT,\n  `name` varchar(100) NOT NULL,\n  `active` tinyint(1) DEFAULT 1,\n  `plan` enum('free','pro') DEFAULT 'free',\n  PRIMARY KEY (`id`),\n  UNIQUE KEY `name_uq` (`name`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n\nCREATE TABLE `members` (\n  `org_id` int(11) NOT NULL,\n  `email` varchar(255) NOT NULL,\n  `joined` datetime,\n  PRIMARY KEY (`org_id`,`email`),\n  KEY `email_idx` (`email`),\n  CONSTRAINT `m_org` FOREIGN KEY (`org_id`) REFERENCES `orgs` (`id`)\n);");
check("backticks, AUTO_INCREMENT -> serial, tinyint(1)->boolean, inline ENUM -> an enum type", C(my, "orgs", "id").pk && C(my, "orgs", "id").type === "serial" && C(my, "orgs", "active").type === "boolean" && C(my, "orgs", "plan").type === "orgs_plan" && my.tables.enums.some((e) => e.name === "orgs_plan"), my.tables);
check("UNIQUE KEY / KEY lines ignored, composite key, CONSTRAINT FOREIGN KEY", T(my, "orgs").cols.length === 4 && C(my, "members", "org_id").pk && C(my, "members", "email").pk && C(my, "members", "org_id").ref.table === "orgs" && C(my, "members", "joined").type === "timestamp");

console.log("SQLite / inline references");
const lite = F.fromSql(`create table if not exists author (id integer primary key autoincrement, name text not null);
create table book (id integer primary key, author_id integer references author, title text, isbn varchar(13) unique, "page count" int);`);
check("inline PRIMARY KEY and REFERENCES without a column (-> its key)", C(lite, "author", "id").pk && C(lite, "book", "author_id").ref.table === "author" && C(lite, "book", "author_id").ref.col === "id", lite.tables);
check("odd names cleaned (\"page count\" -> page_count)", !!C(lite, "book", "page_count"));
check("valid Comodel code", valid(lite.tables) === true, valid(lite.tables));

console.log("Unknown things");
const odd = F.fromSql("CREATE TABLE t (a money, b hstore, c point, d interval); CREATE TABLE u (x int REFERENCES missing(id));");
check("unknown one-word types are kept as custom types and reported (hstore); interval is known now", C(odd, "t", "b").type === "hstore" && C(odd, "t", "d").type === "interval" && odd.warnings.some((w) => /custom types.*hstore/.test(w)), odd.warnings);
check("sizes that differ from Comodel's are kept (varchar(100), numeric(12,2)), defaults aren't (varchar(255))", F.mapType("varchar(100)").type === "varchar(100)" && F.mapType("numeric(12,2)").type === "numeric(12,2)" && F.mapType("character varying(255)").type === "varchar");
check("custom types go through the code view", S.parseCode("t {\n  id serial pk\n  tags text[]\n  email citext not null\n}\n")[0].cols.map((c) => c.type).join(",") === "serial,text[],citext");
check("a type with a space is refused with a helpful message", (() => { try { S.parseCode("t {\n  x double precision\n}\n"); return false; } catch (e) { return /one word/.test(e.message) || /expected/.test(e.message); } })());
check("a foreign key to a serial id becomes int, not serial", S.fkType("serial") === "int" && S.fkType("bigserial") === "bigint" && S.fkType("uuid") === "uuid");
check("reference to a table outside the import is kept for the import step to decide", C(odd, "u", "x").ref && C(odd, "u", "x").ref.table === "missing");
check("no CREATE TABLE -> a clear warning", F.fromSql("SELECT 1;").warnings.some((w) => /No CREATE TABLE/.test(w)));

console.log("DBML");
const db = F.fromDbml(`
// dbdiagram.io
Project shop { database_type: 'PostgreSQL' }
Enum order_status { pending
  paid }
Table users as U {
  id integer [pk, increment]
  email varchar(255) [not null, unique]
  created_at timestamp [default: \`now()\`]
}
Table orders [headercolor: #3498DB] {
  id integer [primary key]
  user_id integer [not null, ref: > U.id]
  status order_status
  note varchar [note: 'free text, with: colons']
}
Table order_items {
  order_id integer [ref: > orders.id]
  product_id integer
  qty int
  indexes {
    (order_id, product_id) [pk]
  }
}
Table products {
  id int [pk]
  name text
}
Ref: order_items.product_id > products.id
Ref fk_tags {
  products.id < product_tags.product_id
}
Table product_tags {
  product_id int
  tag varchar
}
Ref: users.id <> products.id
`);
check("tables read (alias, header settings, enum skipped as a table)", db.tables.map((t) => t.name).sort().join(",") === "order_items,orders,product_tags,products,users", db.tables.map((t) => t.name));
check("pk / primary key / not null / composite key via indexes", C(db, "users", "id").pk && C(db, "orders", "id").pk && C(db, "orders", "user_id").notnull && C(db, "order_items", "order_id").pk && C(db, "order_items", "product_id").pk);
check("inline ref through an alias (U.id)", C(db, "orders", "user_id").ref && C(db, "orders", "user_id").ref.table === "users", C(db, "orders", "user_id"));
check("Ref: a > b and Ref { a < b } blocks", C(db, "order_items", "product_id").ref.table === "products" && C(db, "product_tags", "product_id").ref && C(db, "product_tags", "product_id").ref.table === "products", [C(db, "order_items", "product_id"), C(db, "product_tags", "product_id")]);
check("enum type is kept (with its values); many-to-many skipped with a note", C(db, "orders", "status").type === db.tables.enums[0].name && db.tables.enums[0].values.length > 1 && db.warnings.some((w) => /many-to-many/i.test(w)), [db.tables.enums, db.warnings]);
check("valid Comodel code", valid(db.tables) === true, valid(db.tables));

console.log("Round trips and detection");
const fs = require("fs");
const st = JSON.parse(fs.readFileSync(path.join(dir, "seed-schema.json"), "utf8"));
for (const c of ["entities", "attrs", "links"]) st[c] = st[c] || {};
const tables = S.tablesOf(st);
const viaDbml = F.fromDbml(F.toDbml(tables)).tables;
check("canvas -> DBML -> back gives the same schema", F.toCode(viaDbml) === F.toCode(tables), [F.toCode(viaDbml).slice(0, 300), F.toCode(tables).slice(0, 300)]);
const viaSql = F.fromSql(S.buildSql(st)).tables;
check("canvas -> SQL -> back gives the same schema", F.toCode(viaSql) === F.toCode(tables), F.toCode(viaSql).slice(0, 400));
check("importing a canvas's own export changes nothing", S.planCode(st, viaSql).ops.length === 0, S.planCode(st, viaSql).ops.slice(0, 3));
check("toCode matches the canvas's own code", F.toCode(tables).trim() === S.schemaToCode(st).trim());
check("detect: sql / dbml / comodel", F.detect("create table x (id int)") === "sql" && F.detect("Table x {\n id int\n}") === "dbml" && F.detect("x {\n  id int pk\n}") === "comodel", [F.detect("create table x (id int)"), F.detect("Table x {\n id int\n}"), F.detect("x {\n  id int pk\n}")]);
console.log("Migration SQL");
const P = (code) => S.parseCode(code);
const m0 = S.migrationSql(tables, tables);
check("same schema -> no changes", m0.changes.length === 0 && /No changes/.test(m0.sql));
const mA = P("users {\n  id int pk\n  email varchar\n}\nposts {\n  id int pk\n  user_id int > users.id\n}\n");
const mB = P("users {\n  id int pk\n  email varchar not null\n  name text\n}\nposts {\n  id int pk\n  user_id int not null > users.id\n  title text\n}\ntags {\n  id int pk\n  post_id int > posts.id\n}\n");
const m1 = S.migrationSql(mA, mB, { from: "v1", to: "v2" }).sql;
check("new table + its foreign key added after it", /CREATE TABLE tags \(/.test(m1) && m1.indexOf("CREATE TABLE tags") < m1.indexOf("tags_post_id_fkey"));
check("new columns, NOT NULL changes", /ALTER TABLE users ADD COLUMN name TEXT;/.test(m1) && /ALTER TABLE users ALTER COLUMN email SET NOT NULL;/.test(m1) && /ALTER TABLE posts ALTER COLUMN user_id SET NOT NULL;/.test(m1));
check("a foreign key that stays the same isn't touched", !/posts_user_id_fkey/.test(m1), m1);
const m2 = S.migrationSql(mB, mA).sql;
check("reverse: drop table, drop columns, DROP NOT NULL", /DROP TABLE tags;/.test(m2) && /DROP COLUMN name;/.test(m2) && /ALTER COLUMN email DROP NOT NULL;/.test(m2));
const cA = P("a {\n  x int pk\n}\nb {\n  id int pk\n  a_x int > a.x\n}\n"), cB = P("a {\n  x uuid pk\n  y int pk\n}\nb {\n  id int pk\n  a_x uuid\n}\n");
const m3 = S.migrationSql(cA, cB).sql;
check("key change: old key dropped before, new key added after the columns", m3.indexOf("DROP CONSTRAINT a_pkey") < m3.indexOf("ADD COLUMN y") && m3.indexOf("ADD COLUMN y") < m3.indexOf("ADD PRIMARY KEY (x, y)"), m3);
check("int -> uuid can't be converted: the column is emptied, with a warning; the dropped FK goes first", /ALTER COLUMN x TYPE UUID USING NULL; -- PostgreSQL can't turn int into uuid/.test(m3) && m3.indexOf("DROP CONSTRAINT b_a_x_fkey") < m3.indexOf("ALTER COLUMN x TYPE"), m3);
check("convertible types keep their data (int -> bigint uses a cast)", /USING n::BIGINT;/.test(S.migrationSql(P("t {\n  id int pk\n  n int\n}\n"), P("t {\n  id int pk\n  n bigint\n}\n")).sql));
check("adding a required column to an existing table warns about existing rows", /ADD COLUMN y INT NOT NULL; -- existing rows need a value/.test(m3));
const rn = S.migrationSql(P("people {\n  id int pk\n}\n"), P("persons {\n  id int pk\n}\n")).sql;
check("a rename shows a hint to use RENAME", /RENAME TO/.test(rn) && /DROP TABLE people;/.test(rn) && /CREATE TABLE persons/.test(rn));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
