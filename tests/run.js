// Runs every test, one after another (the server tests each start a fake Supabase and a server on their own ports).
//   npm test                 all of them
//   npm test -- formats      only files whose name contains "formats"
// Nothing here touches the real Supabase project: server tests use an in-memory fake, SQL tests a PostgreSQL in memory.
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const only = process.argv.slice(2);
const files = fs.readdirSync(__dirname).filter((f) => /\.test\.m?js$/.test(f)).sort()
  .filter((f) => !only.length || only.some((o) => f.includes(o)));
const root = path.join(__dirname, "..");
const results = [];
for (const f of files) {
  process.stdout.write(`\n=== ${f}\n`);
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, f), root], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 240000 });
  const out = (r.stdout || "") + (r.stderr || "");
  // show failures in full, and only the summary of what passed
  const lines = out.split("\n");
  const failing = lines.filter((l) => /^\s*FAIL\b/.test(l));
  const summary = lines.reverse().find((l) => /\d+ passed, \d+ failed/.test(l)) || "";
  if (r.status !== 0) process.stdout.write(out);
  else process.stdout.write((failing.length ? failing.join("\n") + "\n" : "") + summary + "\n");
  results.push({ f, ok: r.status === 0, summary: summary.trim() || (r.error ? r.error.message : "exit " + r.status), secs: ((Date.now() - t0) / 1000).toFixed(1) });
}
console.log("\n=== Summary");
for (const r of results) console.log(`${r.ok ? "ok  " : "FAIL"}  ${r.f.padEnd(26)} ${r.summary}  (${r.secs}s)`);
const failed = results.filter((r) => !r.ok).length;
if (!results.length) { console.log("No test files matched."); process.exit(1); }
process.exit(failed ? 1 : 0);
