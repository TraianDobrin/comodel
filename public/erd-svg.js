// ER diagram as SVG text, from a list of tables (the shape ComodelSchema.parseCode / ComodelFormats.fromSql return).
// Used by the server (template pages) and in the browser (the SQL to ER diagram page). Colours come from CSS classes
// (.erd .box, .head, .name, .col, .type, .pk, .fk, .rel), so the page decides how it looks.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api; else root.ComodelErd = api;
})(typeof self !== "undefined" ? self : this, function () {
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]);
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

const ROW = 22, HEAD = 32, CH = 7.4; // row height, header height, width of a character (12px mono)
function diagramSvg(tables) {
  if (!tables || !tables.length) return `<svg class="erd" viewBox="0 0 300 60" width="300" height="60" role="img" aria-label="Empty ER diagram"></svg>`;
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
return { layout, diagramSvg };
});
