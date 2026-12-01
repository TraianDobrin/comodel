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
//   drafts             canvases made without an account (/try) that this browser holds: key(id), add(id, key),
//                      forget(id), claimAll() (signed in: each becomes your own canvas; returns their ids)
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
    api.drafts = { all: () => ({}), key: () => null, add() {}, forget() {}, claimAll: async () => [] };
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
  client.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT" && !api.leaving) toLogin(); });
  api.signOut = async () => { await client.auth.signOut(); toLogin(); };

  // ---------- drafts made without an account: kept in this browser as { canvasId: secretKey } ----------
  const DRAFTS = "comodel-drafts";
  api.drafts = {
    all() { try { return JSON.parse(localStorage.getItem(DRAFTS) || "{}") || {}; } catch { return {}; } },
    key(id) { return (id && this.all()[id]) || null; },
    add(id, key) { try { const a = this.all(); a[id] = key; localStorage.setItem(DRAFTS, JSON.stringify(a)); } catch {} },
    forget(id) { try { const a = this.all(); delete a[id]; localStorage.setItem(DRAFTS, JSON.stringify(a)); } catch {} },
    async claimAll() {
      if (!(await api.session)) return [];
      const done = [];
      for (const [id, key] of Object.entries(this.all())) {
        try {
          const r = await fetch("/api/try/" + encodeURIComponent(id) + "/claim", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + (await api.token()) }, body: JSON.stringify({ key }) });
          if (r.ok) done.push(id);
          if (r.ok || r.status === 403 || r.status === 404 || r.status === 409) this.forget(id); // kept only if it may work later
        } catch {}
      }
      return done;
    },
  };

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
  .acct-link:hover { text-decoration: underline; }
  .acct-link.danger { color: var(--danger, #b3261e); }`;
  // ---------- AI access (MCP): personal access tokens + setup for AI assistants ----------
  const aiCss = `
  .ai-dlg { width: min(620px, calc(100vw - 24px)); max-height: calc(100vh - 32px); border: 1px solid var(--line); border-radius: 12px; padding: 0; background: var(--surface); color: var(--ink); box-shadow: 0 20px 60px rgba(0,0,0,.3); font: 13.5px/1.5 var(--font-body, system-ui); }
  .ai-dlg::backdrop { background: rgba(0,0,0,.35); }
  .ai-in { padding: 18px 20px; display: flex; flex-direction: column; gap: 12px; }
  .ai-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .ai-head h3 { margin: 0; font: 600 17px var(--font-display, system-ui); }
  .ai-x { border: 0; background: transparent; color: var(--muted); font-size: 18px; cursor: pointer; width: 30px; height: 30px; border-radius: 6px; }
  .ai-x:hover { background: var(--accent-soft); color: var(--ink); }
  .ai-dlg p { margin: 0; color: var(--muted); }
  .ai-dlg h4 { margin: 4px 0 0; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); font-weight: 600; }
  .ai-list { display: flex; flex-direction: column; }
  .ai-tok { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid var(--line); flex-wrap: wrap; }
  .ai-tok:first-child { border-top: 0; }
  .ai-tok .n { flex: 1; min-width: 140px; display: flex; flex-direction: column; }
  .ai-tok .n small { color: var(--muted); font-size: 11.5px; }
  .ai-tok code, .ai-code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
  .ai-form { display: flex; gap: 8px; flex-wrap: wrap; }
  .ai-form input { flex: 1; min-width: 180px; border: 1px solid var(--line); border-radius: 6px; padding: 7px 9px; background: var(--bg); color: var(--ink); font: inherit; }
  .ai-new { border: 1px solid var(--accent); background: var(--accent-soft); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .ai-new b { color: var(--ink); }
  .ai-copyrow { display: flex; gap: 8px; align-items: flex-start; }
  .ai-code { flex: 1; min-width: 0; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; white-space: pre-wrap; word-break: break-all; margin: 0; color: var(--ink); }
  .ai-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
  .ai-tabs button { border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 999px; padding: 4px 11px; font: inherit; font-size: 12.5px; cursor: pointer; }
  .ai-tabs button[aria-selected="true"] { background: var(--accent); border-color: var(--accent); color: var(--surface); }
  .ai-dlg .a-btn { border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 6px; padding: 6px 11px; cursor: pointer; font: inherit; white-space: nowrap; }
  .ai-dlg .a-btn:hover { border-color: var(--accent); }
  .ai-dlg .a-btn.primary { background: var(--accent); border-color: var(--accent); color: var(--surface); font-weight: 600; }
  .ai-dlg .a-btn:disabled { opacity: .6; cursor: default; }
  .ai-msg { min-height: 1.2em; font-size: 12.5px; color: var(--accent); }
  .ai-msg.err { color: var(--danger, #b3261e); }
  .ai-dlg .a-btn.danger { background: var(--danger, #b3261e); border-color: var(--danger, #b3261e); color: #fff; font-weight: 600; }
  .ai-dlg ul.del-list { margin: 0; padding-left: 18px; color: var(--ink); max-height: 150px; overflow: auto; }
  .ai-dlg input.del-confirm { border: 1px solid var(--line); border-radius: 6px; padding: 7px 9px; background: var(--bg); color: var(--ink); font: inherit; width: 100%; box-sizing: border-box; }`;
  let aiDlg = null;
  function aiEl(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function aiBtn(text, cls) { const b = aiEl("button", cls || "a-btn", text); b.type = "button"; return b; }
  function copyBtn(getText, say) {
    const b = aiBtn("Copy");
    b.addEventListener("click", () => navigator.clipboard.writeText(getText()).then(() => { b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1500); }, () => say("Select the text and press Ctrl+C to copy.", true)));
    return b;
  }
  const ago = (iso) => { if (!iso) return "never"; const s = (Date.now() - new Date(iso)) / 1000; if (s < 90) return "just now"; if (s < 5400) return Math.round(s / 60) + " min ago"; if (s < 129600) return Math.round(s / 3600) + " h ago"; return Math.round(s / 86400) + " days ago"; };
  function setupSnippets(url, token) {
    return {
      "Claude Code": { where: "Run in a terminal:", text: `claude mcp add --transport http comodel ${url} --header "Authorization: Bearer ${token}"` },
      "Cursor": { where: "Add to ~/.cursor/mcp.json (or the project's .cursor/mcp.json):", text: JSON.stringify({ mcpServers: { comodel: { url, headers: { Authorization: "Bearer " + token } } } }, null, 2) },
      "Claude Desktop": { where: "Settings → Developer → Edit Config, then add (needs Node.js):", text: JSON.stringify({ mcpServers: { comodel: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${AUTH_HEADER}"], env: { AUTH_HEADER: "Bearer " + token } } } }, null, 2) },
      "Other": { where: "Any MCP client that supports remote (Streamable HTTP) servers:", text: `URL:     ${url}\nHeader:  Authorization: Bearer ${token}` },
    };
  }
  function openAiDialog() {
    if (!document.getElementById("ai-css")) { const s = document.createElement("style"); s.id = "ai-css"; s.textContent = aiCss; document.head.appendChild(s); }
    if (!aiDlg) {
      aiDlg = aiEl("dialog", "ai-dlg"); aiDlg.setAttribute("aria-labelledby", "ai-title");
      document.body.appendChild(aiDlg);
      aiDlg.addEventListener("click", (e) => { if (e.target === aiDlg) aiDlg.close(); }); // click outside closes
    }
    const url = location.origin + "/mcp";
    const box = aiEl("div", "ai-in");
    const head = aiEl("div", "ai-head"); const h = aiEl("h3", "", "AI access (MCP)"); h.id = "ai-title";
    const x = aiBtn("×", "ai-x"); x.setAttribute("aria-label", "Close"); x.addEventListener("click", () => aiDlg.close());
    head.append(h, x);
    const intro = aiEl("p", "", "Let an AI assistant (Claude, Cursor, …) read and change your canvases. It acts as you, with your role on each canvas, and its changes show live to everyone. Create a token, then add Comodel to your assistant.");
    const msg = aiEl("div", "ai-msg"); msg.setAttribute("role", "status");
    const say = (t, err) => { msg.textContent = t || ""; msg.className = "ai-msg" + (err ? " err" : ""); };
    const newBox = aiEl("div", "ai-new"); newBox.hidden = true;
    const form = aiEl("form", "ai-form");
    const nameIn = aiEl("input"); nameIn.placeholder = "Token name, e.g. Claude on my laptop"; nameIn.maxLength = 60; nameIn.setAttribute("aria-label", "Token name");
    const create = aiBtn("Create token", "a-btn primary"); create.type = "submit";
    form.append(nameIn, create);
    const listH = aiEl("h4", "", "Your tokens"), list = aiEl("div", "ai-list");
    box.append(head, intro, newBox, aiEl("h4", "", "New token"), form, msg, listH, list);
    aiDlg.textContent = ""; aiDlg.appendChild(box);

    async function load() {
      list.textContent = "";
      try {
        const r = await api.authFetch("/api/tokens"); const j = await r.json(); if (!r.ok) throw new Error(j.error);
        if (!j.tokens.length) list.appendChild(aiEl("p", "", "No tokens yet."));
        for (const t of j.tokens) {
          const row = aiEl("div", "ai-tok"), n = aiEl("span", "n");
          n.append(aiEl("b", "", t.name), aiEl("small", "", t.prefix + "…  ·  created " + ago(t.created_at) + "  ·  last used " + ago(t.last_used_at)));
          const rm = aiBtn("Revoke");
          rm.addEventListener("click", async () => {
            if (rm.dataset.sure !== "1") { rm.dataset.sure = "1"; rm.textContent = "Revoke? Click again"; return; }
            rm.disabled = true;
            const r2 = await api.authFetch("/api/tokens/" + t.id, { method: "DELETE" });
            if (!r2.ok) { rm.disabled = false; return say("Couldn't revoke it. Try again.", true); }
            say("Revoked \"" + t.name + "\". Assistants using it can't get in any more."); load();
          });
          row.append(n, rm); list.appendChild(row);
        }
      } catch (e) { say((e && e.message) || "Couldn't load your tokens.", true); }
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault(); create.disabled = true; say("Creating…");
      try {
        const r = await api.authFetch("/api/tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: nameIn.value }) });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || "Couldn't create a token.");
        nameIn.value = ""; say("");
        // show the token once, with ready-to-paste setup for each assistant
        newBox.textContent = ""; newBox.hidden = false;
        newBox.appendChild(aiEl("div", "", "")).append(aiEl("b", "", "Copy your token now. "), document.createTextNode("You won't see it again; if you lose it, revoke it and make a new one. Keep it secret: anyone with it can change your canvases."));
        const tokRow = aiEl("div", "ai-copyrow"), tokCode = aiEl("pre", "ai-code", j.token);
        tokRow.append(tokCode, copyBtn(() => j.token, say));
        const snippets = setupSnippets(url, j.token), tabs = aiEl("div", "ai-tabs"), where = aiEl("p", ""), snipRow = aiEl("div", "ai-copyrow"), snipCode = aiEl("pre", "ai-code");
        let current = "Claude Code";
        const show = (k) => { current = k; [...tabs.children].forEach((b) => b.setAttribute("aria-selected", String(b.textContent === k))); where.textContent = snippets[k].where; snipCode.textContent = snippets[k].text; };
        Object.keys(snippets).forEach((k) => { const b = aiBtn(k, ""); b.setAttribute("role", "tab"); b.addEventListener("click", () => show(k)); tabs.appendChild(b); });
        tabs.setAttribute("role", "tablist");
        snipRow.append(snipCode, copyBtn(() => snippets[current].text, say));
        newBox.append(tokRow, aiEl("h4", "", "Add Comodel to your assistant"), tabs, where, snipRow);
        show("Claude Code");
        load();
      } catch (err) { say(err.message, true); }
      create.disabled = false;
    });
    load();
    if (!aiDlg.open) aiDlg.showModal();
    nameIn.focus();
  }
  api.openAiAccess = openAiDialog;

  // ---------- delete your account ----------
  let delDlg = null;
  async function openDeleteDialog() {
    if (!document.getElementById("ai-css")) { const st = document.createElement("style"); st.id = "ai-css"; st.textContent = aiCss; document.head.appendChild(st); }
    if (!delDlg) { delDlg = aiEl("dialog", "ai-dlg"); delDlg.setAttribute("aria-labelledby", "del-title"); document.body.appendChild(delDlg); delDlg.addEventListener("click", (e) => { if (e.target === delDlg) delDlg.close(); }); }
    const box = aiEl("div", "ai-in");
    const head = aiEl("div", "ai-head"); const h = aiEl("h3", "", "Delete your account"); h.id = "del-title";
    const x = aiBtn("✕", "ai-x"); x.setAttribute("aria-label", "Close"); x.addEventListener("click", () => delDlg.close());
    head.append(h, x);
    const plan = aiEl("div", ""); plan.appendChild(aiEl("p", "", "Checking your canvases…"));
    const after = aiEl("p", "", "Your comments on shared canvases stay, signed “Deleted user”. Your AI access tokens stop working. This can't be undone.");
    const lab = aiEl("label", "", "Type DELETE to confirm"); lab.style.cssText = "font-size:12px;color:var(--muted)";
    const conf = aiEl("input", "del-confirm"); conf.id = "del-confirm"; conf.autocomplete = "off"; conf.spellcheck = false; lab.htmlFor = "del-confirm";
    const msg = aiEl("div", "ai-msg"); msg.setAttribute("role", "status");
    const acts = aiEl("div", "acct-row"); acts.style.cssText = "display:flex;gap:8px;justify-content:flex-end";
    const cancel = aiBtn("Cancel"); cancel.addEventListener("click", () => delDlg.close());
    const go = aiBtn("Delete my account", "a-btn danger"); go.disabled = true;
    acts.append(cancel, go);
    box.append(head, plan, after, lab, conf, msg, acts);
    delDlg.textContent = ""; delDlg.appendChild(box);
    if (!delDlg.open) delDlg.showModal();
    conf.focus();
    conf.addEventListener("input", () => { go.disabled = conf.value.trim().toUpperCase() !== "DELETE"; });
    conf.addEventListener("keydown", (e) => { if (e.key === "Enter" && !go.disabled) go.click(); });
    // what will happen
    try {
      const r = await api.authFetch("/api/me/delete");
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "");
      plan.textContent = "";
      const list = (title, items, line) => { if (!items.length) return; plan.appendChild(aiEl("h4", "", title)); const ul = aiEl("ul", "del-list"); items.forEach((it) => ul.appendChild(aiEl("li", "", line(it)))); plan.appendChild(ul); };
      list("Deleted with your account (only you are on " + (j.deletes.length === 1 ? "it" : "them") + ")", j.deletes, (c) => c.name);
      list("You'll leave (the others keep " + (j.leaves.length === 1 ? "it" : "them") + ")", j.leaves, (c) => c.name + (c.heirName ? " (" + c.heirName + " becomes admin)" : ""));
      if (!j.deletes.length && !j.leaves.length) plan.appendChild(aiEl("p", "", "You're not on any canvas."));
      if (j.deletes.length) plan.appendChild(aiEl("p", "", "Want to keep something? Export it first (Export → SQL or Comodel code), or share it with someone."));
    } catch (e) { plan.textContent = ""; plan.appendChild(aiEl("p", "", "Couldn't list your canvases. Canvases only you are on are deleted with your account; on shared ones you're removed.")); }
    go.addEventListener("click", async () => {
      go.disabled = true; cancel.disabled = true; msg.className = "ai-msg"; msg.textContent = "Deleting…";
      try {
        const r = await fetch("/api/me", { method: "DELETE", headers: { "Content-Type": "application/json", Authorization: "Bearer " + (await api.token()) }, body: JSON.stringify({ confirm: "delete" }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Couldn't delete your account.");
        api.leaving = true; // signing out below shouldn't send you to the sign-in page
        try { localStorage.removeItem("comodel-drafts"); } catch (e) {}
        await client.auth.signOut({ scope: "local" }).catch(() => {});
        location.replace("/?home&deleted=1");
      } catch (e) { msg.className = "ai-msg err"; msg.textContent = e.message; go.disabled = false; cancel.disabled = false; }
    });
  }
  api.openDeleteAccount = openDeleteDialog;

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
    // AI assistants (MCP): tokens and setup, in a window of its own
    const aiLink = document.createElement("button"); aiLink.type = "button"; aiLink.className = "acct-link"; aiLink.textContent = "AI access (MCP)…";
    aiLink.addEventListener("click", () => { open(false); openAiDialog(); });
    const delLink = document.createElement("button"); delLink.type = "button"; delLink.className = "acct-link danger"; delLink.textContent = "Delete account…";
    delLink.addEventListener("click", () => { open(false); openDeleteDialog(); });
    menu.append(top, document.createElement("hr"), nameLabel, nameIn, colorLabel, colors, document.createElement("hr"), pass, aiLink, delLink, msg, row);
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
