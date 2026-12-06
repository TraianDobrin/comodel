// Time on this page, for the site's own visit stats (/stats): how long the page was on screen (a hidden tab doesn't
// count). Sent when the page opens, every 30 seconds while you look at it, and when you leave. No content, no
// address details: a random id for this page view, the path and a number of seconds.
(function () {
  if (navigator.webdriver) return; // automated browsers
  var pv = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 6);
  var shownAt = document.visibilityState === "visible" ? Date.now() : 0, total = 0, sent = -1;
  function secs() { return Math.round((total + (shownAt ? Date.now() - shownAt : 0)) / 1000); }
  function pause() { if (shownAt) { total += Date.now() - shownAt; shownAt = 0; } }
  function send() {
    var s = secs(); if (s === sent) return; sent = s;
    var body = JSON.stringify({ pv: pv, path: location.pathname, secs: s });
    try {
      if (!(navigator.sendBeacon && navigator.sendBeacon("/api/stay", new Blob([body], { type: "text/plain" }))))
        fetch("/api/stay", { method: "POST", body: body, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(function () {});
    } catch (e) { /* stats only */ }
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") { pause(); send(); } else if (!shownAt) shownAt = Date.now(); });
  addEventListener("pagehide", function () { pause(); send(); });
  setInterval(function () { if (shownAt) send(); }, 30000);
  send();
})();
