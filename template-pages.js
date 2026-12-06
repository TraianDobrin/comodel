// Public template pages (/templates and /templates/<slug>), rendered on the server so search engines see everything:
// an ER diagram (SVG), each table explained, design notes, and the SQL / DBML to copy. Also builds the canvas a
// template opens as (POST /api/try { template }).
const CS = require("./public/schema-code.js");
const CF = require("./public/formats.js");
const TEMPLATES = require("./templates.js");
const LAYOUTS = (() => { try { return require("./template-layouts.json"); } catch { return {}; } })();

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bySlug = Object.fromEntries(TEMPLATES.map((t) => [t.slug, t]));
const tablesCache = {};
const tablesOf = (t) => (tablesCache[t.slug] = tablesCache[t.slug] || CS.parseCode(t.code));

// Tables in columns: a table sits one column right of every table it points at, so lines mostly run right to left.
// Within a column, tables are ordered by where the tables they point at are (fewer crossings).
function layout(tables, size, gapX, gapY) {
  const byName = Object.fromEntries(tables.map((t) => [t.name, t]));
  const depth = {}, busy = new Set();
  const d = (t) => {
    if (depth[t.name] != null) return depth[t.name];
    if (busy.has(t.name)) return 0; // a cycle: break it here
    busy.add(t.name);
    const parents = [...new Set(t.cols.filter((c) => c.ref && c.ref.table !== t.name && byName[c.ref.table]).map((c) => c.ref.table))];
    depth[t.name] = parents.length ? 1 + Math.max(...parents.map((p) => d(byName[p]))) : 0;
    busy.delete(t.name);
    return depth[t.name];
  };
  tables.forEach(d);
  const cols = [];
  tables.forEach((t) => (cols[depth[t.name]] = cols[depth[t.name]] || []).push(t));
  const pos = {}, rank = {};
  let x = 0;
  cols.forEach((list) => {
    list = list.map((t, i) => {
      const ps = t.cols.filter((c) => c.ref && rank[c.ref.table] != null).map((c) => rank[c.ref.table]);
      return { t, key: ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : i - 1000 };
    }).sort((a, b) => a.key - b.key).map((o) => o.t);
    let y = 0, w = 0;
    list.forEach((t, i) => { const s = size(t); pos[t.name] = { x, y, w: s.w, h: s.h }; rank[t.name] = y + s.h / 2; y += s.h + gapY; w = Math.max(w, s.w); void i; });
    list.forEach((t) => (pos[t.name].w = w));
    x += w + gapX;
  });
  return pos;
}

// ---------- the diagram (SVG) ----------
const ROW = 22, HEAD = 32, CH = 7.4; // row height, header height, width of a character (12px mono)
function diagramSvg(tables) {
  const width = (t) => Math.max(150, Math.ceil(Math.max(t.name.length * 8.4 + 30, ...t.cols.map((c) => (c.name.length + c.type.length + 2) * CH + 52))));
  const pos = layout(tables, (t) => ({ w: width(t), h: HEAD + t.cols.length * ROW + 8 }), 90, 34);
  const P = 20, W = Math.max(...Object.values(pos).map((p) => p.x + p.w)) + 2 * P, H = Math.max(...Object.values(pos).map((p) => p.y + p.h)) + 2 * P;
  const rowY = (t, col) => { const i = t.cols.findIndex((c) => c.name === col); return pos[t.name].y + P + HEAD + (i < 0 ? 0 : i) * ROW + ROW / 2 + 2; };
  const byName = Object.fromEntries(tables.map((t) => [t.name, t]));
  const lines = [], cards = [];
  for (const t of tables) for (const c of t.cols) {
    if (!c.ref || !byName[c.ref.table]) continue;
    const a = pos[t.name], b = pos[c.ref.table], y1 = rowY(t, c.name), y2 = rowY(byName[c.ref.table], c.ref.col);
    let d;
    if (c.ref.table === t.name) { const x = a.x + P + a.w; d = `M${x},${y1} C${x + 36},${y1} ${x + 36},${y2} ${x},${y2}`; }
    else {
      const left = b.x + b.w <= a.x; // the parent is in a column to the left
      const x1 = left ? a.x + P : a.x + P + a.w, x2 = left ? b.x + P + b.w : b.x + P;
      const bend = Math.max(30, Math.abs(x1 - x2) / 2), s = left ? -1 : 1;
      d = `M${x1},${y1} C${x1 + s * bend},${y1} ${x2 - s * bend},${y2} ${x2},${y2}`;
    }
    lines.push(`<path class="rel" d="${d}"><title>${esc(t.name + "." + c.name + " → " + c.ref.table + "." + c.ref.col)}</title></path>`);
  }
  for (const t of tables) {
    const p = pos[t.name], x = p.x + P, y = p.y + P;
    const rows = t.cols.map((c, i) => {
      const ry = y + HEAD + i * ROW + ROW / 2 + 6;
      const mark = c.pk ? `<text class="pk" x="${x + 10}" y="${ry}">PK</text>` : c.ref ? `<text class="fk" x="${x + 10}" y="${ry}">FK</text>` : "";
      return `${mark}<text class="col${c.pk ? " key" : ""}" x="${x + 34}" y="${ry}">${esc(c.name)}</text><text class="type" x="${x + p.w - 10}" y="${ry}" text-anchor="end">${esc(c.type)}${c.notnull || c.pk ? "" : "?"}</text>`;
    }).join("");
    cards.push(`<g class="card"><rect class="box" x="${x}" y="${y}" width="${p.w}" height="${p.h}" rx="8"/><path class="head" d="M${x},${y + 8} a8,8 0 0 1 8,-8 h${p.w - 16} a8,8 0 0 1 8,8 v${HEAD - 8} h-${p.w} z"/><text class="name" x="${x + 12}" y="${y + 21}">${esc(t.name)}</text>${rows}</g>`);
  }
  return `<svg class="erd" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="ER diagram with ${tables.length} tables">${lines.join("")}${cards.join("")}</svg>`;
}

// ---------- the canvas a template opens as ----------
function canvasState(slug) {
  const t = bySlug[slug]; if (!t) return null;
  const tables = tablesOf(t);
  const st = { entities: {}, attrs: {}, links: {}, enums: {} };
  for (const op of CS.planCode(st, tables).ops) if (op.action === "set") st[op.col][op.id] = op.data; else if (op.action === "patch") st[op.col][op.id] = { ...st[op.col][op.id], ...op.data };
  // a table card's height on the canvas (fitted to measured cards: rows, foreign key lines, detail lines, indexes, keys), a bit generous
  const h = (tb) => 92 + tb.cols.reduce((s, c) => s + 27 + (c.ref ? 27 : 0) + (c.default || (c.unique && !c.pk) || c.onDelete ? 19 : 0) + (c.pk ? 21 : 0), 0) + 20 * (tb.indexes || []).length;
  const pos = layout(tables, (tb) => ({ w: 250, h: h(tb) }), 140, 70);
  // positions saved from the canvas's own Tidy up (template-layouts.json: each template opened on a canvas,
  // Tidy up pressed, positions copied); a template whose tables changed since falls back to the column layout
  const saved = LAYOUTS[slug] && tables.every((tb) => LAYOUTS[slug][tb.name]) ? LAYOUTS[slug] : null;
  for (const e of Object.values(st.entities)) {
    if (saved) { [e.x, e.y] = saved[e.name]; continue; }
    if (pos[e.name]) { e.x = Math.round(pos[e.name].x + 40); e.y = Math.round(pos[e.name].y + 40); }
  }
  return { name: t.title.replace(/ database schema$/i, "") + " (template)", ...st };
}

// ---------- pages ----------
const CSS = `
:root { --bg: #eef2f3; --surface: #ffffff; --ink: #1b2630; --muted: #5d6b75; --line: #d5dde0; --accent: #0d7480; --accent-soft: #d8eef0; --pk: #b86a00; --rel: #3f5563; --code: #f6f8f9;
  --font-display: "Space Grotesk", "Segoe UI", system-ui, sans-serif; --font-body: "Inter", "Segoe UI", system-ui, sans-serif; --font-mono: "IBM Plex Mono", ui-monospace, Consolas, monospace; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #12191e; --surface: #1b252c; --ink: #e4ecef; --muted: #93a3ad; --line: #2e3c45; --accent: #4cc0cb; --accent-soft: #173a40; --pk: #f0a640; --rel: #9fb4c0; --code: #151e24; color-scheme: dark; } }
:root[data-theme="dark"] { --bg: #12191e; --surface: #1b252c; --ink: #e4ecef; --muted: #93a3ad; --line: #2e3c45; --accent: #4cc0cb; --accent-soft: #173a40; --pk: #f0a640; --rel: #9fb4c0; --code: #151e24; color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15.5px/1.6 var(--font-body); -webkit-font-smoothing: antialiased; }
a { color: var(--accent); }
.wrap { width: min(1080px, 100%); margin: 0 auto; padding: 0 20px; }
.top { position: sticky; top: 0; z-index: 10; background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(8px); border-bottom: 1px solid color-mix(in srgb, var(--line) 60%, transparent); }
.top .wrap { display: flex; align-items: center; gap: 12px; height: 60px; }
.logo { display: flex; align-items: center; gap: 9px; text-decoration: none; color: var(--ink); font-family: var(--font-display); font-weight: 700; font-size: 19px; }
.logo .brandmark img { width: 28px; height: 28px; display: block; }
.grow { flex: 1; }
.navlink { color: var(--ink); text-decoration: none; font-size: 14px; font-weight: 500; padding: 6px 8px; }
.navlink:hover { color: var(--accent); }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border-radius: 9px; padding: 9px 15px; font: 500 14px var(--font-body); text-decoration: none; border: 1px solid var(--line); background: var(--surface); color: var(--ink); cursor: pointer; white-space: nowrap; }
.btn:hover { border-color: var(--accent); }
.btn.primary { background: var(--accent); border-color: var(--accent); color: var(--surface); font-weight: 600; }
.btn.big { padding: 12px 18px; font-size: 15px; border-radius: 10px; }
.btn:disabled { opacity: .6; cursor: default; }
@media (max-width: 640px) { .top .hide-s { display: none; } }
.crumbs { font-size: 13px; color: var(--muted); margin: 26px 0 6px; }
.crumbs a { color: var(--muted); }
h1 { font-family: var(--font-display); font-size: clamp(28px, 4.2vw, 40px); line-height: 1.15; letter-spacing: -0.015em; margin: 0 0 14px; }
h2 { font-family: var(--font-display); font-size: 23px; margin: 44px 0 12px; letter-spacing: -0.01em; }
h3 { font-family: var(--font-display); font-size: 17px; margin: 22px 0 6px; }
.lede p { max-width: 46em; margin: 0 0 12px; }
.ctas { display: flex; gap: 10px; flex-wrap: wrap; margin: 20px 0 6px; }
.meta { color: var(--muted); font-size: 13.5px; }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; }
.diagram { overflow: auto; padding: 8px; margin-top: 24px; max-height: 78vh; }
.erd { display: block; max-width: none; font-family: var(--font-mono); }
.erd .box { fill: var(--surface); stroke: var(--line); }
.erd .head { fill: var(--accent-soft); }
.erd .name { font: 600 13.5px var(--font-display); fill: var(--ink); }
.erd .col { font-size: 12px; fill: var(--ink); }
.erd .col.key { font-weight: 600; }
.erd .type { font-size: 11.5px; fill: var(--muted); }
.erd .pk { font-size: 10px; font-weight: 600; fill: var(--pk); }
.erd .fk { font-size: 10px; font-weight: 600; fill: var(--accent); }
.erd .rel { fill: none; stroke: var(--rel); stroke-width: 1.4; opacity: .75; }
.erd .rel:hover { stroke: var(--accent); stroke-width: 2.4; opacity: 1; }
.legend { font-size: 12.5px; color: var(--muted); margin: 8px 2px 0; }
.tables { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: 14px; }
.tcard { padding: 14px 16px; }
.tcard h3 { margin: 0 0 4px; font-family: var(--font-mono); font-size: 15px; }
.tcard p { margin: 0 0 10px; font-size: 14px; color: var(--muted); }
.cols { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.cols td { padding: 3px 0; border-top: 1px solid var(--line); vertical-align: top; }
.cols td:first-child { font-family: var(--font-mono); padding-right: 10px; }
.cols td:nth-child(2) { font-family: var(--font-mono); color: var(--muted); padding-right: 10px; white-space: nowrap; }
.cols td:last-child { color: var(--muted); overflow-wrap: anywhere; }
.cols td:first-child { overflow-wrap: anywhere; }
.note { padding: 2px 0; }
.note h3 { margin-top: 18px; }
.note p { margin: 0; max-width: 46em; }
.codebox { position: relative; margin-top: 10px; }
.codebox pre { margin: 0; padding: 16px; overflow: auto; max-height: 520px; background: var(--code); border: 1px solid var(--line); border-radius: 12px; font: 12.5px/1.55 var(--font-mono); }
.codebox .btn { position: absolute; top: 10px; right: 10px; padding: 5px 11px; font-size: 12.5px; }
.tabs { display: flex; gap: 6px; margin-top: 4px; }
.tabs button { border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 999px; padding: 4px 12px; font: 500 13px var(--font-body); cursor: pointer; }
.tabs button[aria-selected="true"] { background: var(--accent); border-color: var(--accent); color: var(--surface); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 14px; margin-top: 18px; }
.tpl { display: block; padding: 16px 18px; text-decoration: none; color: var(--ink); transition: border-color .15s; }
.tpl:hover { border-color: var(--accent); }
.tpl b { font-family: var(--font-display); font-size: 17px; display: block; margin-bottom: 4px; }
.tpl span { color: var(--muted); font-size: 13.5px; display: block; }
.tpl .n { margin-top: 8px; font-size: 12.5px; color: var(--accent); }
.cta { margin: 48px 0 10px; padding: 24px; text-align: center; }
.cta h2 { margin: 0 0 8px; }
.cta p { color: var(--muted); margin: 0 0 16px; }
footer { padding: 30px 0 40px; color: var(--muted); font-size: 13.5px; }
footer .wrap { display: flex; gap: 16px; flex-wrap: wrap; }
footer a { color: var(--muted); }
.msg { color: var(--muted); font-size: 13.5px; min-height: 1.4em; }
`;
const ORIGIN = (host) => "https://" + host;
function page({ host, path, title, description, body, jsonld, script }) {
  const url = ORIGIN(host) + path;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(url)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-48.png" type="image/png" sizes="48x48">
<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Comodel">
<meta property="og:url" content="${esc(url)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${ORIGIN(host)}/og.png">
<meta name="twitter:card" content="summary_large_image">
${(jsonld || []).map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, "\\u003c")}</script>`).join("\n")}
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600&display=swap">
<style>${CSS}</style>
<script src="/theme.js"></script>
</head>
<body>
<header class="top"><div class="wrap">
  <a class="logo" href="/"><span class="brandmark" aria-hidden="true"><img class="mk-l" src="/logo/mark.svg" alt=""><img class="mk-d" src="/logo/mark-dark.svg" alt=""></span>Comodel</a>
  <span class="grow"></span>
  <a class="navlink hide-s" href="/templates">Templates</a>
  <span id="themePick"></span>
  <a class="btn primary" href="/try">Try it free</a>
</div></header>
<main class="wrap">
${body}
</main>
<footer><div class="wrap">
  <span>&copy; ${new Date().getFullYear()} Comodel</span><span class="grow"></span>
  <a href="/">Home</a><a href="/templates">Templates</a><a href="/#pricing">Pricing</a><a href="mailto:support@comodel.app">support@comodel.app</a>
</div></footer>
<script>try { SBTheme.mount(document.getElementById("themePick")); } catch (e) {}</script>
${script ? `<script>${script}</script>` : ""}
</body>
</html>
`;
}

const OPEN_SCRIPT = `
document.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", async () => {
  const msg = document.getElementById("openMsg"); b.disabled = true; msg.textContent = "Opening a copy for you…";
  try {
    const r = await fetch("/api/try", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ template: b.dataset.open }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id || !j.key) throw new Error(j.error || "Couldn't open it. Try again in a moment.");
    const d = JSON.parse(localStorage.getItem("comodel-drafts") || "{}") || {}; d[j.id] = j.key; localStorage.setItem("comodel-drafts", JSON.stringify(d));
    location.href = "/b/" + encodeURIComponent(j.id);
  } catch (e) { msg.textContent = e.message || "Couldn't open it."; b.disabled = false; }
}));
document.querySelectorAll("[data-tab]").forEach((t) => t.addEventListener("click", () => {
  document.querySelectorAll("[data-tab]").forEach((x) => { const on = x === t; x.setAttribute("aria-selected", on); document.getElementById(x.dataset.tab).hidden = !on; });
}));
document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
  const pre = [...document.querySelectorAll(".codebox pre")].find((p) => !p.closest("[hidden]"));
  try { await navigator.clipboard.writeText(pre.textContent); b.textContent = "Copied"; setTimeout(() => (b.textContent = "Copy"), 1500); } catch (e) { b.textContent = "Select and copy"; }
}));`;

function constraintsOf(c) {
  const out = [];
  if (c.pk) out.push("primary key"); else if (c.notnull) out.push("required");
  if (c.unique && !c.pk) out.push("unique");
  if (c.ref) out.push("→ " + c.ref.table + "." + c.ref.col + (c.onDelete ? " (on delete " + c.onDelete + ")" : ""));
  if (c.default) out.push("default " + c.default);
  return out.join(", ");
}

function renderTemplate(slug, host) {
  const t = bySlug[slug]; if (!t) return null;
  const tables = tablesOf(t);
  const sql = CS.migrationSql([], tables).sql.replace(/^-- Migration: .*\n-- Review it.*\n/, "-- " + t.title + " (PostgreSQL), from comodel.app/templates/" + t.slug + "\n");
  const dbml = CF.toDbml(tables);
  const fks = tables.reduce((n, x) => n + x.cols.filter((c) => c.ref).length, 0);
  const others = TEMPLATES.filter((x) => x.slug !== slug);
  const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Comodel</a> › <a href="/templates">Templates</a> › ${esc(t.short)}</nav>
<h1>${esc(t.title)}</h1>
<div class="lede">${t.intro.map((p) => `<p>${esc(p)}</p>`).join("")}</div>
<div class="meta">${tables.length} tables · ${fks} foreign keys${(tables.enums || []).length ? " · " + tables.enums.length + " enum type" + (tables.enums.length === 1 ? "" : "s") : ""} · PostgreSQL</div>
<div class="ctas">
  <button class="btn primary big" type="button" data-open="${esc(t.slug)}">Open and edit this schema</button>
  <a class="btn big" href="#sql">Get the SQL</a>
</div>
<div class="msg" id="openMsg" role="status">Free, no account needed. You get your own copy to change, share and export.</div>

<div class="panel diagram">${diagramSvg(tables)}</div>
<p class="legend">PK primary key · FK foreign key · <code>?</code> can be empty. Lines go from a foreign key to the column it points at.</p>

<h2>The tables</h2>
<div class="tables">
${tables.map((x) => `<section class="panel tcard"><h3 id="t-${esc(x.name)}">${esc(x.name)}</h3><p>${esc(t.tables[x.name] || "")}</p>
<table class="cols"><tbody>${x.cols.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.type)}</td><td>${esc(constraintsOf(c))}</td></tr>`).join("")}</tbody></table>
${(x.indexes || []).length ? `<p style="margin:8px 0 0;font-size:12.5px">Indexes: ${x.indexes.map((ix) => esc((ix.unique ? "unique " : "") + "(" + ix.cols.join(", ") + ")")).join("; ")}</p>` : ""}</section>`).join("\n")}
</div>
${(tables.enums || []).length ? `<h3>Enum types</h3><ul>${tables.enums.map((e) => `<li><code>${esc(e.name)}</code>: ${esc(e.values.join(", "))}</li>`).join("")}</ul>` : ""}

<h2>Design notes</h2>
${t.notes.map(([q, a]) => `<div class="note"><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join("\n")}

<h2 id="sql">SQL and DBML</h2>
<p>Runs as is on PostgreSQL 13+ (and Supabase). The DBML works in dbdiagram.io and other DBML tools.</p>
<div class="tabs" role="tablist"><button type="button" role="tab" data-tab="pg" aria-selected="true">PostgreSQL</button><button type="button" role="tab" data-tab="dbml" aria-selected="false">DBML</button></div>
<div class="codebox"><button class="btn" type="button" data-copy>Copy</button><div id="pg"><pre><code>${esc(sql)}</code></pre></div><div id="dbml" hidden><pre><code>${esc(dbml)}</code></pre></div></div>

<section class="panel cta">
  <h2>Make it yours</h2>
  <p>Open this schema on a canvas, rename and add tables with your team in real time, then export SQL, DBML or an image.</p>
  <button class="btn primary big" type="button" data-open="${esc(t.slug)}">Open and edit this schema</button>
</section>

<h2>More database schema templates</h2>
<div class="grid">${others.map(card).join("")}</div>`;
  return page({
    host, path: "/templates/" + t.slug, title: t.title + " (ER diagram + SQL) – Comodel", description: t.description, body, script: OPEN_SCRIPT,
    jsonld: [
      { "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: [
        { "@type": "ListItem", position: 1, name: "Comodel", item: ORIGIN(host) + "/" },
        { "@type": "ListItem", position: 2, name: "Templates", item: ORIGIN(host) + "/templates" },
        { "@type": "ListItem", position: 3, name: t.title, item: ORIGIN(host) + "/templates/" + t.slug }] },
      { "@context": "https://schema.org", "@type": "TechArticle", headline: t.title, description: t.description, url: ORIGIN(host) + "/templates/" + t.slug, image: ORIGIN(host) + "/og.png", publisher: { "@type": "Organization", name: "Comodel", url: ORIGIN(host) + "/" } },
    ],
  });
}
const card = (x) => `<a class="panel tpl" href="/templates/${esc(x.slug)}"><b>${esc(x.title.replace(/ database schema$/i, ""))}</b><span>${esc(x.description.split(":")[1] ? x.description.split(":")[1].split(".")[0].trim() : x.description)}</span><span class="n">${tablesOf(x).length} tables →</span></a>`;

function renderIndex(host) {
  const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/">Comodel</a> › Templates</nav>
<h1>Database schema templates</h1>
<div class="lede"><p>Ready-made database designs for common apps, each with an ER diagram, every table explained, the reasoning behind the design, and PostgreSQL and DBML to copy.</p>
<p>Open any of them as your own editable canvas, free and without an account, and adapt it with your team.</p></div>
<div class="grid">${TEMPLATES.map(card).join("")}</div>
<section class="panel cta">
  <h2>Starting from scratch?</h2>
  <p>Draw tables and relationships on a shared canvas, or paste your existing SQL or DBML to see it as a diagram.</p>
  <a class="btn primary big" href="/try">Open a blank canvas</a>
</section>`;
  return page({
    host, path: "/templates", title: "Database Schema Templates & ER Diagram Examples – Comodel",
    description: "Free database schema templates with ER diagrams and SQL: e-commerce, chat app, blog, social network, booking system, SaaS, CRM and more. Open and edit any of them online.",
    body,
    jsonld: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: "Database schema templates", url: ORIGIN(host) + "/templates",
      hasPart: TEMPLATES.map((t) => ({ "@type": "TechArticle", headline: t.title, url: ORIGIN(host) + "/templates/" + t.slug })) }],
  });
}

module.exports = { TEMPLATES, renderIndex, renderTemplate, canvasState, diagramSvg, layout };
