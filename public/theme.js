// Themes for every Comodel page. Load it in <head> so the chosen theme applies before the page paints.
// The choice is per person and kept in this browser (localStorage "schemaboard.theme").
// window.SBTheme.mount(el) draws the theme button + menu into el.
(() => {
  const KEY = "schemaboard.theme";
  // Each theme sets the same color tokens the pages use. "system" follows the computer's light/dark setting.
  const THEMES = [
    { id: "system", name: "System", hint: "Follows your computer" },
    { id: "light", name: "Light", dark: false, c: { bg: "#eef2f3", grid: "#c9d3d6", surface: "#ffffff", ink: "#1b2630", muted: "#5d6b75", line: "#d5dde0", accent: "#0d7480", "accent-soft": "#d8eef0", pk: "#b86a00", "pk-soft": "#fbf0e0", danger: "#b3261e", rel: "#3f5563" } },
    { id: "dark", name: "Dark", dark: true, c: { bg: "#12191e", grid: "#26333b", surface: "#1b252c", ink: "#e4ecef", muted: "#93a3ad", line: "#2e3c45", accent: "#4cc0cb", "accent-soft": "#173a40", pk: "#f0a640", "pk-soft": "#33281a", danger: "#ff8a80", rel: "#9fb4c0" } },
    { id: "blueprint", name: "Blueprint", dark: true, c: { bg: "#0d2742", grid: "#1d4268", surface: "#12345a", ink: "#e8f1fb", muted: "#9db6d1", line: "#2a5583", accent: "#6fd3ff", "accent-soft": "#1b4a73", pk: "#ffcf66", "pk-soft": "#3a3420", danger: "#ff9a9a", rel: "#a9cdf0" } },
    { id: "forest", name: "Forest", dark: true, c: { bg: "#0f1a14", grid: "#22342a", surface: "#16241c", ink: "#e3efe7", muted: "#95ad9f", line: "#2a3d32", accent: "#6fcf97", "accent-soft": "#1d3a2a", pk: "#e9b949", "pk-soft": "#33301b", danger: "#ff8a80", rel: "#a5c4b1" } },
    { id: "lavender", name: "Lavender", dark: false, c: { bg: "#f2f1f8", grid: "#d6d3e4", surface: "#ffffff", ink: "#221f33", muted: "#615d78", line: "#dcd9e8", accent: "#5b47c9", "accent-soft": "#e7e3fb", pk: "#b4570f", "pk-soft": "#fbeee2", danger: "#b3261e", rel: "#4d4866" } },
    { id: "contrast", name: "High contrast", dark: true, c: { bg: "#000000", grid: "#2b2b2b", surface: "#0b0b0b", ink: "#ffffff", muted: "#d0d0d0", line: "#8a8a8a", accent: "#ffd400", "accent-soft": "#332b00", pk: "#ff9f1a", "pk-soft": "#2e1f00", danger: "#ff6b6b", rel: "#e6e6e6" } },
  ];
  // Doubled :root so these beat each page's own light/dark rules whatever order the styles load in.
  const css = THEMES.filter((t) => t.c).map((t) =>
    `:root:root[data-theme="${t.id}"]{${Object.entries(t.c).map(([k, v]) => `--${k}:${v}`).join(";")};color-scheme:${t.dark ? "dark" : "light"}}`).join("\n");
  // The logo comes in a light and a dark version; show the one that fits the theme in use.
  const DARK = THEMES.filter((t) => t.dark).map((t) => t.id);
  const logoCss = `
.brandmark { display: inline-flex; vertical-align: -4px; margin-right: 8px; flex: none; }
.brandmark img { width: 20px; height: 20px; display: block; }
.brandmark .mk-d { display: none; }
@media (prefers-color-scheme: dark) { :root:not([data-theme]) .brandmark .mk-l { display: none; } :root:not([data-theme]) .brandmark .mk-d { display: block; } }
${DARK.map((d) => `:root[data-theme="${d}"] .brandmark .mk-l`).join(",")} { display: none; }
${DARK.map((d) => `:root[data-theme="${d}"] .brandmark .mk-d`).join(",")} { display: block; }`;
  const style = document.createElement("style"); style.id = "sb-themes"; style.textContent = css + "\n" + logoCss;
  document.head.appendChild(style);

  const read = () => { try { return localStorage.getItem(KEY) || "system"; } catch { return "system"; } };
  function apply(id) {
    const t = THEMES.find((x) => x.id === id) ? id : "system";
    if (t === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", t);
    return t;
  }
  let current = apply(read());

  // ---------- theme button + menu ----------
  const menuCss = `
  .thm { position: relative; display: inline-flex; }
  .thm-btn { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); color: var(--ink); display: grid; place-items: center; cursor: pointer; }
  .thm-btn:hover { border-color: var(--accent); }
  .thm-btn:focus-visible, .thm-item:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .thm-menu { position: absolute; right: 0; top: calc(100% + 8px); z-index: 60; width: 220px; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.2); padding: 6px; display: flex; flex-direction: column; gap: 2px; }
  .thm-title { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); padding: 6px 8px 4px; }
  .thm-item { display: flex; align-items: center; gap: 10px; border: 0; background: transparent; color: var(--ink); text-align: left; padding: 7px 8px; border-radius: 7px; cursor: pointer; font: 13px var(--font-body, system-ui); }
  .thm-item:hover { background: var(--accent-soft); }
  .thm-sw { width: 28px; height: 20px; border-radius: 5px; border: 1px solid var(--line); flex: none; position: relative; overflow: hidden; }
  .thm-sw i { position: absolute; right: 3px; bottom: 3px; width: 10px; height: 10px; border-radius: 50%; }
  .thm-name { flex: 1; }
  .thm-name small { display: block; color: var(--muted); font-size: 11px; }
  .thm-check { width: 14px; color: var(--accent); font-weight: 700; }`;
  function mount(host) {
    if (!host) return;
    if (!document.getElementById("thm-css")) { const s = document.createElement("style"); s.id = "thm-css"; s.textContent = menuCss; document.head.appendChild(s); }
    host.classList.add("thm"); host.textContent = "";
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "thm-btn"; btn.title = "Theme"; btn.setAttribute("aria-label", "Change theme"); btn.setAttribute("aria-haspopup", "true"); btn.setAttribute("aria-expanded", "false");
    // palette icon
    btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.6-.8 1.6-1.6 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.7-1.6 1.6-1.6H16a5 5 0 0 0 5-5c0-4.1-4-7.4-9-7.4z"/><circle cx="7.5" cy="11" r="1.2" fill="currentColor"/><circle cx="10.5" cy="7.5" r="1.2" fill="currentColor"/><circle cx="15" cy="7.5" r="1.2" fill="currentColor"/></svg>';
    const menu = document.createElement("div"); menu.className = "thm-menu"; menu.hidden = true; menu.setAttribute("role", "menu");
    const title = document.createElement("div"); title.className = "thm-title"; title.textContent = "Theme"; menu.appendChild(title);
    const items = THEMES.map((t) => {
      const it = document.createElement("button"); it.type = "button"; it.className = "thm-item"; it.setAttribute("role", "menuitemradio");
      const sw = document.createElement("span"); sw.className = "thm-sw";
      if (t.c) { sw.style.background = t.c.bg; const dot = document.createElement("i"); dot.style.background = t.c.accent; sw.appendChild(dot); }
      else { sw.style.background = "linear-gradient(135deg, #eef2f3 50%, #12191e 50%)"; }
      const nm = document.createElement("span"); nm.className = "thm-name"; nm.textContent = t.name;
      if (t.hint) { const s = document.createElement("small"); s.textContent = t.hint; nm.appendChild(s); }
      const ck = document.createElement("span"); ck.className = "thm-check"; ck.setAttribute("aria-hidden", "true");
      it.append(sw, nm, ck);
      it.addEventListener("click", () => { set(t.id); open(false); btn.focus(); });
      menu.appendChild(it);
      return [t.id, it, ck];
    });
    const paint = () => items.forEach(([id, it, ck]) => { const on = id === current; ck.textContent = on ? "✓" : ""; it.setAttribute("aria-checked", on ? "true" : "false"); });
    const open = (o) => {
      menu.hidden = !o; btn.setAttribute("aria-expanded", o ? "true" : "false");
      if (!o) return;
      // open toward the side with room (the button can sit at either end when the header wraps)
      const r = host.getBoundingClientRect();
      const toRight = r.right - menu.offsetWidth < 8;
      menu.style.left = toRight ? "0" : "auto"; menu.style.right = toRight ? "auto" : "0";
      paint(); (items.find(([id]) => id === current) || items[0])[1].focus();
    };
    btn.addEventListener("click", () => open(menu.hidden));
    document.addEventListener("pointerdown", (e) => { if (!host.contains(e.target)) open(false); });
    menu.addEventListener("keydown", (e) => {
      const list = items.map(([, it]) => it), i = list.indexOf(document.activeElement);
      if (e.key === "Escape") { open(false); btn.focus(); }
      else if (e.key === "ArrowDown") { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
    });
    host.append(btn, menu);
  }
  function set(id) {
    current = apply(id);
    try { localStorage.setItem(KEY, current); } catch {}
  }
  // keep other open tabs of the site in step
  window.addEventListener("storage", (e) => { if (e.key === KEY) current = apply(e.newValue || "system"); });
  window.SBTheme = { mount, set, get: () => current, themes: THEMES.map((t) => ({ id: t.id, name: t.name })) };
})();
