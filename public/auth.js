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
  const GOOGLE_PHOTO = /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\/[^\s"'<>]{1,1000}$/i;
  async function loadProfile(session) {
    const u = session.user;
    const { data } = await client.from("profiles").select("id,display_name,color,avatar_url").eq("id", u.id).maybeSingle();
    const providers = (u.app_metadata && (u.app_metadata.providers || [u.app_metadata.provider])) || [];
    api.profile = Object.assign({ id: u.id, display_name: (u.email || "").split("@")[0], color: "#0d7480", avatar_url: null }, data || {}, { email: u.email, providers: providers.filter(Boolean) });
    // signed in with Google but no photo yet (e.g. an email account that added Google later): use Google's photo
    const photo = (u.user_metadata && (u.user_metadata.avatar_url || u.user_metadata.picture)) || "";
    if (data && !data.avatar_url && GOOGLE_PHOTO.test(photo)) {
      const { error } = await client.from("profiles").update({ avatar_url: photo, updated_at: new Date().toISOString() }).eq("id", u.id);
      if (!error) api.profile.avatar_url = photo;
    }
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
  .acct-menu hr { border: 0; border-top: 1px solid var(--line); margin: 0; width: 100%; }
  .acct-btn { overflow: hidden; padding: 0; }
  .acct-menu { max-width: calc(100vw - 16px); }
  .acct-btn img, .acct-big img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .acct-top { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .acct-big { width: 44px; height: 44px; border-radius: 50%; flex: none; display: grid; place-items: center; color: #fff; font: 600 15px var(--font-body, system-ui); overflow: hidden; }
  .acct-via { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
  .acct-pass { display: flex; flex-direction: column; gap: 8px; }
  .acct-pass input { border: 1px solid var(--line); border-radius: 6px; padding: 7px 9px; background: var(--bg); color: var(--ink); font: inherit; }
  .acct-link { border: 0; background: transparent; color: var(--accent); padding: 0; cursor: pointer; font: inherit; font-size: 12.5px; align-self: flex-start; }
  .acct-link:hover { text-decoration: underline; }`;
  api.mountMenu = (host, opts = {}) => {
    if (!host || !api.profile) return;
    if (!document.getElementById("acct-css")) { const s = document.createElement("style"); s.id = "acct-css"; s.textContent = css; document.head.appendChild(s); }
    host.classList.add("acct");
    host.textContent = "";
    const btn = document.createElement("button");
    btn.className = "acct-btn"; btn.type = "button"; btn.setAttribute("aria-haspopup", "true"); btn.setAttribute("aria-expanded", "false");
    // a circle with your photo (Google) or your initials on your color
    const face = (node) => {
      node.textContent = ""; node.style.background = api.profile.color;
      if (GOOGLE_PHOTO.test(api.profile.avatar_url || "")) {
        const img = document.createElement("img"); img.alt = ""; img.referrerPolicy = "no-referrer";
        img.onerror = () => { img.remove(); node.textContent = initials(api.profile.display_name); };
        img.src = api.profile.avatar_url; node.appendChild(img);
      } else node.textContent = initials(api.profile.display_name);
    };
    const paint = () => { face(btn); btn.title = api.profile.display_name + " (" + api.profile.email + ")"; };
    paint();
    const menu = document.createElement("div"); menu.className = "acct-menu"; menu.hidden = true;
    const top = document.createElement("div"); top.className = "acct-top";
    const big = document.createElement("span"); big.className = "acct-big"; big.setAttribute("aria-hidden", "true");
    const who = document.createElement("div"); who.className = "acct-who";
    const whoName = document.createElement("b"), whoMail = document.createElement("span");
    const via = document.createElement("span"); via.className = "acct-via";
    who.append(whoName, whoMail, via);
    top.append(big, who);
    // password: change it (email accounts) or add one (Google-only accounts, to also sign in with email)
    const pass = document.createElement("div"); pass.className = "acct-pass";
    const passToggle = document.createElement("button"); passToggle.type = "button"; passToggle.className = "acct-link";
    const passIn = document.createElement("input"); passIn.type = "password"; passIn.autocomplete = "new-password"; passIn.placeholder = "New password (8+ characters)"; passIn.minLength = 8; passIn.hidden = true; passIn.setAttribute("aria-label", "New password");
    const passSave = document.createElement("button"); passSave.type = "button"; passSave.className = "a-btn"; passSave.textContent = "Save password"; passSave.hidden = true;
    pass.append(passToggle, passIn, passSave);
    passToggle.addEventListener("click", () => { const show = passIn.hidden; passIn.hidden = passSave.hidden = !show; if (show) passIn.focus(); });
    passIn.addEventListener("keydown", (e) => { if (e.key === "Enter") passSave.click(); });
    passSave.addEventListener("click", async () => {
      if (passIn.value.length < 8) { msg.textContent = "Use at least 8 characters."; return; }
      passSave.disabled = true; msg.textContent = "Saving password…";
      const { error } = await client.auth.updateUser({ password: passIn.value });
      passSave.disabled = false;
      if (error) { msg.textContent = /same|different/i.test(error.message) ? "That's already your password." : /weak|short|least/i.test(error.message) ? error.message : "Couldn't save the password. Try again."; return; }
      passIn.value = ""; passIn.hidden = passSave.hidden = true;
      if (!api.profile.providers.includes("email")) api.profile.providers.push("email");
      fill(); msg.textContent = "Password saved.";
    });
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
    menu.append(top, document.createElement("hr"), nameLabel, nameIn, colorLabel, colors, document.createElement("hr"), pass, msg, row);
    host.append(btn, menu);
    const fill = () => {
      whoName.textContent = api.profile.display_name; whoMail.textContent = api.profile.email || "";
      face(big);
      const p = api.profile.providers, g = p.includes("google"), e = p.includes("email");
      via.textContent = g && e ? "Signs in with Google or email" : g ? "Signs in with Google" : "Signs in with email and password";
      passToggle.textContent = e ? "Change password" : "Add a password (to also sign in with email)";
      passIn.hidden = passSave.hidden = true; passIn.value = "";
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
