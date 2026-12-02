// Where visits come from (for the Stats page): the ?ref= tag, the Referer header grouped by site, or "direct".
// Runs the server without Supabase, so visits go to events.jsonl in a temporary folder.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const dir = process.argv[2] || path.join(__dirname, "..");

let pass = 0, failN = 0;
const check = (label, cond, extra) => { if (cond) pass++; else failN++; console.log((cond ? "  ok   " : "  FAIL ") + label + (extra !== undefined ? "  → " + JSON.stringify(extra) : "")); };

const PORT = 3031, base = "http://localhost:" + PORT;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "comodel-sources-"));
const env = { PATH: process.env.PATH, PORT: String(PORT), BOARDS_DIR: tmp };

// Each case is a new browser (no cookie), so each is its own visitor.
const cases = [
  ["no Referer -> direct", "/", null, "direct"],
  ["google.es -> google", "/", "https://www.google.es/", "google"],
  ["old.reddit.com -> reddit", "/", "https://old.reddit.com/r/webdev/comments/abc/", "reddit"],
  ["Hacker News", "/", "https://news.ycombinator.com/item?id=1", "hackernews"],
  ["?ref= tag wins over the Referer", "/?ref=ProductHunt", "https://www.google.com/", "producthunt"],
  ["?utm_source= tag", "/?utm_source=newsletter&utm_medium=email", null, "newsletter"],
  ["Gmail app on Android", "/", "android-app://com.google.android.gm/", "gmail"],
  ["another site -> its name", "/", "https://www.some-blog.dev/posts/er-tools", "some-blog.dev"],
  ["a click inside Comodel -> not counted as an arrival", "/", base + "/boards", null],
];

(async () => {
  const p = spawn("node", [path.join(dir, "server.js")], { env });
  p.stderr.on("data", (d) => console.log("server err:", String(d).trim()));
  await new Promise((ok) => p.stdout.on("data", (d) => { if (String(d).includes("running")) ok(); }));

  for (const [, url, referer] of cases) {
    const headers = { "User-Agent": "Mozilla/5.0 (test browser)" };
    if (referer) headers.Referer = referer;
    await (await fetch(base + url, { headers })).text();
  }
  // A bot's visit isn't logged at all.
  await (await fetch(base + "/", { headers: { "User-Agent": "Googlebot/2.1", Referer: "https://www.google.com/" } })).text();

  // Stopping the server saves the visit log.
  const exited = new Promise((ok) => p.on("exit", ok));
  p.kill("SIGTERM"); await exited;
  const events = fs.readFileSync(path.join(tmp, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === "page");

  console.log("Where visits came from");
  check("one logged visit per browser (the bot is skipped)", events.length === cases.length, events.length);
  cases.forEach(([label, , , want], i) => check(label, events[i] && events[i].source === want, events[i] && events[i].source));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${failN} failed`); process.exit(failN ? 1 : 0);
})();
