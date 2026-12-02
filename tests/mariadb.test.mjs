// A real-looking MariaDB dump: native UUID, sequences (nextval and NEXT VALUE FOR), inline ENUM, INET6, JSON as
// longtext, current_timestamp(), uuid(). It must import cleanly, and the Postgres export of it must run on PostgreSQL.
import { PGlite } from "@electric-sql/pglite";
import { createRequire } from "module";
import { fileURLToPath } from "url";
const require = createRequire(import.meta.url);
const dir = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const F = require(dir + "/public/formats.js"), S = require(dir + "/public/schema-code.js");
let pass = 0, fail = 0;
const check = (label, cond, extra) => { if (cond) pass++; else fail++; console.log((cond ? "  ok   " : "  FAIL ") + label + (cond || extra === undefined ? "" : "\n        " + String(typeof extra === "string" ? extra : JSON.stringify(extra)).slice(0, 1500))); };

const dump = `/*!40101 SET NAMES utf8mb4 */;
CREATE SEQUENCE \`order_seq\` start with 1 minvalue 1 maxvalue 9223372036854775806 increment by 1 cache 1000 nocycle ENGINE=InnoDB;
CREATE TABLE \`customers\` (
  \`id\` uuid NOT NULL DEFAULT uuid(),
  \`email\` varchar(255) NOT NULL,
  \`ip\` inet6 DEFAULT NULL,
  \`prefs\` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL CHECK (json_valid(\`prefs\`)),
  \`joined\` date DEFAULT curdate(),
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`email\` (\`email\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
CREATE TABLE \`orders\` (
  \`id\` bigint(20) NOT NULL DEFAULT nextval(\`shop\`.\`order_seq\`),
  \`no\` bigint(20) NOT NULL DEFAULT (NEXT VALUE FOR \`order_seq\`),
  \`ticket\` int(11) NOT NULL DEFAULT NEXT VALUE FOR \`ticket_seq\`,
  \`customer_id\` uuid NOT NULL,
  \`status\` enum('new','paid','shipped') NOT NULL DEFAULT 'new',
  \`total\` decimal(12,2) NOT NULL DEFAULT 0.00,
  \`created_at\` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (\`id\`),
  KEY \`fk_cust\` (\`customer_id\`),
  CONSTRAINT \`fk_cust\` FOREIGN KEY (\`customer_id\`) REFERENCES \`customers\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB;`;
const r = F.fromSql(dump), T = (t) => r.tables.find((x) => x.name === t), C = (t, c) => T(t).cols.find((x) => x.name === c);
console.log("Import a MariaDB dump");
check("native UUID stays uuid (not char(36)), and uuid() becomes gen_random_uuid()", C("customers", "id").type === "uuid" && C("customers", "id").default === "gen_random_uuid()" && C("orders", "customer_id").type === "uuid", T("customers"));
check("sequences become auto-increment: nextval(db.seq), (NEXT VALUE FOR seq), NEXT VALUE FOR seq", C("orders", "id").type === "bigserial" && C("orders", "no").type === "bigserial" && C("orders", "ticket").type === "serial" && !C("orders", "no").default, T("orders").cols);
check("INET6 -> inet, longtext JSON -> text, curdate() -> CURRENT_DATE, current_timestamp() -> CURRENT_TIMESTAMP", C("customers", "ip").type === "inet" && C("customers", "prefs").type === "text" && C("customers", "joined").default === "CURRENT_DATE" && C("orders", "created_at").default === "CURRENT_TIMESTAMP", [T("customers").cols, C("orders", "created_at")]);
check("inline ENUM -> enum type with its default; ON DELETE CASCADE; unique email", C("orders", "status").type === "orders_status" && C("orders", "status").default === "'new'" && C("orders", "customer_id").onDelete === "cascade" && C("customers", "email").unique === true);
check("no warnings about unknown or custom types", !r.warnings.some((w) => /varchar|custom types/.test(w)), r.warnings);

console.log("…and its Postgres export runs");
const st = { entities: {}, attrs: {}, links: {}, enums: {} };
for (const op of S.planCode(st, r.tables).ops) { if (op.action === "set") st[op.col][op.id] = op.data; else if (op.action === "patch") st[op.col][op.id] = { ...st[op.col][op.id], ...op.data }; }
const sql = S.buildSql(st);
const db = new PGlite();
let err = null; try { await db.exec(sql); await db.exec("insert into customers (email) values ('a@x'); insert into orders (customer_id) select id from customers;"); } catch (e) { err = e.message; }
check("the export runs on PostgreSQL 16, and an insert fills in every default", !err, (err || "") + "\n" + sql);
if (!err) {
  const row = (await db.query("select o.id, o.no, o.ticket, o.status::text s, o.created_at is not null c, c.joined is not null j from orders o join customers c on c.id = o.customer_id")).rows[0];
  check("…ids count up, status 'new', timestamps set", row && row.id == 1 && row.s === "new" && row.c && row.j, row);
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
