// Shared sign-in helper for Comodel pages.
// Needs, before it: the supabase-js UMD script (global `supabase`) and /config.js (window.SB_CONFIG).
// window.SBAuth:
//   enabled            accounts are on (the server has Supabase Auth configured)
//   session            Promise -> the session, or null when not signed in (never redirects)
//   signedIn           Promise -> the session (redirects to /login if not signed in)
//   ready              Promise -> { session, profile } once signed in (redirects to /login if not)
//   profileIfSignedIn() Promise -> { session, profile }, or null for someone not signed in
//   token()            Promise -> current access token (refreshed automatically)
//   profile            the signed-in person's profile { id, display_name, color, avatar_url, email }
//   authFetch(url, o)  fetch with the sign-in token attached
//   mountMenu(el, { onProfileChange })  draws the account button + menu into el
//   signOut()
(() => {
  const cfg = window.SB_CONFIG || {};
  const enabled = !!(cfg.url && cfg.key && window.supabase);
  const api = { enabled, profile: null, client: null };
  window.SBAuth = api;

  if (!enabled) {
    api.session = Promise.resolve(null);
    api.signedIn = Promise.resolve(null);
    api.profileIfSignedIn = async () => null;
    api.ready = Promise.resolve({ session: null, profile: null });
    api.token = async () => null;
    api.authFetch = (url, o) => fetch(url, o);
    api.mountMenu = () => {};
    api.signOut = async () => {};
    return;
  }

  const client = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true } });
  api.client = client;
  const toLogin = () => { location.replace("/login?next=" + encodeURIComponent(location.pathname + location.search)); };

  api.token = async () => { const { data } = await client.auth.getSession(); return data.session ? data.session.access_token : null; };
  api.authFetch = async (url, o = {}) => {
    const t = await api.token();
    const r = await fetch(url, { ...o, headers: { ...(o.headers || {}), Authorization: "Bearer " + t } });
    if (r.status === 401) toLogin();
    return r;
  };
  async function loadProfile(session) {
    const { data } = await client.from("profiles").select("id,display_name,color,avatar_url").eq("id", session.user.id).maybeSingle();
    api.profile = Object.assign({ id: session.user.id, display_name: (session.user.email || "").split("@")[0], color: "#0d7480", avatar_url: null }, data || {}, { email: session.user.email });
    return api.profile;
  }
  // signedIn: resolves as soon as we know you're signed in (data can start loading right away);
  // ready: also has your profile (for the account menu).
  // signedIn and ready only redirect when a page asks for them (the board page lets guests in via a shared link).
  api.session = client.auth.getSession().then(({ data }) => data.session || null, () => null);
  let signedInP = null, readyP = null;
  Object.defineProperty(api, "signedIn", { get: () => signedInP || (signedInP = api.session.then((s) => {
    if (!s) { toLogin(); return new Promise(() => {}); } // stop the page here while it redirects
    return s;
  })) });
  Object.defineProperty(api, "ready", { get: () => readyP || (readyP = api.signedIn.then(async (session) => ({ session, profile: await loadProfile(session) }))) });
  api.profileIfSignedIn = () => api.session.then(async (s) => (s ? { session: s, profile: await loadProfile(s) } : null));
  client.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") toLogin(); });
  api.signOut = async () => { await client.auth.signOut(); toLogin(); };

  // ---------- account button + menu ----------
  const COLORS = ["#0d7480", "#1d6fb8", "#7a4fd1", "#a21caf", "#b3261e", "#c2410c", "#b86a00", "#2f7d32"];
  const initials = (name) => String(name || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const css = `
  .acct { position: relative; }
  .acct-btn { width: 32px; height: 32px; border-radius: 50%; border: 2px solid var(--surface); box-shadow: 0 0 0 1px var(--line); color: #fff; font: 600 12px var(--font-body, system-ui); cursor: pointer; display: grid; place-items: center; }
  .acct-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .acct-menu { position: absolute; right: 0; top: calc(100% + 8px); z-index: 50; width: 260px; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 10px 30px rgba(0,0,0,.18); padding: 12px; display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
  .acct-who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .acct-who b { font-family: var(--font-display, system-ui); font-size: 15px; overflow-wrap: anywhere; }
  .acct-who span { color: var(--muted); overflow-wrap: anywhere; }
  .acct-menu label { font-size: 11px; letter-spacing: .05em; text-transform: uppercase; color: var(--muted); }
  .acct-menu input[type=text] { border: 1px solid var(--line); border-radius: 6px; padding: 7px 9px; background: var(--bg); color: var(--ink); font: inherit; }
  .acct-colors { display: flex; flex-wrap: wrap; gap: 6px; }
  .acct-colors button { width: 22px; height: 22px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; }
  .acct-colors button[aria-pressed=true] { border-color: var(--ink); }
  .acct-row { display: flex; gap: 8px; justify-content: space-between; align-items: center; }
  .acct-menu .a-btn { border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 6px; padding: 6px 10px; cursor: pointer; font: inherit; }
  .acct-menu .a-btn.primary { background: var(--accent); border-color: var(--accent); color: var(--surface); font-weight: 600; }
  .acct-menu .a-msg { font-size: 12px; color: var(--muted); min-height: 1em; }
  .acct-menu hr { border: 0; border-top: 1px solid var(--line); margin: 0; width: 100%; }`;
  api.mountMenu = (host, opts = {}) => {
    if (!host || !api.profile) return;
    if (!document.getElementById("acct-css")) { const s = document.createElement("style"); s.id = "acct-css"; s.textContent = css; document.head.appendChild(s); }
    host.classList.add("acct");
    host.textContent = "";
    const btn = document.createElement("button");
    btn.className = "acct-btn"; btn.type = "button"; btn.setAttribute("aria-haspopup", "true"); btn.setAttribute("aria-expanded", "false");
    const paint = () => { btn.style.background = api.profile.color; btn.textContent = initials(api.profile.display_name); btn.title = api.profile.display_name + " (" + api.profile.email + ")"; };
    paint();
    const menu = document.createElement("div"); menu.className = "acct-menu"; menu.hidden = true;
    const who = document.createElement("div"); who.className = "acct-who";
    const whoName = document.createElement("b"), whoMail = document.createElement("span");
    who.append(whoName, whoMail);
    const nameLabel = document.createElement("label"); nameLabel.textContent = "Display name"; nameLabel.htmlFor = "acct-name";
    const nameIn = document.createElement("input"); nameIn.type = "text"; nameIn.id = "acct-name"; nameIn.maxLength = 60;
    const colorLabel = document.createElement("label"); colorLabel.textContent = "Color";
    const colors = document.createElement("div"); colors.className = "acct-colors";
    let pick = api.profile.color;
    const swatches = COLORS.map((c) => { const s = document.createElement("button"); s.type = "button"; s.style.background = c; s.setAttribute("aria-label", "Color " + c); s.addEventListener("click", () => { pick = c; swatches.forEach((x) => x.setAttribute("aria-pressed", x === s ? "true" : "false")); }); colors.appendChild(s); return s; });
    const msg = document.createElement("div"); msg.className = "a-msg"; msg.setAttribute("role", "status");
    const save = document.createElement("button"); save.type = "button"; save.className = "a-btn primary"; save.textContent = "Save profile";
    const out = document.createElement("button"); out.type = "button"; out.className = "a-btn"; out.textContent = "Sign out";
    const row = document.createElement("div"); row.className = "acct-row"; row.append(out, save);
    menu.append(who, document.createElement("hr"), nameLabel, nameIn, colorLabel, colors, msg, row);
    host.append(btn, menu);
    const fill = () => {
      whoName.textContent = api.profile.display_name; whoMail.textContent = api.profile.email || "";
      nameIn.value = api.profile.display_name; pick = api.profile.color;
      swatches.forEach((s) => s.setAttribute("aria-pressed", s.style.background && COLORS[swatches.indexOf(s)] === pick ? "true" : "false"));
      msg.textContent = "";
    };
    const open = (o) => {
      menu.hidden = !o; btn.setAttribute("aria-expanded", o ? "true" : "false");
      if (!o) return;
      const r = host.getBoundingClientRect(); // open toward the side with room
      const toRight = r.right - menu.offsetWidth < 8;
      menu.style.left = toRight ? "0" : "auto"; menu.style.right = toRight ? "auto" : "0";
      fill(); nameIn.focus();
    };
    btn.addEventListener("click", () => open(menu.hidden));
    document.addEventListener("pointerdown", (e) => { if (!host.contains(e.target)) open(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { open(false); btn.focus(); } });
    nameIn.addEventListener("keydown", (e) => { if (e.key === "Enter") save.click(); });
    out.addEventListener("click", () => api.signOut());
    save.addEventListener("click", async () => {
      const display_name = nameIn.value.trim().slice(0, 60);
      if (!display_name) { msg.textContent = "Enter a name."; return; }
      save.disabled = true; msg.textContent = "Saving…";
      const { error } = await client.from("profiles").update({ display_name, color: pick, updated_at: new Date().toISOString() }).eq("id", api.profile.id);
      save.disabled = false;
      if (error) { msg.textContent = "Couldn't save. Try again."; return; }
      Object.assign(api.profile, { display_name, color: pick });
      paint(); fill(); msg.textContent = "Saved.";
      if (opts.onProfileChange) opts.onProfileChange(api.profile);
    });
  };
})();
