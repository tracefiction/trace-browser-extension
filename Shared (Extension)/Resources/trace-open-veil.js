(function () {
  var TRACE_OPEN_MARK = "#trace-open";
  var TRACE_OPEN_VEIL_ID = "trace-open-veil";
  var TRACE_OPEN_JUST_OPENED_MS = 10000;
  var TRACE_OPEN_VEIL_LONGEST_MS = 1200;

  try {
    if (window.top !== window || location.hash !== TRACE_OPEN_MARK) return;
    if (history.length > 1 || document.referrer) return;
    if (document.prerendering === true) return;
    var since =
      typeof performance !== "undefined" && performance && typeof performance.now === "function"
        ? performance.now()
        : NaN;
    if (!Number.isFinite(since) || since > TRACE_OPEN_JUST_OPENED_MS) return;
    var root = document.documentElement;
    if (!root || document.getElementById(TRACE_OPEN_VEIL_ID)) return;

    var veil = document.createElement("style");
    veil.id = TRACE_OPEN_VEIL_ID;
    veil.textContent = "html,html *{visibility:hidden!important}";
    var timer = null;
    var lift = function () {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      try {
        window.removeEventListener("pageshow", restored);
      } catch (_) {
      }
      if (veil.parentNode) veil.parentNode.removeChild(veil);
    };
    var restored = function (event) {
      if (event && event.persisted === true) lift();
    };
    timer = setTimeout(lift, TRACE_OPEN_VEIL_LONGEST_MS);
    window.addEventListener("pageshow", restored);
    root.appendChild(veil);
  } catch (_) {
  }
})();
