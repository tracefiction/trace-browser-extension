(function () {
  "use strict";
  var MESSAGE = "TRACE_AO3_HISTORY_IMPORT";
  var POLL_MS = 2000;
  var extension = globalThis.browser || globalThis.chrome;
  if (!extension || !extension.runtime || !globalThis.document) return;

  function plural(count, one, many) {
    return count.toLocaleString("en") + " " + (count === 1 ? one : many);
  }

  function about(ms) {
    var minutes = Math.round(ms / 60000);
    return minutes < 1 ? "less than a minute" : plural(minutes, "minute", "minutes");
  }

  var PAUSED = {
    signed_out: ["Sign in to AO3 in this tab, then tap Continue.", true],
    challenge: ["AO3 wants to check this browser. Open any AO3 page, finish the check, then tap Continue.", true],
    rate_limited: ["AO3 asked Trace to slow down several times. Wait a while, then tap Continue.", true],
    unavailable: ["AO3 isn’t answering properly right now. Tap Continue later.", true],
    server_error: ["AO3 isn’t answering properly right now. Tap Continue later.", true],
    incomplete_page: ["AO3 isn’t answering properly right now. Tap Continue later.", true],
    empty_page: ["AO3 isn’t answering properly right now. Tap Continue later.", true],
    retry_later: ["AO3 asked Trace to wait a while. Tap Continue later; Trace waits until AO3 is ready.", true],
    network: ["Trace lost its connection. Check it, then tap Continue.", true],
    history_empty: ["Your AO3 History is empty or turned off. You can turn it on in AO3’s Preferences.", false],
    history_off: ["Your AO3 History is turned off. Turn it on in AO3’s Preferences, then tap Continue.", true],
    storage_full: ["This device has no room to keep more. Free some space, then tap Continue.", true],
    storage_write_failed: ["Trace couldn’t keep what it found. Tap Continue to try again.", true],
    tab_gone: ["Open AO3 and tap Continue.", true],
    tab_not_ao3: ["Open AO3 and tap Continue.", true],
    tab_no_result: ["Open AO3 and tap Continue.", true],
    no_site_access: ["Trace isn’t allowed on AO3. Allow it, then tap Continue.", true],
    page_limit: ["Trace stopped at its page limit. The stories it found are kept.", false],
  };
  var STAY = "Stay on this AO3 tab. If you switch tabs or apps, Trace waits and carries on when you’re back.";
  var CANT_READ = "Trace can’t read AO3’s History right now. Nothing was added to your Library.";

  var START_ERROR = {
    no_site_access: "Allow Trace on AO3 first, then try again.",
    open_ao3_first: "Open AO3 in this tab first, then try again.",
    signed_out: "Sign in to AO3 in this tab first, then try again.",
    username_unclear: "Trace couldn’t tell which AO3 account is signed in here.",
    not_connected: "Connect Trace first, then try again.",
    already_started: "Trace is already reading your History.",
    storage_full: "This device has no room to keep your History.",
    storage_write_failed: "Trace couldn’t keep your History on this device. Try again.",
    review_not_ready: "Trace hasn’t found any stories to review yet.",
    history_handoff_unavailable: "Trace couldn’t pass your History to the app. Open Trace to check you’re connected, then try again.",
    not_authenticated: "Connect Trace first, then try again.",
  };
  var HANDOFF_FAILED_ON_WEB = "Trace couldn’t open your History in Trace. Check Trace is connected, then try again.";

  var WAITING = {
    slow_down: "AO3 asked Trace to slow down. Trying again in ",
    ao3_unwell: "AO3 isn’t answering. Trace will try again shortly.",
    network: "No connection. Trace will try again shortly.",
    save: "Waiting while Trace saves your story.",
  };

  var agent = (globalThis.navigator && globalThis.navigator.userAgent) || "";
  var DEVICE = /iPhone/.test(agent) ? "this iPhone" : /iPad/.test(agent) ? "this iPad" : "this device";

  var lastView = null;
  var startable = false;
  var mode = "auto";
  var busy = false;
  var busyAction = "";
  var note = "";
  var poll = null;
  var handoff = null;

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function button(className, label, onClick) {
    var node = element("button", className, label);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  var style = element("style");
  style.textContent = [
    ".popup-history{display:grid;gap:0}",
    ".popup-history[hidden],.popup-history [hidden]{display:none}",
    ".popup-history-card{display:grid;gap:4px;margin-top:14px;padding-top:14px;border-top:1px solid var(--rule)}",
    ".popup-history-card .popup-status{font-size:1em}",
    ".popup-history-track{height:3px;margin:6px 0 2px;border-radius:2px;background:var(--rule);overflow:hidden}",
    ".popup-history-fill{height:100%;width:0;border-radius:2px;background:var(--action);transition:width .3s}",
    // The popup's own buttons, as a ladder: primary, raised secondary, then a
    // text tertiary. The ladder keeps room for all three while a History is
    // being read, so Settings below stays put as the buttons change.
    ".popup-history-buttons{display:flex;flex-direction:column;justify-content:flex-start;gap:8px;margin:10px 0 14px}",
    ".popup-history-buttons[data-slots=\"fixed\"]{min-height:156px}",
    ".popup-history-buttons[data-slots=\"inline\"]{flex-direction:row;flex-wrap:wrap;gap:0 20px;margin:2px 0 8px}",
    ".popup-history-buttons[data-slots=\"inline\"] .popup-cta{width:auto;padding-left:0;padding-right:0}",
    ".popup-history-buttons .popup-cta[data-tone=\"warning\"]{color:var(--warning)}",
    ".popup-history-buttons .popup-cta[data-emphasis=\"primary\"][data-tone=\"warning\"]{background:var(--warning);color:var(--action-ink)}",
    ".popup-history .popup-import-recovery-help{margin:0 0 12px}",
    "@media (prefers-reduced-motion:reduce){.popup-history-fill{transition:none}}",
  ].join("");
  document.head.appendChild(style);

  var root = element("section", "popup-history");
  root.id = "popup-history";
  root.setAttribute("aria-labelledby", "popup-history-heading");
  root.hidden = true;

  var entry = button("popup-import", "Import your whole History", function () {
    mode = "confirm-start";
    note = "";
    render();
  });
  entry.id = "popup-history-entry";
  var entryHelp = element(
    "p",
    "popup-import-recovery-help",
    "Trace reads every page of your AO3 History, then you pick what to add in Trace.",
  );

  var card = element("div", "popup-history-card");
  var heading = element("p", "popup-status");
  heading.id = "popup-history-heading";
  var lineOne = element("p", "popup-lead");
  var lineTwo = element("p", "popup-lead");
  var track = element("div", "popup-history-track");
  var fill = element("div", "popup-history-fill");
  track.appendChild(fill);
  track.setAttribute("aria-hidden", "true");
  var yearLine = element("p", "popup-lead");
  var noteLine = element("p", "popup-import-recovery-help");
  noteLine.setAttribute("role", "status");
  noteLine.setAttribute("aria-live", "polite");
  var actions = element("div", "popup-history-buttons");
  var primary = button("popup-cta", "", function () { act(primary.dataset.action); });
  var secondary = button("popup-cta", "", function () { act(secondary.dataset.action); });
  var tertiary = button("popup-cta", "", function () { act(tertiary.dataset.action); });
  actions.append(primary, secondary, tertiary);
  card.append(heading, lineOne, lineTwo, track, yearLine, noteLine, actions);
  root.append(entry, entryHelp, card);

  function currentTabId() {
    try {
      return Promise.resolve(extension.tabs.query({ active: true, currentWindow: true }))
        .then(function (tabs) { return tabs && tabs[0] && typeof tabs[0].id === "number" ? tabs[0].id : null; })
        .catch(function () { return null; });
    } catch (_) {
      return Promise.resolve(null);
    }
  }

  function send(action) {
    return currentTabId().then(function (tabId) {
      var message = { type: MESSAGE, action: action };
      if (typeof tabId === "number") message.tabId = tabId;
      return extension.runtime.sendMessage(message);
    });
  }

  function act(action) {
    if (busy || !action) return;
    if (action === "not_now" || action === "keep") {
      mode = "auto";
      render();
      return;
    }
    if (action === "ask_delete") {
      mode = "confirm-delete";
      render();
      return;
    }
    if (action === "open") {
      openInTrace();
      return;
    }
    busy = true;
    busyAction = action;
    note = "";
    render();
    send(action).then(function (reply) {
      busy = false;
      if (reply && reply.ok === false && reply.error) {
        note = reply.error === "history_handoff_unavailable" && reply.web === true
          ? HANDOFF_FAILED_ON_WEB
          : START_ERROR[reply.error] || "That didn’t work. Try again.";
        if (action === "review_year" && reply.error === "review_not_ready") note = "";
      } else mode = "auto";
      if ((action === "review" || action === "review_year") && reply && reply.ok === true && reply.handoff &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(reply.handoff.handoffID) &&
          reply.handoff.expiresAtMs > Date.now()) {
        handoff = { handoffID: reply.handoff.handoffID, expiresAtMs: reply.handoff.expiresAtMs,
          url: reviewUrl(reply.handoff.url, reply.handoff.handoffID), year: action === "review_year" };
        var expiring = handoff.handoffID;
        setTimeout(function () {
          if (handoff && handoff.handoffID === expiring) handoff = null;
          render();
        }, handoff.expiresAtMs - Date.now());
        openInTrace();
      }
      if (action === "delete") handoff = null;
      if (reply && reply.view) lastView = reply.view;
      if (reply && typeof reply.startable === "boolean") startable = reply.startable;
      render();
    }, function () {
      busy = false;
      note = "Trace didn’t answer. Close and reopen this sheet.";
      render();
    });
  }

  function openInTrace() {
    if (handoff === null || handoff.expiresAtMs <= Date.now()) {
      handoff = null;
      render();
      return;
    }
    if (handoff.url) {
      try {
        if (extension.tabs && typeof extension.tabs.create === "function") extension.tabs.create({ url: handoff.url });
        else globalThis.open(handoff.url, "_blank", "noopener");
      } catch (_) {}
      return;
    }
    var url = "traceauth://open?destination=history-import&handoff=" + handoff.handoffID;
    if (typeof globalThis.openTraceApp === "function") globalThis.openTraceApp(url);
    else globalThis.location.href = url;
  }

  function reviewUrl(raw, handoffID) {
    var origin = String(globalThis.TRACE_EXTENSION_WEB_ORIGIN || "").replace(/\/$/, "");
    if (typeof raw !== "string" || !origin) return null;
    return raw === origin + "/import/history#handoff=" + handoffID ? raw : null;
  }

  function setButton(node, label, action, tone, emphasis) {
    var slot = node === primary ? "primary" : node === secondary ? "secondary" : "tertiary";
    node.setAttribute("data-emphasis", emphasis || slot);
    if (tone) node.dataset.tone = tone;
    else delete node.dataset.tone;
    node.hidden = !label;
    node.textContent = label || "";
    node.dataset.action = action || "";
    node.disabled = busy;
  }

  function deleteLabel(verb, works) {
    return works > 0 ? verb + " " + plural(works, "story", "stories") : "Stop and delete";
  }

  function progressLine(view) {
    var read = view.pagesRead || 0;
    var total = typeof view.totalPages === "number" ? view.totalPages : null;
    var page = total === null ? read + 1 : Math.min(read + 1, total);
    return "Page " + page + (total === null ? "" : " of " + total) + " · " + plural(view.works || 0, "story", "stories") + " so far";
  }

  function render() {
    var view = lastView || { status: "idle" };
    var status = view.status;
    var showCard = status !== "idle" || mode === "confirm-start";
    place(showCard);
    root.hidden = !showCard && !startable;
    entry.hidden = showCard;
    entryHelp.hidden = showCard;
    entry.disabled = busy;
    card.hidden = !showCard;
    track.hidden = true;
    lineOne.hidden = false;
    lineTwo.hidden = true;
    actions.dataset.slots = "fixed";
    yearLine.hidden = true;
    noteLine.hidden = !note;
    noteLine.textContent = note;
    if (!showCard) return;

    if (mode === "confirm-delete") {
      var finished = status === "finished";
      heading.textContent = finished ? "Clear your History from " + DEVICE + "?" : "Delete what Trace found?";
      lineOne.textContent = plural(view.works || 0, "story", "stories") + " from your History will be removed from " + DEVICE + ". Nothing in your Library changes.";
      setButton(primary, deleteLabel(finished ? "Clear" : "Delete", view.works || 0), "delete", "warning");
      setButton(secondary, "", "");
      setButton(tertiary, "Keep", "keep");
      return;
    }
    if (status === "idle") {
      heading.textContent = "Import your AO3 History";
      lineOne.textContent = "Trace reads your History page by page from this tab, about 7 pages a minute.";
      lineTwo.textContent = "You pick what to add in Trace, and you can keep reading AO3 while it runs.";
      lineTwo.hidden = false;
      setButton(primary, busy ? "Starting…" : "Start reading", "start");
      setButton(secondary, "", "");
      setButton(tertiary, "Not now", "not_now");
      return;
    }
    if (handoff && handoff.year !== (status === "running")) handoff = null;
    // Once finished, a full track says nothing, so it goes.
    track.hidden = (view.pagesRead || 0) === 0 || status === "finished";
    var total = typeof view.totalPages === "number" ? view.totalPages : 0;
    var share = status === "finished" ? 1 : total > 0 ? Math.min(1, (view.pagesRead || 0) / total) : 0;
    fill.style.width = Math.round(share * 1000) / 10 + "%";
    if (status === "running") {
      heading.textContent = "Reading your History";
      lineOne.textContent = progressLine(view);
      var waiting = view.waitingFor && WAITING[view.waitingFor];
      if (waiting) {
        lineTwo.textContent = view.waitingFor === "slow_down"
          ? waiting + about(Math.max(0, (view.waitingUntil || 0) - Date.now())) + "."
          : waiting;
      } else if (typeof view.remainingMs === "number" && (view.pagesRead || 0) > 0) {
        lineTwo.textContent = "About " + about(view.remainingMs) + " left. " + STAY;
      } else {
        lineTwo.textContent = STAY;
      }
      lineTwo.hidden = false;
      var year = /^\d{4}-01-01$/.test(view.yearFirst || "") ? view.yearFirst.slice(0, 4) : null;
      if (year) {
        yearLine.textContent = handoff
          ? "Your " + year + " stories are open in Trace. If Trace didn’t open, tap Open in Trace."
          : "Your " + year + " stories are ready. You can review them now; Trace reads the rest of your History when you’re back on this tab.";
        yearLine.hidden = false;
      }
      setButton(primary, year ? (handoff ? "Open in Trace" : busy && busyAction === "review_year" ? "Preparing…" : "Review " + year + " in Trace") : "",
        handoff ? "open" : "review_year");
      setButton(secondary, "Pause", "pause");
      setButton(tertiary, "Stop and delete…", "ask_delete", "warning");
      return;
    }
    if (status === "paused") {
      var reason = view.reason === "paused_by_you" ? null : PAUSED[view.reason] || [CANT_READ, true];
      heading.textContent = "Paused";
      lineOne.textContent = reason === null
        ? "Paused on page " + ((view.pagesRead || 0) + 1) + ". Your stories so far are kept."
        : reason[0];
      lineTwo.textContent = plural(view.works || 0, "story", "stories") + " found so far.";
      lineTwo.hidden = !view.works;
      setButton(primary, view.works ? (handoff ? "Open in Trace" : "Review what it found") : "", handoff ? "open" : "review");
      setButton(secondary, reason === null || reason[1] ? (busy && busyAction === "resume" ? "Continuing…" : "Continue") : "", "resume");
      setButton(tertiary, "Stop and delete…", "ask_delete", "warning");
      return;
    }
    if (typeof view.handedOffAt === "number") {
      // Handed to Trace: one line, until it's cleared here or after 7 days.
      heading.textContent = "History sent to Trace · " + plural(view.works || 0, "story", "stories");
      lineOne.hidden = true;
      actions.dataset.slots = "inline";
      setButton(primary, busy && busyAction === "review" ? "Preparing…" : "Review again", handoff ? "open" : "review", null, "tertiary");
      setButton(secondary, "", "");
      setButton(tertiary, "Clear", "ask_delete", "warning");
      return;
    }
    heading.textContent = "Your History is ready";
    var skipped = [];
    if (view.later) skipped.push(plural(view.later, "marked for later", "marked for later"));
    if (view.deleted) skipped.push(plural(view.deleted, "deleted story left out", "deleted stories left out"));
    if (view.unreadable) skipped.push(plural(view.unreadable, "row Trace couldn’t read", "rows Trace couldn’t read"));
    lineOne.textContent = plural(view.works || 0, "story", "stories") + " found." + (skipped.length ? " " + skipped.join(" · ") + "." : "");
    lineTwo.textContent = handoff
      ? "Ready in Trace. If Trace didn’t open, tap Open in Trace."
      : busy ? "Getting your History ready for Trace…" : "You pick what to add when you review it in Trace.";
    lineTwo.hidden = false;
    setButton(primary, handoff ? "Open in Trace" : busy ? "Preparing…" : "Review in Trace", handoff ? "open" : "review");
    setButton(secondary, "", "");
    setButton(tertiary, "Clear from " + DEVICE, "ask_delete", "warning");
  }

  // In the Safari reader view, the History entry lives with the other imports
  // under "Add stories to Trace" (popup-add-stories-list). A History read that is
  // under way stays in the main view, where the reader sees its progress.
  function place(showCard) {
    var list = document.getElementById("popup-add-stories-list");
    var view = document.body ? document.body.dataset.traceReaderView : "";
    if (list && (view === "add-stories" || ((view === "true" || view === "settings") && !showCard))) {
      if (root.parentNode !== list) list.appendChild(root);
      return;
    }
    var extras = document.getElementById("popup-earned-extras");
    var settings = document.getElementById("popup-earned-settings-row");
    if (extras && !extras.hidden && settings && settings.parentNode === extras) {
      if (root.parentNode !== extras || root.nextSibling !== settings) extras.insertBefore(root, settings);
      return;
    }
    var holder = document.querySelector(".popup-actions");
    if (!holder) return;
    var after = document.getElementById("popup-open-tabs-help");
    if (after && after.parentNode === holder) {
      if (root.previousSibling !== after) holder.insertBefore(root, after.nextSibling);
    } else if (root.parentNode !== holder) {
      holder.appendChild(root);
    }
  }

  function refresh() {
    if (busy) return;
    send("status").then(function (reply) {
      if (!reply || reply.ok !== true) return;
      lastView = reply.view || null;
      startable = reply.startable === true;
      if (mode === "confirm-start" && lastView && lastView.status !== "idle") mode = "auto";
      render();
    }, function () {});
  }

  function start() {
    refresh();
    if (poll === null) poll = setInterval(refresh, POLL_MS);
  }

  function stopPolling() {
    if (poll !== null) clearInterval(poll);
    poll = null;
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") start();
    else stopPolling();
  });
  render();
  start();
  globalThis.__traceAo3HistoryImportPanel = { refresh: refresh, render: render };
})();
