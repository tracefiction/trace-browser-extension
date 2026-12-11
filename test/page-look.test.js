const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const RESOURCES = path.join(__dirname, "..", "Shared (Extension)", "Resources");
const read = (file) => fs.readFileSync(path.join(RESOURCES, file), "utf8");
const PAGE_FILES = ["collector.js", "library-overlay.js", "trace-finish-qualify.js"];
const IPHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

function luminance(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The app's release dark palette (trace-apple-client, TraceDarkPalette.ink,
// the one TraceDarkPalette.releaseDefault draws).
const APP_DARK = {
  ground: "#07090c", surface: "#121418", rule: "#212429", text: "#f2f5f8", "text-2": "#b4bcc6",
  "text-3": "#9aa3ae", action: "#fc6a38", "action-ink": "#07090c", warning: "#e7a19f",
};

test("dark popup and history-import bar use the app's dark palette and vermilion", () => {
  const css = read("popup.css");
  const darkRoot = css.match(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/)[1];
  for (const [name, value] of Object.entries(APP_DARK)) {
    assert.match(darkRoot, new RegExp(`--${name}:\\s*${value};`), `dark --${name} is the app's ${value}`);
  }
  assert.doesNotMatch(css + read("background.js"), /ff8458/i, "the old pale vermilion is gone");
  const runtime = fs.readFileSync(path.join(__dirname, "..", "src", "extension-runtime", "ao3-history-import-runtime.mts"), "utf8");
  // The bar follows the AO3 page's own background: dark pages get the dark
  // vermilion, light pages the light one, never the phone's dark mode.
  assert.match(runtime, /--action:#fc6a38;--action-ink:#07090c;/);
  assert.match(runtime, /--action:#c24c22;--action-ink:#ffffff;/);
  assert.doesNotMatch(runtime, /prefers-color-scheme/);
});

test("page panel font sizes scale from the system body and default to the old px", () => {
  const sizePattern = /calc\((\d+(?:\.\d+)?)px\*(var\(--trace-page-scale,1\)|min\(var\(--trace-page-scale,1\),1\.647\))\)/g;
  for (const file of PAGE_FILES) {
    const src = read(file);
    assert.doesNotMatch(src, /font:\s*(?:\d00\s+)?\d+(?:\.\d+)?px/, `${file} has no fixed px font`);
    assert.doesNotMatch(src, /font:"\s*\+[^+\n]*\+\s*" \d+(?:\.\d+)?px/, `${file} has no fixed px font`);
    assert.doesNotMatch(src.replace(/font-size:0;font:-apple-system-body/g, ""), /font-size:\s*\d/, `${file} has no fixed px font-size`);
    const sizes = [...src.matchAll(sizePattern)];
    assert.ok(sizes.length > 10, `${file} sizes its text from --trace-page-scale`);
    for (const [, px] of sizes) {
      // Unset (desktop, or iOS at the default 17 px body) the scale is 1, so
      // each size is exactly the px value it had before.
      assert.ok([12, 12.5, 13, 14, 15, 17].includes(Number(px)), `${file} keeps ${px}px at the default`);
    }
  }
  // Row controls among AO3's own text grow only to the first accessibility
  // size (AX1 body 28 pt / 17 pt).
  assert.equal(Math.round((28 / 17) * 1000) / 1000, 1.647);
  const lens = read("library-overlay.js").match(/function textActionStyle[\s\S]*?\n  }\n/)[0];
  assert.match(lens, /calc\(12\.5px\*min\(var\(--trace-page-scale,1\),1\.647\)\)/);
  const finish = read("trace-finish-qualify.js");
  assert.doesNotMatch(finish, /min\(var\(--trace-page-scale/, "the finish confirmation grows fully");
});

function pageWindow(ua, bodyPx) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://archiveofourown.org/works/1", runScripts: "outside-only",
  });
  const { window } = dom;
  Object.defineProperty(window.navigator, "userAgent", { value: ua, configurable: true });
  const real = window.getComputedStyle.bind(window);
  window.getComputedStyle = (node) => {
    const style = real(node);
    // jsdom drops the -apple-system-body declaration like a browser without
    // it, leaving the probe at 0px; Safari resolves it to the body size.
    if (bodyPx != null && node.getAttribute && node.getAttribute("aria-hidden") === "true" && node.style.visibility === "hidden") {
      return { fontSize: `${bodyPx}px`, backgroundColor: style.backgroundColor };
    }
    return style;
  };
  return window;
}

function textScaleBlock(file) {
  const src = read(file);
  return src.slice(src.indexOf("function traceMeasureSystemTextScale()"), src.indexOf("function traceRefreshPageTokens()"));
}

for (const file of ["collector.js", "library-overlay.js"]) {
  test(`${file} sets the text scale on iOS only`, () => {
    const block = textScaleBlock(file);
    const cases = [
      [MAC_UA, 23, null], [IPHONE_UA, 17, "1"], [IPHONE_UA, 23, "1.353"], [IPHONE_UA, 14, "1"], [IPHONE_UA, null, null],
      // The largest accessibility sizes stop at twice the default.
      [IPHONE_UA, 34, "2"], [IPHONE_UA, 53, "2"],
    ];
    for (const [ua, px, expected] of cases) {
      const window = pageWindow(ua, px);
      window.eval(block);
      assert.equal(window.traceSystemTextScale(), expected, `${ua.slice(13, 19)} body ${px}`);
      assert.equal(window.document.body.children.length, 0, "the probe is removed");
    }
  });

  test(`${file} measures the text scale once and again when the page comes back`, () => {
    const window = pageWindow(IPHONE_UA, 23);
    let probes = 0;
    const getStyle = window.getComputedStyle;
    window.getComputedStyle = (node) => {
      if (node.getAttribute && node.getAttribute("aria-hidden") === "true") probes += 1;
      return getStyle(node);
    };
    window.eval(textScaleBlock(file));
    for (let i = 0; i < 20; i += 1) assert.equal(window.traceSystemTextScale(), "1.353");
    assert.equal(probes, 1, "rows reuse one measurement");

    window.getComputedStyle = (node) => {
      if (node.getAttribute && node.getAttribute("aria-hidden") === "true") {
        probes += 1;
        return { fontSize: "28px" };
      }
      return getStyle(node);
    };
    Object.defineProperty(window.document, "visibilityState", { value: "hidden", configurable: true });
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    assert.equal(probes, 1, "a hidden page isn't measured");
    Object.defineProperty(window.document, "visibilityState", { value: "visible", configurable: true });
    window.document.dispatchEvent(new window.Event("visibilitychange"));
    assert.equal(probes, 2);
    assert.equal(window.traceSystemTextScale(), "1.647");
    assert.equal(window.document.body.style.getPropertyValue("--trace-page-scale"), "1.647", "panels on screen follow");
    assert.equal(window.document.documentElement.style.getPropertyValue("--trace-page-scale"), "1.647");

    window.getComputedStyle = (node) => {
      if (node.getAttribute && node.getAttribute("aria-hidden") === "true") {
        probes += 1;
        return { fontSize: "17px" };
      }
      return getStyle(node);
    };
    window.dispatchEvent(new window.Event("pageshow"));
    assert.equal(probes, 3);
    assert.equal(window.traceSystemTextScale(), "1");
    assert.equal(window.document.body.style.getPropertyValue("--trace-page-scale"), "1");
  });
}

function finishWindow(ua, bodyPx) {
  const window = pageWindow(ua, bodyPx);
  const clock = { now: 1_000, timers: new Map(), nextId: 1 };
  window.Date.now = () => clock.now;
  window.setTimeout = (fn, ms) => { const id = clock.nextId++; clock.timers.set(id, { fn, at: clock.now + ms }); return id; };
  window.clearTimeout = (id) => { clock.timers.delete(id); };
  clock.advance = (ms) => {
    const end = clock.now + ms;
    for (;;) {
      const due = [...clock.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      clock.now = due[1].at;
      clock.timers.delete(due[0]);
      due[1].fn();
    }
    clock.now = end;
  };
  window.eval(read("trace-finish-qualify.js"));
  return { window, clock };
}

test("the finish confirmation takes the iOS text scale", () => {
  const { window } = finishWindow(IPHONE_UA, 21);
  window.TraceFinishQualify.toast({ kind: "finished", story: { title: "A story" } });
  const toast = window.document.querySelector("[data-trace-finish-toast]");
  assert.equal(toast.style.getPropertyValue("--trace-page-scale"), "1.235");
  const desktop = finishWindow(MAC_UA, 21).window;
  desktop.TraceFinishQualify.toast({ kind: "finished", story: { title: "A story" } });
  assert.equal(desktop.document.querySelector("[data-trace-finish-toast]").style.getPropertyValue("--trace-page-scale"), "");
});

test("the finish confirmation's countdown pauses while focus or a pointer is on it", () => {
  const { window, clock } = finishWindow(MAC_UA);
  const opened = [];
  window.TraceFinishQualify.toast({ kind: "finished", story: { title: "A story" }, onOpenInTrace: () => opened.push(1) });
  const toast = window.document.querySelector("[data-trace-finish-toast]");
  const action = toast.querySelector("[data-trace-finish-toast-open]");
  const gone = () => toast.style.opacity === "0";

  clock.advance(10_000);
  action.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
  clock.advance(60_000);
  assert.ok(!gone(), "stays while keyboard focus is on Open in Trace");

  action.dispatchEvent(new window.FocusEvent("focusout", { bubbles: true }));
  clock.advance(3_999);
  assert.ok(!gone(), "resumes with what was left");
  clock.advance(1);
  assert.ok(gone(), "then dismisses");

  const second = finishWindow(MAC_UA);
  second.window.TraceFinishQualify.toast({ kind: "caughtup", story: {} });
  const t2 = second.window.document.querySelector("[data-trace-finish-toast]");
  second.clock.advance(13_000);
  t2.dispatchEvent(new second.window.Event("pointerenter"));
  second.clock.advance(30_000);
  assert.notEqual(t2.style.opacity, "0", "stays under the pointer");
  t2.dispatchEvent(new second.window.Event("pointerleave"));
  second.clock.advance(2_999);
  assert.notEqual(t2.style.opacity, "0", "resumes with at least 3 s");
  second.clock.advance(1);
  assert.equal(t2.style.opacity, "0");
});

test("switches get a soft thumb shadow and darker edges only with more contrast", () => {
  const css = read("popup.css");
  const root = css.match(/^:root\s*\{([^}]*)\}/m)[1];
  const lightEdge = root.match(/--control-edge:\s*(#[0-9a-f]{6});/)[1];
  assert.equal(lightEdge, root.match(/--rule:\s*(#[0-9a-f]{6});/)[1], "by default the edge stays the divider colour");

  const contrastBlocks = [...css.matchAll(/@media\s*\(prefers-contrast:\s*more\)([^{]*)\{\s*:root\s*\{([^}]*)\}/g)];
  assert.equal(contrastBlocks.length, 2, "light and dark contrast blocks");
  for (const [, query, body] of contrastBlocks) {
    assert.doesNotMatch(body, /--rule:/, "dividers keep their colour");
    const edge = body.match(/--control-edge:\s*(#[0-9a-f]{6});/)[1];
    const grounds = /dark/.test(query) ? ["#07090c", "#121418", "#1d1f23"] : ["#ffffff", "#f8fafc", "#e9eef3"];
    for (const ground of grounds) {
      assert.ok(contrast(edge, ground) >= 3, `${edge} on ${ground} is ${contrast(edge, ground).toFixed(2)}:1`);
    }
  }
  assert.ok(css.indexOf("prefers-contrast: more") > css.indexOf("prefers-color-scheme: dark"), "contrast overrides the dark palette");

  for (const rule of [/\.popup-switch-row input \{([^}]*)\}/, /\.popup-switch-row input:checked \{([^}]*)\}/]) {
    const body = css.match(rule)[1];
    assert.match(body, /var\(--switch-thumb\)[^,]*,[^,]*\),\s*radial-gradient\([^;]*var\(--thumb-shadow\)/,
      "the thumb sits over its shadow");
  }
});

test("the finish confirmation caps the text scale and follows a new text size", () => {
  const { window } = finishWindow(IPHONE_UA, 53);
  window.TraceFinishQualify.toast({ kind: "finished", story: { title: "A story" } });
  const toast = window.document.querySelector("[data-trace-finish-toast]");
  assert.equal(toast.style.getPropertyValue("--trace-page-scale"), "2", "stops at twice the default");

  const getStyle = window.getComputedStyle;
  window.getComputedStyle = (node) => {
    if (node.getAttribute && node.getAttribute("aria-hidden") === "true" && node.style.visibility === "hidden") {
      return { fontSize: "21px", backgroundColor: "" };
    }
    return getStyle(node);
  };
  window.TraceFinishQualify.toast({ kind: "caughtup", story: {} });
  const toasts = window.document.querySelectorAll("[data-trace-finish-toast]");
  assert.equal(toasts[1].style.getPropertyValue("--trace-page-scale"), "2", "measured once per page");

  window.dispatchEvent(new window.Event("pageshow"));
  for (const t of toasts) {
    assert.equal(t.style.getPropertyValue("--trace-page-scale"), "1.235", "panels on screen follow the new size");
  }
});

test("the finish countdown stays paused after Undo while the card has focus or the pointer", () => {
  function undone(setup) {
    const { window, clock } = finishWindow(MAC_UA);
    const anchor = window.document.createElement("p");
    window.document.body.appendChild(anchor);
    window.TraceFinishQualify.done({
      kind: "finished",
      story: { title: "A story" },
      anchorEl: anchor,
      previousLabel: "Reading",
      autoDismissMs: 0,
      undoneDismissMs: 6000,
      onUndo: ({ resolve }) => resolve("Reading"),
    });
    const card = window.document.querySelector("[data-trace-finish-done]");
    if (setup) setup(window, card);
    card.querySelector("[data-trace-finish-undo]").click();
    return { window, clock, card, gone: () => card.style.opacity === "0" };
  }

  const focus = undone();
  assert.equal(focus.window.document.activeElement, focus.card, "Undo moves focus to the card");
  focus.clock.advance(60_000);
  assert.ok(!focus.gone(), "stays while the card itself has focus");
  focus.card.dispatchEvent(new focus.window.FocusEvent("focusout", { bubbles: true }));
  focus.clock.advance(5_999);
  assert.ok(!focus.gone());
  focus.clock.advance(1);
  assert.ok(focus.gone(), "dismisses after focus leaves");

  const hover = undone((window, card) => {
    const matches = card.matches.bind(card);
    card.matches = (selector) => (selector === ":hover" ? true : matches(selector));
  });
  hover.window.document.activeElement.blur();
  hover.card.dispatchEvent(new hover.window.FocusEvent("focusout", { bubbles: true }));
  hover.clock.advance(60_000);
  assert.ok(!hover.gone(), "stays while the pointer is already on the card");
  hover.card.dispatchEvent(new hover.window.Event("pointerleave"));
  hover.clock.advance(6_000);
  assert.ok(hover.gone());
});
