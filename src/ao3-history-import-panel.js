(function () {
  "use strict";
  var MESSAGE = "TRACE_AO3_HISTORY_IMPORT";
  var POLL_MS = 2000;
  var STORIES_PER_PAGE = 20;
  var LONG_HISTORY_PAGES = 70;
  var extension = globalThis.browser || globalThis.chrome;
  if (!extension || !extension.runtime || !globalThis.document) return;

  function plural(count, one, many) {
    return count.toLocaleString("en") + " " + (count === 1 ? one : many);
  }

  function about(ms) {
    var minutes = Math.round(ms / 60000);
    return minutes < 1 ? "less than a minute" : plural(minutes, "minute", "minutes");
  }

  function timeLeft(ms) {
    var minutes = Math.round(ms / 60000);
    if (minutes < 1) return "Less than a minute left";
    return "About " + (minutes > 90 ? plural(Math.round(minutes / 60), "hour", "hours") : plural(minutes, "minute", "minutes")) + " left";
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
  var AO3_UNWELL_WEB = "AO3 isn’t answering properly right now. Try Carry on again later.";
  var OPEN_AO3_WEB = "Open AO3 and press Carry on.";
  var PAUSED_WEB = {
    signed_out: "Sign in to AO3 in this tab, then press Carry on.",
    challenge: "AO3 wants to check this browser. Open any AO3 page, finish the check, then press Carry on.",
    rate_limited: "AO3 asked Trace to slow down several times. Wait a while, then press Carry on.",
    unavailable: AO3_UNWELL_WEB,
    server_error: AO3_UNWELL_WEB,
    incomplete_page: AO3_UNWELL_WEB,
    empty_page: AO3_UNWELL_WEB,
    retry_later: "AO3 asked Trace to wait a while. Try Carry on again later; Trace waits until AO3 is ready.",
    network: "Trace lost its connection. Check it, then press Carry on.",
    history_off: "Your AO3 History is turned off. Turn it on in AO3’s Preferences, then press Carry on.",
    storage_full: "This browser has no room to keep more. Free some space, then press Carry on.",
    storage_write_failed: "Trace couldn’t keep what it found. Press Carry on to try again.",
    tab_gone: OPEN_AO3_WEB,
    tab_not_ao3: OPEN_AO3_WEB,
    tab_no_result: OPEN_AO3_WEB,
    no_site_access: "Trace isn’t allowed on AO3. Allow it, then press Carry on.",
  };
  var STAY = "Stay on this AO3 tab. If you switch tabs or apps, Trace waits and carries on when you’re back.";
  var CANT_READ = "Trace can’t read AO3’s History right now. Nothing was added to your Library.";
  var KEEP_TAB = "Keep this tab in front of you. If you switch to another, Trace waits, then carries on when you come back.";
  var CLOSE_THIS = "Close this to carry on. Trace reads while the AO3 page is on your screen.";
  var CANT_OPEN_SAVED = "Trace can’t open what it saved of your AO3 History right now. It’ll keep trying.";
  var FINISH_LATER = " You can also pause and finish another day.";
  var KEEP_INSIDE = "Nothing in your Library or on AO3 changes.";
  var WEB_COPY_KEPT_MS = 7 * 86400000;
  var WEB_COPY_STAYS = "A copy may stay on Trace’s import page for up to 7 days, or until you add it.";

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
  var START_ERROR_WEB = {
    storage_full: "This browser has no room to keep your History.",
    storage_write_failed: "Trace couldn’t keep your History in this browser. Try again.",
    review_not_ready: "Trace hasn’t found any stories yet.",
  };
  var HANDOFF_FAILED_ON_WEB = "Trace couldn’t open your History. Check Trace is connected, then try again.";

  var WAITING = {
    slow_down: "AO3 asked Trace to slow down. Trying again in ",
    ao3_unwell: "AO3 isn’t answering. Trace will try again shortly.",
    network: "No connection. Trace will try again shortly.",
    save: "Waiting while Trace saves your story.",
  };

  var agent = (globalThis.navigator && globalThis.navigator.userAgent) || "";
  // On Android the popup covers the AO3 tab, and Trace only reads while that tab shows.
  var coversPage = /Android/.test(agent);
  var DEVICE = /iPhone/.test(agent) ? "this iPhone" : /iPad/.test(agent) ? "this iPad" : "this device";

  var lastView = null;
  var startable = false;
  var unread = false;
  // On a computer the History goes to Trace's website, where the reader adds it
  // to their Library; on iPhone and iPad it goes to the app.
  var web = false;
  var pageMs = null;
  var focusFrom = null;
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
    ".popup-history-buttons .popup-import-recovery-help{margin:0}",
    ".popup-history-steps{display:flex;flex-wrap:wrap;gap:2px 16px;margin:0 0 4px;padding:0;list-style:none;" +
      "font:500 0.765em/1.3 var(--trace-font);color:var(--text-2)}",
    ".popup-history-steps li{display:flex;gap:5px}",
    ".popup-history-steps li[aria-current=\"step\"]{color:var(--text);font-weight:600}",
    "#popup-history-heading:focus{outline:none}",
    ".popup-history-hidden{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}",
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
  var entryHelp = element("p", "popup-import-recovery-help");
  var addStoriesLead = document.getElementById("popup-add-stories-lead");
  var addStoriesLeadText = addStoriesLead ? addStoriesLead.textContent : "";
  var flowKnown = false;

  function step(number, label) {
    var node = element("li");
    var mark = element("span", "", number);
    mark.setAttribute("aria-hidden", "true");
    var done = element("span", "popup-history-hidden", ", done");
    node.append(mark, element("span", "", label), done);
    return { node: node, mark: mark, done: done, number: number };
  }

  var card = element("div", "popup-history-card");
  var steps = element("ol", "popup-history-steps");
  var readStep = step("1", "Read your History");
  var addStep = step("2", "Add to Library");
  steps.append(readStep.node, addStep.node);
  var heading = element("p", "popup-status");
  heading.id = "popup-history-heading";
  var lineOne = element("p", "popup-lead");
  var lineTwo = element("p", "popup-lead");
  var track = element("div", "popup-history-track");
  var fill = element("div", "popup-history-fill");
  track.appendChild(fill);
  track.setAttribute("aria-hidden", "true");
  var lineThree = element("p", "popup-lead");
  var quiet = element("p", "popup-import-recovery-help");
  var noteLine = element("p", "popup-import-recovery-help");
  noteLine.setAttribute("role", "status");
  noteLine.setAttribute("aria-live", "polite");
  var actions = element("div", "popup-history-buttons");
  var primary = button("popup-cta", "", function () { act(primary.dataset.action); });
  var hintOne = element("p", "popup-import-recovery-help");
  var hintTwo = element("p", "popup-import-recovery-help");
  var secondary = button("popup-cta", "", function () { act(secondary.dataset.action); });
  var tertiary = button("popup-cta", "", function () { act(tertiary.dataset.action); });
  actions.append(primary, hintOne, hintTwo, secondary, tertiary);
  card.append(steps, heading, lineOne, lineTwo, track, lineThree, quiet, noteLine, actions);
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
          : (web && START_ERROR_WEB[reply.error]) || START_ERROR[reply.error] || "That didn’t work. Try again.";
      } else mode = "auto";
      if (action === "review" && reply && reply.ok === true && reply.handoff &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(reply.handoff.handoffID) &&
          reply.handoff.expiresAtMs > Date.now()) {
        handoff = { handoffID: reply.handoff.handoffID, expiresAtMs: reply.handoff.expiresAtMs,
          url: reviewUrl(reply.handoff.url, reply.handoff.handoffID) };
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
      if (coversPage && reply && reply.ok === true && reply.reading === true) globalThis.close();
    }, function () {
      busy = false;
      note = web ? "Trace didn’t answer. Close and reopen this popup." : "Trace didn’t answer. Close and reopen this sheet.";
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
        if (extension.tabs && typeof extension.tabs.create === "function") {
          Promise.resolve(extension.tabs.create({ url: handoff.url })).then(function () {
            if (coversPage) globalThis.close();
          }, function () {});
        } else globalThis.open(handoff.url, "_blank", "noopener");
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

  function setStep(item, state) {
    item.mark.textContent = state === "done" ? "✓" : item.number;
    item.done.hidden = state !== "done";
    if (state === "current") item.node.setAttribute("aria-current", "step");
    else item.node.removeAttribute("aria-current");
  }

  function actionOf(node) {
    return node === entry ? "entry" : node.dataset.action || "";
  }

  function shown(node) {
    return !node.hidden && !node.closest("[hidden]");
  }

  // A button whose action changes under the reader's focus would do something
  // else on the next press, so focus moves to the heading instead.
  function render() {
    if (!web) {
      focusFrom = null;
      draw();
      return;
    }
    var active = document.activeElement;
    if (focusFrom === null && (active === primary || active === secondary || active === tertiary || active === entry)) {
      focusFrom = { node: active, action: actionOf(active) };
    }
    draw();
    if (busy || focusFrom === null) return;
    var from = focusFrom;
    focusFrom = null;
    active = document.activeElement;
    if (active && active !== document.body && active !== from.node) return;
    if (shown(from.node) && !from.node.disabled && actionOf(from.node) === from.action) {
      if (active !== from.node) from.node.focus();
    } else if (shown(card)) {
      heading.focus();
    } else if (shown(entry)) {
      entry.focus();
    }
  }

  function draw() {
    var view = lastView || { status: "idle" };
    var status = view.status;
    var works = view.works || 0;
    var showCard = status !== "idle" || mode === "confirm-start";
    place(showCard);
    root.hidden = !showCard && !startable && !unread;
    entry.hidden = showCard || unread;
    entryHelp.hidden = showCard;
    entryHelp.textContent = unread ? CANT_OPEN_SAVED : web
      ? "Trace reads every page of your AO3 History, then you add the stories to your Library."
      : "Trace reads every page of your AO3 History, then you pick what to add in Trace.";
    entry.disabled = busy;
    if (addStoriesLead) {
      addStoriesLead.textContent = web ? "Bring in stories you’ve already read." : addStoriesLeadText;
      addStoriesLead.style.visibility = flowKnown ? "" : "hidden";
    }
    if (web) heading.tabIndex = -1;
    else heading.removeAttribute("tabindex");
    card.hidden = !showCard;
    steps.hidden = !web;
    track.hidden = true;
    lineOne.hidden = false;
    lineTwo.hidden = true;
    lineThree.hidden = true;
    quiet.hidden = true;
    hintOne.hidden = true;
    hintTwo.hidden = true;
    actions.dataset.slots = "fixed";
    noteLine.hidden = !note;
    noteLine.textContent = note;
    if (!showCard) return;
    setStep(readStep, status === "finished" ? "done" : "current");
    setStep(addStep, status === "finished" ? "current" : "next");

    if (mode === "confirm-delete" && web) {
      var sent = status === "finished" && typeof view.handedOffAt === "number";
      var onWeb = sent || (typeof view.sentToWebAt === "number" && Date.now() - view.sentToWebAt < WEB_COPY_KEPT_MS);
      var found = "The " + plural(works, "story", "stories") + (status === "finished" ? " Trace found" : " Trace has read so far");
      heading.textContent = sent ? "Remove your History from the extension?" : "Cancel the import?";
      lineOne.textContent = works === 0 ? KEEP_INSIDE
        : onWeb ? found + " will be removed from the extension. " + WEB_COPY_STAYS
        : found + " will be removed from this browser. " + KEEP_INSIDE;
      setButton(primary, busy && busyAction === "delete" ? "Removing…" : sent ? "Remove from the extension" : "Cancel the import", "delete", "warning");
      setButton(secondary, "", "");
      setButton(tertiary, sent ? "Keep" : "Keep the import", "keep");
      return;
    }
    if (mode === "confirm-delete") {
      var finished = status === "finished";
      heading.textContent = finished ? "Clear your History from " + DEVICE + "?" : "Delete what Trace found?";
      lineOne.textContent = plural(works, "story", "stories") + " from your History will be removed from " + DEVICE + ". Nothing in your Library changes.";
      setButton(primary, deleteLabel(finished ? "Clear" : "Delete", works), "delete", "warning");
      setButton(secondary, "", "");
      setButton(tertiary, "Keep", "keep");
      return;
    }
    if (status === "idle" && web) {
      heading.textContent = "Bring your AO3 History into Trace";
      lineOne.textContent = "Trace reads your History list on AO3, page by page. Nothing on AO3 changes. When it’s done, you add the stories to your Library.";
      setButton(primary, busy ? "Starting…" : "Start", "start");
      hintOne.textContent = (pageMs === null ? "" : "500 stories take about " + about(500 / STORIES_PER_PAGE * pageMs) + ". ") +
        "Keep this tab open in front of you while it works.";
      hintOne.hidden = false;
      hintTwo.textContent = "Only you can see your AO3 History in Trace. It stays in this browser until you add it to your Library.";
      hintTwo.hidden = false;
      setButton(secondary, "", "");
      setButton(tertiary, "Not now", "not_now");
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
    if (handoff && status === "running") handoff = null;
    // Once finished, a full track says nothing, so it goes.
    track.hidden = (view.pagesRead || 0) === 0 || status === "finished";
    var total = typeof view.totalPages === "number" ? view.totalPages : 0;
    var share = status === "finished" ? 1 : total > 0 ? Math.min(1, (view.pagesRead || 0) / total) : 0;
    fill.style.width = Math.round(share * 1000) / 10 + "%";
    var waiting = status === "running" && view.waitingFor && WAITING[view.waitingFor];
    var waitingLine = !waiting ? "" : view.waitingFor === "slow_down"
      ? waiting + about(Math.max(0, (view.waitingUntil || 0) - Date.now())) + "."
      : waiting;
    var hasTimeLeft = typeof view.remainingMs === "number" && (view.pagesRead || 0) > 0;
    if (status === "running" && web) {
      heading.textContent = "Reading your AO3 History";
      lineOne.textContent = total > 0
        ? "Page " + Math.min((view.pagesRead || 0) + 1, total) + " of " + total
        : progressLine(view);
      lineTwo.textContent = waitingLine || (hasTimeLeft ? timeLeft(view.remainingMs) : "");
      lineTwo.hidden = !lineTwo.textContent;
      lineThree.textContent = (coversPage ? CLOSE_THIS : KEEP_TAB) + (total > LONG_HISTORY_PAGES ? FINISH_LATER : "");
      lineThree.hidden = false;
      setButton(primary, "", "");
      setButton(secondary, "Pause", "pause");
      setButton(tertiary, "Cancel the import", "ask_delete", "warning");
      return;
    }
    if (status === "running") {
      heading.textContent = "Reading your History";
      lineOne.textContent = progressLine(view);
      lineTwo.textContent = waitingLine || (hasTimeLeft ? "About " + about(view.remainingMs) + " left. " + STAY : STAY);
      lineTwo.hidden = false;
      setButton(primary, "", "");
      setButton(secondary, "Pause", "pause");
      setButton(tertiary, "Stop and delete…", "ask_delete", "warning");
      return;
    }
    if (status === "paused") {
      var reason = view.reason === "paused_by_you" ? null : PAUSED[view.reason] || [CANT_READ, true];
      var resumable = reason === null || reason[1];
      heading.textContent = "Paused";
      lineTwo.textContent = plural(works, "story", "stories") + " found so far.";
      lineTwo.hidden = !works;
      if (web) {
        var adding = busy && busyAction === "review" ? "Preparing…" : null;
        lineOne.textContent = reason !== null ? PAUSED_WEB[view.reason] || reason[0]
          : works ? "Trace has found " + plural(works, "story", "stories") + " so far. Press Carry on to pick up from here."
          : "Trace hasn’t found any stories yet. Press Carry on to pick up from here.";
        if (reason === null) lineTwo.hidden = true;
        if (resumable) {
          setButton(primary, busy && busyAction === "resume" ? "Carrying on…" : "Carry on", "resume");
          // When AO3 or the connection stopped the read, what it found can still go to Trace.
          setButton(secondary, reason !== null && works ? adding || (handoff ? "Continue in Trace" : "Add what Trace has found so far") : "",
            handoff ? "open" : "review", null, "tertiary");
        } else {
          setButton(primary, works ? adding || "Continue in Trace" : "", handoff ? "open" : "review");
          setButton(secondary, "", "");
        }
        setButton(tertiary, "Cancel the import", "ask_delete", "warning");
        return;
      }
      lineOne.textContent = reason === null
        ? "Paused on page " + ((view.pagesRead || 0) + 1) + ". Your stories so far are kept."
        : reason[0];
      setButton(primary, works ? (handoff ? "Open in Trace" : "Review what it found") : "", handoff ? "open" : "review");
      setButton(secondary, resumable ? (busy && busyAction === "resume" ? "Continuing…" : "Continue") : "", "resume");
      setButton(tertiary, "Stop and delete…", "ask_delete", "warning");
      return;
    }
    if (typeof view.handedOffAt === "number") {
      // Handed to Trace: one line, until it's cleared here or after 7 days.
      heading.textContent = (web ? "Ready in Trace · " : "History sent to Trace · ") + plural(works, "story", "stories");
      lineOne.hidden = true;
      actions.dataset.slots = "inline";
      var preparing = busy && busyAction === "review" ? "Preparing…" : null;
      setButton(primary, preparing || (web ? "Continue in Trace" : "Review again"), handoff ? "open" : "review", null, "tertiary");
      setButton(secondary, "", "");
      setButton(tertiary, web ? "Remove from the extension" : "Clear", "ask_delete", "warning");
      return;
    }
    var skipped = [];
    if (view.later) skipped.push(plural(view.later, "marked for later", "marked for later"));
    if (view.deleted) skipped.push(plural(view.deleted, "deleted story left out", "deleted stories left out"));
    if (view.unreadable) skipped.push(plural(view.unreadable, "row Trace couldn’t read", "rows Trace couldn’t read"));
    if (web && works === 0) {
      heading.textContent = "No stories found";
      lineOne.textContent = PAUSED.history_empty[0];
      setButton(primary, "", "");
      setButton(secondary, "", "");
      setButton(tertiary, "Close", "delete");
      return;
    }
    if (web) {
      heading.textContent = plural(works, "story", "stories") + " found";
      lineOne.textContent = "Trace has finished reading. Next, add " + (works === 1 ? "it" : "them") + " to your Library.";
      lineTwo.textContent = "Getting your History ready for Trace…";
      lineTwo.hidden = !(busy && busyAction === "review");
      quiet.textContent = skipped.join(" · ") + ".";
      quiet.hidden = !skipped.length;
      setButton(primary, !handoff && busy && busyAction === "review" ? "Preparing…" : "Continue in Trace", handoff ? "open" : "review");
      setButton(secondary, "", "");
      setButton(tertiary, "Cancel the import", "ask_delete", "warning");
      return;
    }
    heading.textContent = "Your History is ready";
    lineOne.textContent = plural(works, "story", "stories") + " found." + (skipped.length ? " " + skipped.join(" · ") + "." : "");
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
      var waited = !flowKnown;
      flowKnown = true;
      if (!reply || reply.ok !== true) {
        unread = Boolean(reply) && reply.error === "storage_read_failed" && reply.startable === true && lastView === null;
        if (waited || unread) render();
        return;
      }
      unread = false;
      lastView = reply.view || null;
      startable = reply.startable === true;
      web = reply.web === true;
      pageMs = typeof reply.pageMs === "number" && reply.pageMs > 0 ? reply.pageMs : null;
      if (mode === "confirm-start" && lastView && lastView.status !== "idle") mode = "auto";
      render();
    }, function () {
      if (flowKnown) return;
      flowKnown = true;
      render();
    });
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
