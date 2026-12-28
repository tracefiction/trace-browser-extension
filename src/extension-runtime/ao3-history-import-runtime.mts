import { extensionCall, type AlarmsPort, type PermissionsPort, type RuntimePort, type ScriptingPort, type TabsPort } from "./browser-platform.mjs";
import { isPopupSender } from "./first-story-initiation.mjs";
import {
  AO3_HISTORY_IMPORT_MESSAGE,
  Ao3HistoryImport,
  REQUEST_TIMEOUT_MS,
  pageEstimateMs,
  type HistoryRunView,
  type HistoryTurn,
} from "./ao3-history-import.mjs";
import {
  AO3_USERNAME_PATTERN,
  MAX_HISTORY_PAGE_CHARS,
  type LoadFailCode,
  type LoadedPage,
} from "./ao3-history-page.mjs";
import { IndexedDbHistoryStore, MemoryHistoryStore, type HistoryStore } from "./ao3-history-store.mjs";
import { historyParts, type HistoryHandoffResult, type HistoryParts, type HistoryRead } from "./native-history-handoff.mjs";
import { WEB_HISTORY_RECEIVED, WEB_HISTORY_REQUEST, type HistoryCoverage, type WebHistoryAnswer, type WebHistoryOffer } from "./web-history-handoff.mjs";

export const AO3_HISTORY_IMPORT_ALARM = "trace-ao3-history-import";
const AO3_SITE_PATTERN = "https://*.archiveofourown.org/*";

export function ao3HistoryLoopInTab(message: string, maxChars: number, timeoutMs: number, web = false, android = false): unknown {
  const scope = globalThis as unknown as Record<string, unknown>;
  const key = "__traceAo3HistoryImportLoopV1";
  const existing = scope[key] as { poke(): void } | undefined;
  if (existing) {
    existing.poke();
    return "running";
  }
  const api = (scope.browser ?? scope.chrome) as { runtime: { sendMessage(message: unknown): unknown } } | undefined;
  if (!api?.runtime) return "no_runtime";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let stopped = false;
  const send = (body: Record<string, unknown>): Promise<Record<string, unknown> | null> => {
    try {
      return Promise.resolve(api.runtime.sendMessage({ type: message, ...body }))
        .then((reply) => (reply && typeof reply === "object" ? reply as Record<string, unknown> : null), () => null);
    } catch (_) {
      return Promise.resolve(null);
    }
  };

  const barKey = "__traceAo3HistoryImportBarV1";
  type Bar = {
    host: HTMLElement; title: HTMLElement; line: HTMLElement; button: HTMLButtonElement; close: HTMLButtonElement;
    track: HTMLElement; fill: HTMLElement;
  };
  let bar: Bar | null = null;
  let hidden = false;
  let buttonAction: "pause" | "review" | null = "pause";
  let sent = false;
  let reviewing = false;
  let lastView: unknown = null;
  const plural = (count: number, one: string, many: string) => `${count.toLocaleString("en")} ${count === 1 ? one : many}`;
  const addThem = (count: number) => `Next, add ${count === 1 ? "it" : "them"} to your Library.`;
  const timeLeft = (minutes: number) => minutes < 1 ? "Less than a minute left"
    : `About ${minutes > 90 ? plural(Math.round(minutes / 60), "hour", "hours") : plural(minutes, "minute", "minutes")} left`;
  const agent = typeof navigator === "object" && typeof navigator.userAgent === "string" ? navigator.userAgent : "";
  const toolbar = /Safari\//.test(agent) && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg\//.test(agent)
    ? "Safari’s toolbar"
    : "your browser’s toolbar";
  // Firefox for Android keeps extensions in its menu.
  const onAndroid = android || /Android/.test(agent);
  const openTrace = () => onAndroid ? "open Trace from your browser’s menu"
    : `${web ? "click" : "tap"} the Trace button in ${toolbar}`;
  // The same page-luminance tokens as every other Trace panel on AO3 (see
  // traceHostPageTokens in collector.js), so a dark phone on AO3's white skin
  // still gets a light bar. The fill keeps the bar's own vermilion action.
  const pageTokens = () => {
    const channels = (element: Element | null): number[] | null => {
      if (!element || typeof getComputedStyle !== "function") return null;
      const match = /rgba?\(([^)]+)\)/i.exec(getComputedStyle(element).backgroundColor || "");
      if (!match) return null;
      const parts = match[1]!.split(",").map(Number);
      if (parts.length > 3 && parts[3] === 0) return null;
      return parts.slice(0, 3);
    };
    const rgb = channels(document.body) ?? channels(document.documentElement) ?? [255, 255, 255];
    const [r, g, b] = rgb.map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
    }) as [number, number, number];
    const dark = r * 0.2126 + g * 0.7152 + b * 0.0722 < 0.18;
    const tokens = dark
      ? "--surface:#121418;--text:#f2f5f8;--text-2:#b4bcc6;--raised:#1d1f23;--rule:#212429;--action:#fc6a38;--action-ink:#07090c;" +
        "--edge:transparent;--shadow:0 1px 0 rgba(0,0,0,.3),0 14px 32px -14px rgba(0,0,0,.7)"
      : "--surface:#ffffff;--text:#18232d;--text-2:#5f6b76;--raised:#e9eef3;--rule:#d8e0e7;--action:#c24c22;--action-ink:#ffffff;" +
        "--edge:transparent;--shadow:0 1px 0 rgba(24,35,45,.04),0 12px 28px -12px rgba(24,35,45,.42)";
    // Increase Contrast (prefers-contrast: more), with the same values as
    // the other page panels (traceHostPageTokens in collector.js): secondary
    // ink takes the app's Increase Contrast grey, and the filled controls
    // (the grey button, the × disc) get the darker control edge. Dividers stay.
    return prefersMoreContrast()
      ? tokens + (dark ? ";--text-2:#cbd2da;--edge:#9aa3ae" : ";--text-2:#4a5561;--edge:#6b7681")
      : tokens;
  };
  const prefersMoreContrast = (): boolean => {
    try {
      return typeof matchMedia === "function" && matchMedia("(prefers-contrast: more)").matches;
    } catch {
      return false;
    }
  };
  const removeBar = () => {
    bar?.host.remove();
    bar = null;
  };
  const makeBar = (): Bar => {
    const old = document.getElementById(barKey);
    if (old) old.remove();
    const host = document.createElement("div");
    host.id = barKey;
    const root = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = [
      ":host{all:initial}",
      ".bar{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:2147483646;" +
        "max-width:560px;margin:0 auto;box-sizing:border-box;padding:12px 6px 12px 14px;border-radius:14px;" +
        "border:1px solid var(--rule);background:var(--surface);color:var(--text);box-shadow:var(--shadow);" +
        "font:15px/1.3 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;" +
        "display:grid;grid-template-columns:1fr auto auto;column-gap:4px;row-gap:2px;align-items:center}",
      ".title{grid-column:1;font-weight:600;margin:0}",
      ".line{grid-column:1;color:var(--text-2);font-size:13px;margin:0}",
      ".act{grid-row:1/3;grid-column:2;min-height:44px;margin-left:8px;padding:0 16px;border:0;border-radius:10px;" +
        "font:600 15px/1 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;color:var(--text);background:var(--raised);" +
        "box-shadow:inset 0 0 0 1px var(--edge);cursor:pointer}",
      ".act[data-emphasis=primary]{background:var(--action);color:var(--action-ink);box-shadow:none}",
      ".act:disabled{opacity:.55;cursor:default}",
      ".close{grid-row:1/3;grid-column:3;display:flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;" +
        "border:0;background:transparent;color:var(--text-2);cursor:pointer}",
      ".close span{display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;background:var(--raised);" +
        "box-shadow:inset 0 0 0 1px var(--edge)}",
      ".close svg{width:10px;height:10px}",
      "[hidden]{display:none !important}",
      ".track{grid-column:1/-1;height:3px;margin:8px 8px 0 0;border-radius:2px;background:var(--raised);overflow:hidden}",
      ".fill{height:100%;width:0;background:var(--action);border-radius:2px;transition:width .3s}",
      "@media (prefers-reduced-motion:reduce){.fill{transition:none}}",
      // The Trace mark: a 14 pt glyph and a "Trace" eyebrow, top-left.
      ".mark{grid-column:1;display:flex;align-items:center;gap:6px;margin:0 0 4px;color:var(--text-2);" +
        "font:600 12px/1.2 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}",
      ".mark svg{display:block;flex:0 0 auto;width:14px;height:14px}",
      ".act,.close{grid-row:1/4}",
    ].join("");
    const box = document.createElement("div");
    box.className = "bar";
    box.setAttribute("style", pageTokens());
    box.setAttribute("role", "status");
    box.setAttribute("aria-live", "polite");
    const title = document.createElement("p");
    title.className = "title";
    const line = document.createElement("p");
    line.className = "line";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "act";
    button.addEventListener("click", (event) => {
      if (buttonAction === "review") {
        // The shadow root is open, so AO3's own scripts could click this.
        // Only the reader's own tap may hand the History to Trace.
        if (event.isTrusted !== true) return;
        review();
        return;
      }
      button.disabled = true;
      void send({ action: "tab_pause" }).then((reply) => {
        if (reply?.ok === false) {
          render(lastView, "Trace couldn’t pause. Try again.");
          return;
        }
        stop();
        if (reply && reply.view) render(reply.view);
        button.disabled = false;
      });
    });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "close";
    close.setAttribute("aria-label", "Hide");
    const svgNS = "http://www.w3.org/2000/svg";
    const ring = document.createElement("span");
    const cross = document.createElementNS(svgNS, "svg");
    cross.setAttribute("viewBox", "0 0 10 10");
    cross.setAttribute("aria-hidden", "true");
    const strokes = document.createElementNS(svgNS, "path");
    strokes.setAttribute("d", "M1 1l8 8M9 1L1 9");
    for (const [name, value] of [["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.6"], ["stroke-linecap", "round"]]) {
      strokes.setAttribute(name!, value!);
    }
    cross.appendChild(strokes);
    ring.appendChild(cross);
    close.appendChild(ring);
    close.addEventListener("click", () => {
      hidden = true;
      removeBar();
    });
    const track = document.createElement("div");
    track.className = "track";
    const fill = document.createElement("div");
    fill.className = "fill";
    track.appendChild(fill);
    box.append(title, line, button, close, track);
    // The Trace mark (images/trace-icon.svg's glyph, rounded for small sizes).
    const mark = document.createElement("div");
    mark.className = "mark";
    const svgNs = "http://www.w3.org/2000/svg";
    const markSvg = document.createElementNS(svgNs, "svg");
    markSvg.setAttribute("viewBox", "-73.5 -46 231 231");
    markSvg.setAttribute("aria-hidden", "true");
    const markField = document.createElementNS(svgNs, "rect");
    const fieldAttributes: ReadonlyArray<readonly [string, string]> = [
      ["x", "-73.5"], ["y", "-46"], ["width", "231"], ["height", "231"], ["rx", "43"], ["fill", "#C24C22"],
    ];
    for (const [name, value] of fieldAttributes) markField.setAttribute(name, value);
    const markGlyph = document.createElementNS(svgNs, "path");
    markGlyph.setAttribute("fill", "#FBF3EA");
    markGlyph.setAttribute("d", "m1 32l-1-1l0-21l1-2c0-1 0-2 1-3c1-2 3-3 6-4l1 0l2-1l20 0l2 1c1 0 2 0 3 0c0 0 0 0 0 1c0 0-1 0-2 0c-1 0-3 1-4 1c-3 1-5 2-7 3c-1 1-2 2-3 2c-1 1-1 2-2 3c-1 0-1 1-2 1c0 1-1 1-1 1l1 0c1 0 1 0 2-1c2-1 5-3 7-4c6-2 12-3 18-3c6 0 12 0 18 2c5 1 10 3 15 5c2 1 4 3 6 4c0 0 1 0 1 1l1 0l0 8l-1 0c0 0-1-1-2-1c-1-1-2-2-3-3c-2-1-4-2-6-3c-5-3-10-4-15-6c-3 0-6-1-8-1c-4 0-7 0-10 0c-6 0-11 2-16 4c-4 2-9 4-13 7c-1 2-3 3-5 5c-1 1-1 2-2 3c-1 1-2 2-2 2zm82-19c-1 0-1-1-2-1c-1-1-1-1-2-1c-1-1-3-2-4-3c-3-1-6-2-9-3c-3 0-6-1-9-2c-2 0-4 0-6-1l-1 0c-1 0-1 0-1 0c0 0 0-1 1-1c1 0 2 0 3 0l2-1l19 0l1 1c1 0 3 0 3 0c2 1 3 2 4 3c0 1 1 1 1 2l1 2l0 5l-1 0zm-82 36l-1-1l0-9l1-2c0 0 1-1 1-2c3-3 5-5 8-8c7-5 14-9 22-11c10-2 20-1 29 2c5 1 9 3 13 5c1 1 3 2 5 3c2 1 3 2 4 4l1 1l0 6l-1 0c-1 1-1 0-2-1c-1 0-2-1-3-2c-3-3-6-5-10-7c-8-4-18-7-28-6c-8 1-17 5-24 11c-3 2-6 5-8 8c-2 2-3 3-4 5c-1 1-1 1-2 2c0 1-1 2-1 2zm0 24l-1 0l0-13l1-2c0-1 0-1 1-2c2-4 4-8 7-11c5-7 12-13 20-17c6-2 11-3 17-3c5 1 10 2 14 4c5 2 9 4 13 6c2 2 4 3 6 4c2 2 3 2 4 4l1 1l0 7l-1 0l-1 0c-1-1-3-3-5-5c-3-3-7-5-11-7c-4-2-9-5-13-6c-6-1-11-1-17 0c-8 2-16 8-22 16c-3 3-5 7-7 11c-1 3-2 5-3 7c-1 1-1 2-2 3c-1 2-1 3-1 3zm0 36l-1 0l0-20l1-2c1-6 3-12 6-17c4-10 10-20 19-27c5-3 11-6 17-6c6-1 13 2 19 4c4 3 9 6 13 9c2 2 4 4 6 6c1 1 1 2 2 3l1 1l0 10l-1 0c0 0 0 0-1 0c0 0 0-1-1-1c-1-2-1-3-2-5c-1-1-2-2-3-3c-3-4-7-8-12-10c-2-2-5-3-7-4c-3-2-6-3-9-3c-3-1-7-1-10 0c-3 1-5 3-7 4c-9 7-15 16-19 27c-3 5-5 11-7 17c-1 3-1 6-2 9c0 1-1 3-1 5c-1 1-1 3-1 3zm3 29c-1 1-3-1-3-2l-1-1l0-7l1-1c0-2 1-4 1-6c2-8 4-15 6-23c2-6 4-13 7-20c3-6 6-12 10-17c4-6 9-11 15-12c4-1 8 0 12 1c3 1 6 2 9 4c5 4 10 8 14 13c2 2 4 5 5 8c1 2 2 3 3 5l1 2l0 15l-1-1c-2-4-3-7-5-10c-2-6-6-12-10-17c-4-4-9-9-15-11c-4-2-8-4-11-3c-3 1-6 3-8 5c-5 5-9 11-12 17c-2 6-5 12-7 19c-2 7-3 14-5 21c-1 4-2 7-3 11c0 2-1 3-1 5c0 1 0 2-1 3c0 1 0 2-1 2zm77 0c-1 1-3 0-5-2c-2-1-3-2-5-3c-1 0-3-1-4-2c-2-1-3-2-4-4c-3-6-6-13-9-20c-1-3-3-6-4-9c-1-2-2-3-3-5c-2-1-4-1-5-1c-4 0-6 4-7 7c-1 4-1 8-2 11c-1 4-2 9-2 12c0 1 0 2 0 2c-1 1-2 1-3 1c-2 1-3 2-4 3c-1 0-1 0-2 0l1-1c0-1 1-2 1-3c0-2 1-4 1-6c1-4 2-8 3-12c1-4 2-8 3-11c1-4 3-7 5-9c2-1 4-2 6-2c2 0 4 1 5 2c3 2 5 5 7 8c4 6 6 13 9 20c1 3 3 6 5 9c3 3 5 5 8 7c1 0 0-1 0-1c-1-1-1-2-2-3c-1-1-2-3-2-4c-2-4-4-7-5-10c-2-3-3-7-5-10c-1-3-2-6-4-9c-2-3-3-6-6-9c-2-3-6-5-9-5c-4-1-8 1-10 4c-3 2-4 5-6 9c-1 3-2 7-3 11c-1 4-2 8-3 12c0 3-1 7-2 11c0 1 0 2 0 3c-1 1-1 1-1 2c-1 1-3 2-5 3c-1 0-3 2-5 2l-1 0l1 0c1-1 1-1 2-2c1-3 2-7 3-11c2-8 4-15 6-23c1-7 4-14 8-20c2-4 3-10 6-13c1-1 2-3 3-4c3-3 7-3 11-2c3 0 7 2 10 4c5 4 10 10 13 16c2 3 4 6 5 9c2 4 3 7 5 10c0 2 1 4 2 5c0 1 1 1 1 2l1 1l0 12l-1 0c-1 0-1-1-2-2c-2-3-4-7-5-10c-1-2-2-4-2-5c-1-2-2-4-2-5c-3-7-6-13-11-19c-4-6-9-11-16-12c-2 0-4 0-6 1c-1 1-2 2-3 4c-1 0-2 1-2 2l1 0c2-1 3-1 5-2c4-1 8 1 11 3c3 2 5 4 7 7c4 5 7 12 10 19c3 6 5 13 9 19c1 1 2 3 3 4c1 0 2 0 2 1c1 0 1 1 1 2l1 1l0 7l-1 1c0 1-1 2-1 2zm-22-12c0 0-1 0-2-1c0 0-1 0-1-1c-1 0-2-1-3-1c-2-1-4-2-5-4c-2-1-2-4-3-6c0-1-1-2-1-4c0 0 0-1-1-1c0 0 0 0 0 1c-1 2 0 5 0 8c0 0 1 0 0 0c0 1 0 1 0 1c-1 0-1 0-2 0c-1 1-2 1-2 2c-1 0-3 1-4 1c0 0 0 1 0 0c-1 0-1 0 0-1c0-2 1-4 1-7c1-1 1-4 2-6c1-2 0-5 1-7c1-1 2-2 3-3c0 0 1 0 2 1c2 1 3 3 3 5c2 4 4 8 6 12c1 2 2 4 3 5c0 2 1 3 2 4c1 1 1 2 1 2z");
    markSvg.append(markField, markGlyph);
    mark.append(markSvg, "Trace");
    box.prepend(mark);
    root.append(style, box);
    (document.body ?? document.documentElement).appendChild(host);
    return { host, title, line, button, close, track, fill };
  };
  // Review starts the same hand-over as the popup's "Review in Trace". A page
  // can't open the app itself, so the background prepares the History and
  // opens Trace from this tab; if it can't, the bar points at the toolbar button.
  function review(): void {
    if (reviewing || bar === null) return;
    reviewing = true;
    render(lastView);
    void send({ action: "tab_review" }).then((reply) => {
      reviewing = false;
      if (reply && reply.ok === true) sent = true;
      if (reply && reply.view) lastView = reply.view;
      const works = (lastView as { works?: unknown } | null)?.works;
      render(lastView, reply && reply.ok === true ? null
        : web ? `To add ${works === 1 ? "it" : "them"}, ${openTrace()}.` : `To review them, ${openTrace()}.`);
    });
  }
  function render(view: unknown, problem: string | null = null): void {
    if (hidden || !view || typeof view !== "object") return;
    lastView = view;
    const v = view as Record<string, unknown>;
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    const works = number(v.works) ?? 0;
    const read = number(v.pagesRead) ?? 0;
    const total = number(v.totalPages);
    if (v.status !== "running" && v.status !== "paused" && v.status !== "finished") {
      removeBar();
      return;
    }
    bar ??= makeBar();
    let title = web ? "Reading your AO3 History" : "Reading your History";
    let line = "";
    let closable = true;
    if (v.status === "running") {
      const page = total === null ? read + 1 : Math.min(read + 1, total);
      const ofTotal = `${page}${total === null ? "" : ` of ${total}`}`;
      const waiting = v.waitingFor;
      const remaining = number(v.remainingMs);
      const minutes = remaining === null || read === 0 ? null : Math.round(remaining / 60_000);
      line = waiting === "slow_down"
        ? "AO3 asked Trace to slow down. Trying again soon."
        : waiting === "ao3_unwell"
          ? "AO3 isn't answering. Trace will try again shortly."
          : waiting === "network"
            ? "No connection. Trace will try again shortly."
            : web && total !== null
              ? `Page ${ofTotal}` + (minutes === null ? "" : ` · ${timeLeft(minutes)}`)
              : `Page ${ofTotal} · ${plural(works, "story", "stories")}`;
      buttonAction = "pause";
      closable = false;
    } else if (v.status === "paused") {
      title = "Paused";
      line = !web ? `${plural(works, "story", "stories")} kept. To continue, ${openTrace()}.`
        : v.reason === "page_limit" ? `Trace stopped at its page limit. To add what it found, ${openTrace()}.`
        : v.reason === "history_empty" ? "Your AO3 History is empty or turned off."
        : (works ? `Trace has found ${plural(works, "story", "stories")} so far. ` : "") + `To carry on, ${openTrace()}.`;
      buttonAction = null;
    } else if (sent) {
      title = web ? "Ready in Trace" : "History sent to Trace";
      line = !web ? `${plural(works, "story", "stories")}. You pick what to add in Trace.`
        : works === 1 ? "Next, add your story to your Library." : `Next, add your ${plural(works, "story", "stories")} to your Library.`;
      buttonAction = null;
    } else if (web && works === 0) {
      title = "No stories found";
      line = "Your AO3 History is empty or turned off.";
      buttonAction = null;
    } else {
      title = web ? `${plural(works, "story", "stories")} found` : "Your History is ready";
      line = web ? addThem(works) : `${plural(works, "story", "stories")} found on AO3`;
      buttonAction = "review";
    }
    bar.title.textContent = title;
    bar.line.textContent = problem ?? line;
    bar.button.hidden = buttonAction === null;
    bar.button.textContent = buttonAction === "review" ? (reviewing ? "Opening…" : web ? "Continue in Trace" : "Review") : "Pause";
    if (buttonAction === "review") bar.button.setAttribute("data-emphasis", "primary");
    else bar.button.removeAttribute("data-emphasis");
    bar.button.disabled = reviewing;
    bar.close.hidden = !closable;
    bar.track.hidden = v.status === "finished";
    const share = total === null || total === 0 ? 0 : Math.min(1, read / total);
    bar.fill.style.width = `${Math.round(share * 1_000) / 10}%`;
  }

  // Android turns the screen off part-way through a long History, and reading stops with it.
  let awake: WakeLockSentinel | null = null;
  let waking = false;
  const keepAwake = async (): Promise<void> => {
    if (!onAndroid || waking || (awake !== null && !awake.released)) return;
    waking = true;
    try {
      awake = await navigator.wakeLock.request("screen");
      if (stopped) letSleep();
    } catch {
    } finally {
      waking = false;
    }
  };
  const letSleep = (): void => {
    void awake?.release().catch(() => undefined);
    awake = null;
  };

  const read = async (url: string): Promise<Record<string, unknown>> => {
    const controller = new AbortController();
    const limit = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { credentials: "same-origin", cache: "no-store", redirect: "follow", signal: controller.signal });
      const text = await response.text();
      return {
        kind: "response",
        status: response.status,
        url: response.url,
        html: text.length > maxChars ? text.slice(0, maxChars) : text,
        chars: text.length,
        retryAfter: response.headers.get("retry-after"),
        cfMitigated: response.headers.get("cf-mitigated"),
        contentType: response.headers.get("content-type"),
      };
    } catch (_) {
      return { kind: "failed", code: controller.signal.aborted ? "timeout" : "network" };
    } finally {
      clearTimeout(limit);
    }
  };
  const schedule = (ms: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(run, ms);
  };
  function stop(): void {
    stopped = true;
    letSleep();
    if (timer !== null) clearTimeout(timer);
    document.removeEventListener("visibilitychange", shown);
    delete scope[key];
  }
  async function run(): Promise<void> {
    timer = null;
    if (stopped || busy || document.visibilityState !== "visible") return;
    busy = true;
    let next: Record<string, unknown> | null = null;
    try {
      next = await send({ action: "tab_tick" });
      if (typeof next?.web === "boolean") web = next.web;
      if (next?.view) render(next.view);
      if (next && typeof next.fetch === "string" && typeof next.token === "string") {
        const answer = await read(next.fetch);
        next = await send({ action: "tab_answer", token: next.token, answer });
        if (typeof next?.web === "boolean") web = next.web;
        if (next?.view) render(next.view);
      }
    } finally {
      busy = false;
    }
    if (stopped) return;
    if (next === null) {
      letSleep();
      schedule(10_000);
      return;
    }
    if (next.stop === true) {
      stop();
      return;
    }
    if (next.reading === false) letSleep();
    else void keepAwake();
    const wait = typeof next.wait === "number" && Number.isFinite(next.wait) ? next.wait : 10_000;
    schedule(Math.min(Math.max(wait, 500), 16 * 60_000));
  }
  function shown(): void {
    if (document.visibilityState === "visible" && !busy) schedule(500);
  }
  document.addEventListener("visibilitychange", shown);
  scope[key] = { poke: () => { if (!busy) schedule(500); } };
  schedule(0);
  return "started";
}

export function signedInNamesInTab(): unknown {
  const names = new Set<string>();
  for (const link of Array.from(document.querySelectorAll("a[href]"))) {
    const match = /^\/users\/([A-Za-z0-9_]{1,40})\/readings\/?$/.exec(link.getAttribute("href") ?? "");
    if (match?.[1]) names.add(match[1]);
  }
  const toggle = document.querySelector("#greeting a.dropdown-toggle[href^='/users/']");
  const own = /^\/users\/([A-Za-z0-9_]{1,40})\/?$/.exec(toggle?.getAttribute("href") ?? "");
  if (own?.[1]) names.add(own[1]);
  return Array.from(names);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, 200) : null;
}

export function loadedPageFromTab(value: unknown): LoadedPage {
  if (!isRecord(value)) return { kind: "failed", code: "tab_no_result" };
  if (value.kind === "failed") return { kind: "failed", code: value.code === "timeout" ? "timeout" : "network" };
  if (
    value.kind !== "response" ||
    typeof value.status !== "number" ||
    typeof value.url !== "string" ||
    typeof value.html !== "string"
  ) {
    return { kind: "failed", code: "tab_no_result" };
  }
  const html = value.html.length > MAX_HISTORY_PAGE_CHARS ? value.html.slice(0, MAX_HISTORY_PAGE_CHARS) : value.html;
  return {
    kind: "response",
    status: value.status,
    url: value.url,
    html,
    chars: typeof value.chars === "number" && Number.isSafeInteger(value.chars) ? value.chars : html.length,
    retryAfter: stringOrNull(value.retryAfter),
    cfMitigated: stringOrNull(value.cfMitigated),
    contentType: stringOrNull(value.contentType),
  };
}

export function traceWebSender(sender: unknown, extensionId: string | undefined, webOrigin: string): boolean {
  if (!isRecord(sender) || !isRecord(sender.tab) || typeof sender.tab.id !== "number") return false;
  if (typeof extensionId === "string" && sender.id !== extensionId) return false;
  const raw = typeof sender.url === "string" ? sender.url : sender.tab.url;
  try {
    return typeof raw === "string" && new URL(raw).origin === new URL(webOrigin).origin;
  } catch {
    return false;
  }
}

export function ao3TabSender(sender: unknown, extensionId: string | undefined): number | null {
  if (!isRecord(sender) || !isRecord(sender.tab) || typeof sender.tab.id !== "number") return null;
  if (typeof extensionId === "string" && sender.id !== extensionId) return null;
  const raw = typeof sender.url === "string" ? sender.url : sender.tab.url;
  try {
    const url = new URL(String(raw));
    return url.protocol === "https:" && url.hostname === "archiveofourown.org" ? sender.tab.id : null;
  } catch {
    return null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | "timeout"> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve("timeout"), ms);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

function randomToken(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface HistoryImportEnvironment {
  readonly runtime: RuntimePort;
  readonly tabs: TabsPort;
  readonly scripting?: ScriptingPort;
  readonly permissions?: PermissionsPort;
  readonly alarms: AlarmsPort;
  readonly storageMode: "callback" | "promise";
  readonly databaseFactory: IDBFactory | null;
  readonly account: () => Promise<string | null>;
  readonly whenAccountLeaves: (cleanup: () => Promise<void>) => void;
  readonly saveActivity: () => { readonly inFlight: number; readonly lastEndedAt: number };
  readonly handOffHistory?: (
    build: (read: HistoryRead | null) => Promise<HistoryParts | null>,
    coverage: HistoryCoverage,
  ) => Promise<HistoryHandoffResult | WebHistoryOffer | { readonly ok: false; readonly error: "not_authenticated" }>;
  readonly reviewOnWeb?: () => Promise<boolean>;
  readonly webHistory?: {
    readonly origin: string;
    readonly answer: (message: unknown) => Promise<WebHistoryAnswer | null>;
    readonly discard: () => Promise<void>;
  };
  readonly store?: HistoryStore;
  readonly turn?: HistoryTurn;
}

export type SheetError =
  | "no_site_access"
  | "open_ao3_first"
  | "signed_out"
  | "username_unclear"
  | "not_connected"
  | "already_started"
  | "storage_full"
  | "storage_write_failed"
  | "storage_read_failed"
  | "review_not_ready"
  | "history_handoff_unavailable"
  | "not_authenticated"
  | "unknown_action";

export type SheetReply =
  | {
      readonly ok: true;
      readonly view: HistoryRunView;
      readonly startable?: boolean;
      readonly reading?: boolean;
      readonly web?: boolean;
      readonly pageMs?: number;
      readonly handoff?: { readonly handoffID: string; readonly expiresAtMs: number; readonly url?: string };
    }
  | {
      readonly ok: false;
      readonly error: SheetError;
      readonly view?: HistoryRunView;
      readonly startable?: boolean;
      readonly web?: boolean;
    };

export function installAo3HistoryImport(environment: HistoryImportEnvironment): Ao3HistoryImport {
  const { runtime, tabs, scripting, permissions, alarms, storageMode } = environment;
  const call = <T,>(target: unknown, method: string, args: readonly unknown[]) =>
    extensionCall<T>(target as Record<string, (...args: unknown[]) => unknown>, method, args, runtime, storageMode);

  async function ao3Tab(sourceTabId: number | null): Promise<{ readonly id: number; readonly url: URL } | LoadFailCode> {
    if (sourceTabId === null || tabs.get === undefined) return "tab_gone";
    let tab: unknown;
    try {
      tab = await call(tabs, "get", [sourceTabId]);
    } catch {
      return "tab_gone";
    }
    if (!isRecord(tab) || typeof tab.url !== "string") return "no_site_access";
    let url: URL;
    try {
      url = new URL(tab.url);
    } catch {
      return "tab_not_ao3";
    }
    return url.protocol === "https:" && url.hostname === "archiveofourown.org" ? { id: sourceTabId, url } : "tab_not_ao3";
  }

  async function inTab<T>(tabId: number, func: (...args: never[]) => unknown, args: readonly unknown[]): Promise<T | LoadFailCode> {
    if (scripting?.executeScript === undefined) return "tab_no_result";
    try {
      const results = await withTimeout(
        call<unknown>(scripting, "executeScript", [{ target: { tabId, frameIds: [0] }, func, args }]),
        REQUEST_TIMEOUT_MS + 5_000,
      );
      if (results === "timeout") return "timeout";
      const first: unknown = Array.isArray(results) ? results[0] : undefined;
      return isRecord(first) && "result" in first ? first.result as T : "tab_no_result";
    } catch {
      return "tab_no_result";
    }
  }

  // A tab showing the desktop site doesn't say it's on Android.
  async function onAndroid(): Promise<boolean> {
    if (runtime.getPlatformInfo === undefined) return false;
    const info = await call<unknown>(runtime, "getPlatformInfo", []).catch(() => null);
    return isRecord(info) && info.os === "android";
  }

  const store = environment.store ??
    (environment.databaseFactory === null ? new MemoryHistoryStore() : new IndexedDbHistoryStore(environment.databaseFactory));

  const history = new Ao3HistoryImport({
    store,
    clock: { now: () => Date.now() },
    random: () => Math.random(),
    newId: randomToken,
    account: environment.account,
    saveActivity: environment.saveActivity,
    ...(environment.turn === undefined ? {} : { turn: environment.turn }),
    async ensureLoop(sourceTabId) {
      const tab = await ao3Tab(sourceTabId);
      if (typeof tab === "string") return "failed";
      const web = await (environment.reviewOnWeb?.() ?? Promise.resolve(false)).catch(() => false);
      const result = await inTab<unknown>(
        tab.id,
        ao3HistoryLoopInTab as (...args: never[]) => unknown,
        [AO3_HISTORY_IMPORT_MESSAGE, MAX_HISTORY_PAGE_CHARS, REQUEST_TIMEOUT_MS, web, await onAndroid()],
      );
      return result === "started" || result === "running" ? result : "failed";
    },
    ...(alarms.create === undefined
      ? {}
      : {
          alarm: {
            start: () => call<void>(alarms, "create", [AO3_HISTORY_IMPORT_ALARM, { periodInMinutes: 1 }]),
            stop: () => call<void>(alarms, "clear", [AO3_HISTORY_IMPORT_ALARM]).then(() => undefined),
          },
        }),
  });
  environment.whenAccountLeaves(() => history.accountLeft());

  async function siteAllowed(): Promise<boolean> {
    if (permissions?.contains === undefined) return true;
    return (await call<boolean>(permissions, "contains", [{ origins: [AO3_SITE_PATTERN] }]).catch(() => false)) === true;
  }

  async function signedInUser(tabId: number | null): Promise<string | { readonly error: SheetError }> {
    if (!(await siteAllowed())) return { error: "no_site_access" };
    const tab = await ao3Tab(tabId);
    if (tab === "no_site_access") return { error: "no_site_access" };
    if (typeof tab === "string") return { error: "open_ao3_first" };
    const names = await inTab<unknown>(tab.id, signedInNamesInTab as (...args: never[]) => unknown, []);
    if (!Array.isArray(names)) return { error: names === "timeout" ? "open_ao3_first" : "no_site_access" };
    const valid = names.filter((name): name is string => typeof name === "string" && AO3_USERNAME_PATTERN.test(name));
    const unique = [...new Set(valid.map((name) => name.toLowerCase()))];
    if (unique.length === 0) return { error: "signed_out" };
    if (unique.length > 1) return { error: "username_unclear" };
    return valid[0]!;
  }

  async function review(): Promise<SheetReply> {
    const view = await history.view();
    if ((view.status !== "finished" && view.status !== "paused") || view.works === 0) return { ok: false, error: "review_not_ready", view };
    if (environment.handOffHistory === undefined) return { ok: false, error: "history_handoff_unavailable", view };
    const result = await environment.handOffHistory(
      async (read) => historyParts(await history.works(), new Date().toISOString(), read),
      { complete: view.status === "finished", since: null, through: view.through, deleted: view.deleted, unreadable: view.unreadable,
        started: view.startedAt === null ? null : new Date(view.startedAt).toISOString() },
    );
    if (!result.ok) {
      const web = await (environment.reviewOnWeb?.() ?? Promise.resolve(false)).catch(() => false);
      return { ok: false, error: result.error, view, web };
    }
    if (view.status === "finished") await history.handedOff();
    const after = result.state === "opened_on_web" ? await history.sentToWeb() : await history.view();
    return result.state === "opened_on_web"
      ? { ok: true, view: after, handoff: { handoffID: result.handoffID, expiresAtMs: result.expiresAtMs, url: result.url } }
      : { ok: true, view: after, handoff: { handoffID: result.handoffID, expiresAtMs: result.expiresAtMs } };
  }

  // The bar's Review on the AO3 page: the same hand-over as the popup's, then
  // the background opens Trace from that tab, as the popup does.
  async function reviewFromPage(tabId: number): Promise<SheetReply> {
    const reply = await review();
    if (!reply.ok || reply.handoff === undefined) return reply;
    try {
      if (reply.handoff.url !== undefined) await call<unknown>(tabs, "create", [{ url: reply.handoff.url }]);
      else if (tabs.update !== undefined) {
        await call<unknown>(tabs, "update", [tabId, { url: `traceauth://open?destination=history-import&handoff=${reply.handoff.handoffID}` }]);
      } else return { ok: false, error: "history_handoff_unavailable", view: reply.view };
    } catch {
      return { ok: false, error: "history_handoff_unavailable", view: reply.view };
    }
    return reply;
  }

  const isReading = (view: HistoryRunView) => view.status === "running" && history.reading;

  async function handle(message: Record<string, unknown>): Promise<SheetReply> {
    const tabId = typeof message.tabId === "number" && Number.isSafeInteger(message.tabId) ? message.tabId : null;
    switch (message.action) {
      case "status": {
        void history.wake(tabId);
        const [account, tab, web] = await Promise.all([environment.account().catch(() => null), ao3Tab(tabId),
          (environment.reviewOnWeb?.() ?? Promise.resolve(false)).catch(() => false)]);
        const startable = account !== null && typeof tab !== "string";
        const view = await history.view().catch(() => null);
        if (view === null) return { ok: false, error: "storage_read_failed", startable, web };
        return { ok: true, view, startable, web, pageMs: pageEstimateMs() };
      }
      case "start": {
        const user = await signedInUser(tabId);
        if (typeof user !== "string") return { ok: false, error: user.error, view: await history.view() };
        const started = await history.start(user, tabId);
        return "error" in started
          ? { ok: false, error: started.error, view: await history.view() }
          : { ok: true, view: started, reading: isReading(started) };
      }
      case "pause":
        return { ok: true, view: await history.pause() };
      case "resume": {
        if (!(await siteAllowed())) return { ok: false, error: "no_site_access", view: await history.view() };
        const view = await history.resume(tabId);
        return { ok: true, view, reading: isReading(view) };
      }
      case "delete": {
        await environment.webHistory?.discard().catch(() => undefined);
        return { ok: true, view: await history.delete() };
      }
      case "review":
        return review();
      default:
        return { ok: false, error: "unknown_action" };
    }
  }

  const loopOffered = new Map<number, number>();

  runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!isRecord(message)) return false;
    const pageTab = ao3TabSender(sender, runtime.id);
    if (message.type === AO3_HISTORY_IMPORT_MESSAGE && pageTab !== null) {
      const withView = (instruction: unknown) => Promise.all([history.view(),
        (environment.reviewOnWeb?.() ?? Promise.resolve(false)).catch(() => false)])
        .then(([view, web]) => ({ ...(instruction as object), view, web }), () => instruction);
      if (message.action === "tab_tick") {
        void history.tick(pageTab).then(withView).then(sendResponse, () => sendResponse({ wait: 10_000, reading: false }));
        return true;
      }
      if (message.action === "tab_answer" && typeof message.token === "string") {
        void history.answer(message.token, loadedPageFromTab(message.answer))
          .then(withView).then(sendResponse, () => sendResponse({ wait: 10_000, reading: false }));
        return true;
      }
      if (message.action === "tab_review") {
        void reviewFromPage(pageTab).then(sendResponse, () => sendResponse({ ok: false, error: "unknown_action" }));
        return true;
      }
      if (message.action === "tab_pause") {
        void history.pause().then((view) => sendResponse({ stop: true, view }), () => sendResponse({ ok: false }));
        return true;
      }
      return false;
    }
    if (pageTab !== null) {
      const now = Date.now();
      if (now - (loopOffered.get(pageTab) ?? 0) >= 5_000) {
        loopOffered.set(pageTab, now);
        void history.wake(pageTab);
      }
      return false;
    }
    if ((message.type === WEB_HISTORY_REQUEST || message.type === WEB_HISTORY_RECEIVED) &&
        environment.webHistory !== undefined) {
      if (!traceWebSender(sender, runtime.id, environment.webHistory.origin)) return false;
      void environment.webHistory.answer(message)
        .then((answer) => sendResponse(answer ?? { ok: false, error: "history_handoff_unknown" }),
          () => sendResponse({ ok: false, error: "history_handoff_unknown" }));
      return true;
    }
    if (message.type !== AO3_HISTORY_IMPORT_MESSAGE) return false;
    if (!isPopupSender(sender, runtime.id)) return false;
    void handle(message).then(sendResponse, () => sendResponse({ ok: false, error: "unknown_action" }));
    return true;
  });
  alarms.onAlarm?.addListener((alarm) => {
    if (alarm.name === AO3_HISTORY_IMPORT_ALARM) void history.wake();
  });
  globalThis.setTimeout(() => void history.wake(), 1_500);
  return history;
}
