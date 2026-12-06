// The SQL to ER diagram page (/sql-to-er-diagram): paste CREATE TABLE statements, see the diagram right away (drawn
// in the browser: the SQL never leaves it), download it as SVG, or open it as an editable canvas (POST /api/try { schema }).
// The example diagram is drawn on the server too, so the page has content for search engines without JavaScript.
module.exports = ({ page, esc, CF, diagramSvg, ORIGIN, TEMPLATES }) => {
const EXAMPLE = `-- Paste your own CREATE TABLE statements here (PostgreSQL, MySQL, SQL Server, SQLite)
CREATE TABLE users (
  id bigserial PRIMARY KEY,
  email varchar(255) NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id bigserial PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tasks (
  id bigserial PRIMARY KEY,
  project_id bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  assignee_id bigint REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  due_on date
);

CREATE TABLE comments (
  id bigserial PRIMARY KEY,
  task_id bigint NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_id bigint NOT NULL REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comments_task_idx ON comments (task_id);
`;

const CSS = `<style>
.tool { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 14px; margin-top: 22px; align-items: stretch; }
@media (max-width: 860px) { .tool { grid-template-columns: minmax(0, 1fr); } .tool textarea, .tool .diagram { min-height: 300px; } }
.tool > div { min-width: 0; }
.tool textarea { width: 100%; min-height: 440px; height: 100%; resize: vertical; padding: 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--code); color: var(--ink); font: 12.5px/1.55 var(--font-mono); tab-size: 2; }
.tool textarea:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
.tool .diagram { margin-top: 0; min-height: 440px; max-height: 640px; }
.toolbar { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-top: 12px; }
.warns { margin: 10px 0 0; padding-left: 20px; font-size: 13px; color: var(--pk); }
.steps { counter-reset: s; list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: 14px; }
.steps li { padding: 14px 16px; }
.steps li::before { counter-increment: s; content: counter(s); display: inline-grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); font-weight: 700; font-size: 13px; margin-bottom: 6px; }
.steps b { display: block; font-family: var(--font-display); }
.steps span { color: var(--muted); font-size: 14px; }
.howto code, .howto pre { font-family: var(--font-mono); font-size: 12.5px; }
.howto pre { background: var(--code); border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; overflow: auto; margin: 6px 0 0; }
</style>`;

// In the browser: parse on every change (a short pause first), draw, list what was skipped.
const SCRIPT = `
(function () {
  var box = document.getElementById("sql"), out = document.getElementById("erd"), warns = document.getElementById("warns"), stat = document.getElementById("stat");
  var openBtn = document.getElementById("open"), dl = document.getElementById("dl"), msg = document.getElementById("openMsg");
  var last = null, timer = null;
  function parse(text) {
    var kind = ComodelFormats.detect(text);
    if (kind === "sql") return ComodelFormats.fromSql(text);
    if (kind === "dbml") return ComodelFormats.fromDbml(text);
    if (kind === "comodel") return { tables: ComodelSchema.parseCode(text), warnings: [] };
    return { tables: [], warnings: text.trim() ? ["This doesn't look like SQL. Paste CREATE TABLE statements."] : [] };
  }
  function draw() {
    var r;
    try { r = parse(box.value); } catch (e) { r = { tables: [], warnings: ["Couldn't read this: " + (e.message || e)] }; }
    last = r.tables;
    var fks = 0; r.tables.forEach(function (t) { t.cols.forEach(function (c) { if (c.ref) fks++; }); });
    out.innerHTML = r.tables.length ? ComodelErd.diagramSvg(r.tables) : '<p class="meta" style="padding:16px">Your diagram shows up here.</p>';
    stat.textContent = r.tables.length ? r.tables.length + " table" + (r.tables.length === 1 ? "" : "s") + " · " + fks + " relationship" + (fks === 1 ? "" : "s") : "";
    warns.innerHTML = "";
    r.warnings.forEach(function (w) { var li = document.createElement("li"); li.textContent = w; warns.appendChild(li); });
    openBtn.disabled = dl.disabled = !r.tables.length;
  }
  box.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(draw, 250); });
  document.getElementById("clear").addEventListener("click", function () { box.value = ""; draw(); box.focus(); });
  // the SVG on its own: the page's colours copied in, light theme
  dl.addEventListener("click", function () {
    var svg = out.querySelector("svg"); if (!svg) return;
    var css = ".erd{font-family:ui-monospace,Consolas,monospace}.box{fill:#fff;stroke:#d5dde0}.head{fill:#d8eef0}.name{font:600 13.5px system-ui,sans-serif;fill:#1b2630}.col{font-size:12px;fill:#1b2630}.col.key{font-weight:600}.type{font-size:11.5px;fill:#5d6b75}.pk{font-size:10px;font-weight:600;fill:#b86a00}.fk{font-size:10px;font-weight:600;fill:#0d7480}.rel{fill:none;stroke:#3f5563;stroke-width:1.4;opacity:.75}";
    var text = svg.outerHTML.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ').replace(/(<svg[^>]*>)/, "$1<style>" + css + "</style><rect width=\\"100%\\" height=\\"100%\\" fill=\\"#f6f8f9\\"/>");
    var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" })); a.download = "er-diagram.svg";
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  openBtn.addEventListener("click", async function () {
    openBtn.disabled = true; msg.textContent = "Opening it on a canvas…";
    try {
      var r = await fetch("/api/try", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schema: box.value }) });
      var j = await r.json().catch(function () { return {}; });
      if (!r.ok || !j.id || !j.key) throw new Error(j.error || "Couldn't open it. Try again in a moment.");
      var d = JSON.parse(localStorage.getItem("comodel-drafts") || "{}") || {}; d[j.id] = j.key; localStorage.setItem("comodel-drafts", JSON.stringify(d));
      location.href = "/b/" + encodeURIComponent(j.id);
    } catch (e) { msg.textContent = e.message || "Couldn't open it."; openBtn.disabled = false; }
  });
  draw();
})();`;

return function renderSqlTool(host) {
  const ex = CF.fromSql(EXAMPLE).tables;
  const path = "/sql-to-er-diagram";
  const title = "SQL to ER Diagram: Free Online Converter – Comodel";
  const description = "Paste CREATE TABLE statements and get an ER diagram instantly. Works with PostgreSQL, MySQL, SQL Server and SQLite. Free, no sign-up, runs in your browser. Download SVG or edit it as a canvas.";
  const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Comodel</a> › SQL to ER diagram</nav>
<h1>SQL to ER diagram</h1>
<div class="lede"><p>Paste your <code>CREATE TABLE</code> statements and see them as an entity relationship diagram right away: every table, its columns and types, primary keys, and a line for each foreign key.</p>
<p>Free, no account needed. Your SQL is read in your browser and isn't sent anywhere unless you choose to open it as a canvas.</p></div>

<div class="tool">
  <div><label for="sql" class="meta" style="display:block;margin-bottom:6px">Your SQL</label>
  <textarea id="sql" spellcheck="false" autocomplete="off" autocapitalize="off">${esc(EXAMPLE)}</textarea></div>
  <div><div class="meta" style="margin-bottom:6px">ER diagram <span id="stat"></span></div>
  <div class="panel diagram" id="erd">${diagramSvg(ex)}</div></div>
</div>
<ul class="warns" id="warns" aria-live="polite"></ul>
<div class="toolbar">
  <button class="btn primary big" type="button" id="open">Open as an editable canvas</button>
  <button class="btn big" type="button" id="dl">Download SVG</button>
  <button class="btn big" type="button" id="clear">Clear</button>
</div>
<div class="msg" id="openMsg" role="status">On the canvas you can move tables, edit them with your team in real time, and export SQL, DBML, a migration or a PNG.</div>

<h2>How it works</h2>
<ol class="steps">
  <li class="panel"><b>Paste your schema</b><span>CREATE TABLE statements, with foreign keys inline or added later with ALTER TABLE. A whole pg_dump or mysqldump file works too: everything that isn't a table or index is skipped.</span></li>
  <li class="panel"><b>See the diagram</b><span>Tables are placed in columns so that each foreign key line runs toward the table it points at. Hover a line to see which columns it joins.</span></li>
  <li class="panel"><b>Keep it or change it</b><span>Download the SVG for docs and pull requests, or open it as a canvas to rearrange, edit and share it.</span></li>
</ol>

<h2>What it reads</h2>
<div class="note"><p>PostgreSQL, MySQL and MariaDB, SQL Server and SQLite <code>CREATE TABLE</code> syntax, including quoted names (<code>"users"</code>, <code>\`users\`</code>, <code>[users]</code>) and schema prefixes. It picks up:</p></div>
<ul>
  <li>columns, types, <code>NOT NULL</code>, defaults and <code>UNIQUE</code></li>
  <li>primary keys, single and composite, and <code>SERIAL</code>, <code>AUTO_INCREMENT</code> and <code>IDENTITY</code> columns</li>
  <li>foreign keys inline (<code>REFERENCES</code>), as table constraints, or in <code>ALTER TABLE … ADD FOREIGN KEY</code>, with <code>ON DELETE</code></li>
  <li><code>CREATE INDEX</code> and <code>CREATE TYPE … AS ENUM</code></li>
</ul>
<p>Anything it can't place (an index on an expression, a type it doesn't know) is listed under the diagram, so nothing is dropped silently. DBML from dbdiagram.io works as well.</p>

<h2>How to get your database's SQL</h2>
<div class="howto">
<h3>PostgreSQL</h3><pre>pg_dump --schema-only --no-owner mydb &gt; schema.sql</pre>
<h3>MySQL / MariaDB</h3><pre>mysqldump --no-data mydb &gt; schema.sql</pre>
<h3>SQLite</h3><pre>sqlite3 app.db .schema &gt; schema.sql</pre>
<h3>SQL Server</h3><p>In SSMS, right-click the database, then Tasks › Generate Scripts, and script the tables (schema only).</p>
<h3>Supabase, Rails, Django, Prisma</h3><p>Supabase: run <code>supabase db dump --schema public</code>. Frameworks: paste the SQL from your migrations folder, or run the dump command above against your development database.</p>
</div>

<h2>Frequently asked questions</h2>
<div class="note"><h3>Is my SQL uploaded?</h3><p>No. The diagram is drawn by JavaScript in this page. Your SQL is only sent to Comodel if you press "Open as an editable canvas", which saves it as a draft canvas you can delete.</p></div>
<div class="note"><h3>How big a schema can it draw?</h3><p>Hundreds of tables. Big schemas make a wide diagram: scroll inside it, or open it as a canvas where you can zoom, move tables and tidy them up.</p></div>
<div class="note"><h3>Can I get SQL back out?</h3><p>Yes. On the canvas, export PostgreSQL, DBML or a migration that turns your old schema into the new one (renames keep their data).</p></div>

<h2>Or start from a template</h2>
<div class="grid">${TEMPLATES.slice(0, 6).map((t) => `<a class="panel tpl" href="/templates/${esc(t.slug)}"><b>${esc(t.short)}</b><span>${esc(t.title)}</span></a>`).join("")}</div>
<p><a href="/templates">All database schema templates →</a></p>`;
  return page({
    host, path, title, description, body: CSS + body,
    script: SCRIPT, scripts: ["/schema-code.js", "/formats.js", "/erd-svg.js"],
    jsonld: [
      { "@context": "https://schema.org", "@type": "WebApplication", name: "SQL to ER diagram", url: ORIGIN(host) + path, description,
        applicationCategory: "DeveloperApplication", operatingSystem: "Any (in the browser)", offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        publisher: { "@type": "Organization", name: "Comodel", url: ORIGIN(host) + "/" } },
      { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [
        ["Is my SQL uploaded?", "No. The diagram is drawn in your browser. Your SQL is only sent if you choose to open it as an editable canvas."],
        ["Which databases does it support?", "PostgreSQL, MySQL, MariaDB, SQL Server and SQLite CREATE TABLE syntax, plus DBML."],
        ["Can I get SQL back out?", "Yes. Open it as a canvas and export PostgreSQL, DBML or a migration."],
      ].map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) },
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Comodel", item: ORIGIN(host) + "/" },
        { "@type": "ListItem", position: 2, name: "SQL to ER diagram", item: ORIGIN(host) + path }] },
    ],
  });
};
};
