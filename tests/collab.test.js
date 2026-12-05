// Two people editing at once: one renames / retypes / deletes a column while the other points a foreign key at it.
// Local-file server on :3038 (no Supabase), data in a temp folder, never the real canvas.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const dir = process.argv[2] || path.join(__dirname, "..");
const WebSocket = require(path.join(dir, "node_modules/ws"));
const CS = require(path.join(dir, "public/schema-code.js"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "comodel-collab-"));
const start = {
  name: "collab", entities: { u: { name: "users", x: 0, y: 0 }, p: { name: "posts", x: 400, y: 0 } },
  attrs: {
    uid: { entity: "u", name: "id", type: "int", pk: true, order: 0 }, uem: { entity: "u", name: "email", type: "varchar", order: 1 },
    pid: { entity: "p", name: "id", type: "int", pk: true, order: 0 }, pau: { entity: "p", name: "author_id", type: "int", order: 1 },
    pre: { entity: "p", name: "reviewer_id", type: "int", order: 2 },
  }, links: {}, enums: {},
};
fs.writeFileSync(path.join(tmp, "main.json"), JSON.stringify(start));
const env = { ...process.env, PORT: "3038", DATA_FILE: path.join(tmp, "main.json"), BOARDS_DIR: path.join(tmp, "boards"), SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", SUPABASE_PUBLISHABLE_KEY: "" };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined && !cond ? "  → " + JSON.stringify(extra) : "")); };

// A client that keeps its own copy of the canvas the way the page does: init, then every op the server sends back.
function client() {
  return new Promise((ok) => {
    const ws = new WebSocket("ws://localhost:3038/ws"), c = { ws, state: null, ops: 0 };
    ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token: null })));
    ws.on("message", (m) => {
      const msg = JSON.parse(m);
      if (msg.type === "init") { c.state = msg.state; ok(c); }
      if (msg.type === "op" && c.state) { c.ops++; if (msg.doc) c.state[msg.col][msg.id] = msg.doc; else delete c.state[msg.col][msg.id]; }
    });
    c.op = (action, col, id, data) => ws.send(JSON.stringify({ type: "op", action, col, id, data }));
  });
}
const settle = async (cs, n) => { for (let i = 0; i < 50 && cs.some((c) => c.ops < n); i++) await wait(20); };
const same = (a, b) => JSON.stringify(CS.tablesOf(a.state)) === JSON.stringify(CS.tablesOf(b.state));
const col = (st, t, c) => CS.tablesOf(st).find((x) => x.name === t).cols.find((x) => x.name === c);

(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => console.log("server err:", String(d).trim()));
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));
  try {
    const A = await client(), B = await client();
    const before = CS.tablesOf(A.state);

    console.log("Rename the key while someone points a foreign key at it (same moment)");
    A.op("patch", "attrs", "uid", { name: "user_id" });
    B.op("patch", "attrs", "pau", { fk: true, ref: "uid", type: CS.fkType("int") });
    await settle([A, B], 2);
    check("both people end up with the same canvas", same(A, B));
    const fk = col(A.state, "posts", "author_id");
    check("the foreign key follows the column (stored by id), so it points at the new name", fk && fk.ref && fk.ref.table === "users" && fk.ref.col === "user_id", fk);
    const sql = CS.buildSql(A.state);
    check("SQL export references users(user_id), never users(id)", /REFERENCES "?users"? ?\("?user_id"?\)/.test(sql) && !/REFERENCES "?users"? ?\("?id"?\)/.test(sql), sql.split("\n").filter((l) => /REFERENCES/.test(l)));
    const mig = CS.migrationSql(before, CS.tablesOf(A.state));
    check("migration adds the foreign key to users(user_id)", /REFERENCES "?users"? ?\("?user_id"?\)/.test(mig.sql), mig.sql);
    console.log("      migration from before:\n" + mig.sql.split("\n").map((l) => "        " + l).join("\n"));

    console.log("Same thing, other order (foreign key lands first, rename second)");
    B.op("patch", "attrs", "pre", { fk: true, ref: "uid", type: "int" });
    A.op("patch", "attrs", "uid", { name: "uid" });
    await settle([A, B], 4);
    check("both people end up with the same canvas", same(A, B));
    check("both foreign keys point at the new name", col(A.state, "posts", "author_id").ref.col === "uid" && col(A.state, "posts", "reviewer_id").ref.col === "uid");

    console.log("Change the key's type while someone adds a foreign key to it");
    A.op("patch", "attrs", "uem", { fk: false }); // warm-up no-op to keep counts simple
    await settle([A, B], 5);
    A.op("patch", "attrs", "uid", { type: "uuid" });
    B.op("patch", "attrs", "pid", {}); // nothing; B already copied "int" into its foreign keys above
    await settle([A, B], 7);
    const sql2 = CS.buildSql(A.state);
    check("mismatched types are left out of the SQL with a note, not written broken", /-- left out: posts\.author_id is int but users\.uid is uuid/.test(sql2), sql2.split("\n").filter((l) => /left out|REFERENCES/.test(l)));

    console.log("Delete the column while someone points a foreign key at it");
    A.op("delete", "attrs", "uid");
    B.op("patch", "attrs", "pau", { fk: true, ref: "uid", type: "int" });
    await settle([A, B], 9);
    check("both people end up with the same canvas", same(A, B));
    const gone = col(A.state, "posts", "author_id");
    check("the foreign key to a deleted column is dropped from exports (no dangling REFERENCES)", gone && gone.ref === null && !/REFERENCES "?users"?/.test(CS.buildSql(A.state)), gone);
    A.ws.close(); B.ws.close();
  } finally {
    p.kill(); fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${failN} failed`);
  process.exit(failN ? 1 : 0);
})();
