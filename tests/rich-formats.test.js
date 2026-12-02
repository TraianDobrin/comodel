// Import/export of the richer details: defaults, unique, ON DELETE, indexes, enums (SQL, DBML, Comodel code).
const path = require("path");
const dir = process.argv[2] || path.join(__dirname, "..");
const F = require(path.join(dir, "public/formats.js")), S = require(path.join(dir, "public/schema-code.js"));
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "  -> " + JSON.stringify(extra).slice(0, 900))); };
const T = (r, t) => r.tables.find((x) => x.name === t), C = (r, t, c) => T(r, t).cols.find((x) => x.name === c);

console.log("pg_dump style SQL");
const pg = F.fromSql(`
CREATE TYPE public.task_status AS ENUM ('todo', 'doing', 'it''s done');
CREATE TABLE public.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email character varying(255) NOT NULL,
    name text DEFAULT 'anon'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT users_email_key UNIQUE (email)
);
CREATE TABLE public.tasks (
    id integer NOT NULL,
    owner_id uuid NOT NULL,
    status public.task_status DEFAULT 'todo'::public.task_status NOT NULL,
    points integer DEFAULT 0,
    meta jsonb DEFAULT '{}'::jsonb
);
ALTER TABLE ONLY public.tasks ALTER COLUMN id SET DEFAULT nextval('public.tasks_id_seq'::regclass);
ALTER TABLE ONLY public.users ADD CONSTRAINT users_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.tasks ADD CONSTRAINT tasks_pkey PRIMARY KEY (id);
ALTER TABLE ONLY public.tasks ADD CONSTRAINT tasks_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE;
CREATE INDEX tasks_owner_status_idx ON public.tasks USING btree (owner_id, status);
CREATE UNIQUE INDEX users_lower_email ON public.users USING btree (lower((email)::text));
`);
check("enum with its values (including a quote)", JSON.stringify(pg.tables.enums) === JSON.stringify([{ name: "task_status", values: ["todo", "doing", "it's done"] }]), pg.tables.enums);
check("defaults: gen_random_uuid(), 'anon' (cast dropped), now(), 0, '{}'", C(pg, "users", "id").default === "gen_random_uuid()" && C(pg, "users", "name").default === "'anon'" && C(pg, "users", "created_at").default === "now()" && C(pg, "tasks", "points").default === "0" && C(pg, "tasks", "meta").default === "'{}'", pg.tables);
check("enum column keeps the enum type and its default 'todo'", C(pg, "tasks", "status").type === "task_status" && C(pg, "tasks", "status").default === "'todo'", C(pg, "tasks", "status"));
check("nextval default (set later by ALTER) -> serial", C(pg, "tasks", "id").type === "serial" && !C(pg, "tasks", "id").default, C(pg, "tasks", "id"));
check("UNIQUE constraint -> email unique", C(pg, "users", "email").unique === true);
check("ON DELETE CASCADE from ALTER TABLE", C(pg, "tasks", "owner_id").onDelete === "cascade" && C(pg, "tasks", "owner_id").ref.table === "users");
check("CREATE INDEX -> index with its name; expression index skipped with a note", JSON.stringify(T(pg, "tasks").indexes) === JSON.stringify([{ name: "tasks_owner_status_idx", cols: ["owner_id", "status"], unique: false }]) && pg.warnings.some((w) => /expression/.test(w)), [T(pg, "tasks").indexes, pg.warnings]);
check("no 'custom type' warning for the enum", !pg.warnings.some((w) => /custom types/.test(w) && /task_status/.test(w)), pg.warnings);
check("the result is valid Comodel code", (() => { try { S.parseCode(S.tablesToCode(pg.tables)); return true; } catch (e) { return e.message; } })() === true, S.tablesToCode(pg.tables));

console.log("MySQL");
const my = F.fromSql("CREATE TABLE `orders` (\n `id` INT NOT NULL AUTO_INCREMENT,\n `user_id` INT NOT NULL,\n `status` ENUM('new','paid') NOT NULL DEFAULT 'new',\n `total` DECIMAL(10,2) DEFAULT '0.00',\n `created` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,\n PRIMARY KEY (`id`),\n UNIQUE KEY `uq_user_created` (`user_id`, `created`),\n KEY `idx_status` (`status`),\n CONSTRAINT `fk_u` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT\n) ENGINE=InnoDB;\nCREATE TABLE `users` (`id` INT PRIMARY KEY, `email` VARCHAR(255) UNIQUE);");
check("AUTO_INCREMENT -> serial", C(my, "orders", "id").type === "serial");
check("inline ENUM -> enum orders_status with a default", C(my, "orders", "status").type === "orders_status" && C(my, "orders", "status").default === "'new'" && my.tables.enums[0].values.join() === "new,paid", [C(my, "orders", "status"), my.tables.enums]);
check("DEFAULT CURRENT_TIMESTAMP ON UPDATE … -> CURRENT_TIMESTAMP", C(my, "orders", "created").default === "CURRENT_TIMESTAMP", C(my, "orders", "created"));
check("UNIQUE KEY on two columns -> unique index; KEY -> index", JSON.stringify(T(my, "orders").indexes) === JSON.stringify([{ name: "uq_user_created", cols: ["user_id", "created"], unique: true }, { name: "idx_status", cols: ["status"], unique: false }]), T(my, "orders").indexes);
check("inline UNIQUE column; ON DELETE RESTRICT", C(my, "users", "email").unique === true && C(my, "orders", "user_id").onDelete === "restrict");

console.log("DBML");
const db = F.fromDbml(`Enum job_status {
  created [note: 'new']
  running
  "done ok"
}
Table jobs {
  id int [pk, increment]
  status job_status [not null, default: 'created']
  started timestamp [default: \`now()\`]
  tries int [default: 0]
  owner int [ref: > users.id]
  code varchar [unique]
  indexes {
    (status, started) [name: 'jobs_by_status']
    code [unique]
  }
}
Table users { id int [pk] }
Ref: jobs.owner > users.id [delete: set null]
`);
check("Enum with values (notes dropped, quotes removed)", JSON.stringify(db.tables.enums) === JSON.stringify([{ name: "job_status", values: ["created", "running", "done ok"] }]), db.tables.enums);
check("increment -> serial; defaults 'created', now(), 0", C(db, "jobs", "id").type === "serial" && C(db, "jobs", "status").default === "'created'" && C(db, "jobs", "started").default === "now()" && C(db, "jobs", "tries").default === "0", T(db, "jobs").cols);
check("unique column, indexes with name and unique", C(db, "jobs", "code").unique && JSON.stringify(T(db, "jobs").indexes) === JSON.stringify([{ name: "jobs_by_status", cols: ["status", "started"], unique: false }, { cols: ["code"], unique: true }]), T(db, "jobs").indexes);
check("Ref with [delete: set null]", C(db, "jobs", "owner").onDelete === "set null", C(db, "jobs", "owner"));

console.log("Round trips");
const code = `enum task_status (todo, doing, 'it''s done')
users {
  id uuid pk default gen_random_uuid()
  email text not null unique
  name text default 'anon'
}
tasks {
  id serial pk
  owner_id uuid not null > users.id on delete cascade
  status task_status not null default 'todo'
  points int default 0
  index (owner_id, status)
  unique index tasks_points_uq (points)
}
`;
const tables = S.parseCode(code);
const sameMeaning = (x, y) => JSON.stringify(S.parseCode(S.tablesToCode(x)).map((t) => ({ ...t, line: 0, cols: t.cols.map((c) => ({ ...c, line: 0 })), indexes: t.indexes.map((i) => ({ ...i, line: 0 })) })).concat([S.parseCode(S.tablesToCode(x)).enums]))
  === JSON.stringify(S.parseCode(S.tablesToCode(y)).map((t) => ({ ...t, line: 0, cols: t.cols.map((c) => ({ ...c, line: 0 })), indexes: t.indexes.map((i) => ({ ...i, line: 0 })) })).concat([S.parseCode(S.tablesToCode(y)).enums]));
const viaDbml = F.fromDbml(F.toDbml(tables));
check("code -> DBML -> back: same schema", sameMeaning(tables, viaDbml.tables), [F.toDbml(tables), S.tablesToCode(viaDbml.tables)]);
const st = { entities: {}, attrs: {}, links: {}, enums: {} };
for (const op of S.planCode(st, tables).ops) { if (op.action === "set") st[op.col][op.id] = op.data; else if (op.action === "patch") st[op.col][op.id] = { ...st[op.col][op.id], ...op.data }; }
const viaSql = F.fromSql(S.buildSql(st));
const named = S.parseCode(code.replace("  index (owner_id, status)", "  index tasks_owner_id_status_idx (owner_id, status)"));
check("canvas -> Export SQL -> Import: same schema (the unnamed index gets PostgreSQL's name)", sameMeaning(named, viaSql.tables), [S.tablesToCode(named), S.tablesToCode(viaSql.tables)]);
check("Comodel code export = the shared writer", F.toCode(tables) === S.tablesToCode(tables));
const plan2 = S.planCode(st, S.parseCode(S.schemaToCode(st)));
check("applying the canvas's own code changes nothing", plan2.ops.length === 0, plan2.ops);
const plan3 = S.planCode(st, S.parseCode(code.replace("points int default 0", "points int default 5").replace(", 'it''s done')", ", 'it''s done', archived)").replace("  unique index tasks_points_uq (points)\n", "")));
check("editing the code changes just the default, the enum and the index", plan3.ops.length === 3 && plan3.changed === 3, plan3.ops);

console.log("Names with dashes in Comodel code");
const dash = "achievements {\n  id uuid pk\n  icon-path text\n}\nuser-badges {\n  badge-id uuid > achievements.id\n  index by-badge (badge-id)\n}\n";
let strictMsg = ""; try { S.parseCode(dash); } catch (e) { strictMsg = e.message; }
check("Code panel (strict): the error names the line and the fix", strictMsg === 'Line 3: "icon-path" isn\'t a valid column name: use letters, digits and _ only, like icon_path.', strictMsg);
const fixed = S.parseCode(dash, { fixNames: true });
const both = S.parseCode("achievements {\n  id uuid pk\n  icon-path text\n  icon_path text\n  index (icon-path)\n}\nbadges {\n  a text > achievements.icon-path\n  b text > achievements.icon_path\n}\n", { fixNames: true });
check("import: icon-path next to icon_path becomes icon_path_2 (the valid name keeps its own); references and indexes follow", S.tablesToCode(both).includes("  icon_path_2 text\n  icon_path text\n  index (icon_path_2)") && both[1].cols[0].ref.col === "icon_path_2" && both[1].cols[1].ref.col === "icon_path" && /icon_path was taken/.test(both.notes.join()), [S.tablesToCode(both), both.notes]);
const bad = { entities: { e: { name: "my-table", created: 1 }, f: { name: "other", created: 2 } }, attrs: { a1: { entity: "e", name: "icon-path", type: "text", order: 0 }, a2: { entity: "e", name: "icon_path", type: "text", order: 1 }, a3: { entity: "e", name: "icon_path", type: "int", order: 2 }, b1: { entity: "f", name: "x", type: "text", fk: true, ref: "a1", order: 0 } }, links: {}, enums: {} };
const badCode = S.schemaToCode(bad);
check("a canvas with bad and repeated names exports code that reads back, with unique valid names", (() => { try { S.parseCode(badCode); return true; } catch (e) { return e.message; } })() === true && /my_table \{\n  icon_path_2 text\n  icon_path text\n  icon_path_3 int/.test(badCode) && /x text > my_table\.icon_path_2/.test(badCode), badCode);
check("…and the same names in its SQL (no two columns called icon_path)", (S.buildSql(bad).match(/^  icon_path TEXT,$/gm) || []).length === 1 && /REFERENCES my_table\(icon_path_2\)/.test(S.buildSql(bad)), S.buildSql(bad));
check("never silent: SQL and Comodel code say which names changed (old → new)", /^-- Names changed to work in SQL .*my-table → my_table.*my_table\.icon-path → icon_path_2.*my_table\.icon_path → icon_path_3/m.test(S.buildSql(bad)) && /^\/\/ Names changed to work in SQL .*my_table\.icon-path → icon_path_2/m.test(badCode), [S.buildSql(bad).split("\n").slice(0, 3), badCode.split("\n")[0]]);
check("…and list them for the canvas (3 names: the table, and 2 columns)", S.renamedNames(bad).map((r) => r.from + ">" + r.to).join() === "my-table>my_table,icon-path>icon_path_2,icon_path>icon_path_3", S.renamedNames(bad));
check("a canvas with fine names gets no note", !/Names changed/.test(S.buildSql(st)) && !/Names changed/.test(S.schemaToCode(st)));
const fixPlan = S.planCode(bad, S.parseCode(badCode));
check("applying that code renames them in place (nothing deleted or re-added)", fixPlan.ops.every((o) => o.action === "patch") && fixPlan.ops.length === 3, fixPlan.ops);
check("import: names fixed (table, column, reference, index) with a note each", S.tablesToCode(fixed).includes("icon_path text") && fixed[1].name === "user_badges" && fixed[1].cols[0].name === "badge_id" && fixed[1].indexes[0].name === "by_badge" && fixed[1].indexes[0].cols[0] === "badge_id" && fixed.notes.length === 4, [S.tablesToCode(fixed), fixed.notes]);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
