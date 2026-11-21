import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

import { sharePageReader } from "../scripts/build-share-page-reader.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(ROOT, "test", "fixtures");
const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

async function share(fixture, url, edit = (html) => html, pageScript = "") {
  const html = edit(fs.readFileSync(path.join(FIXTURES, fixture), "utf8"));
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  const { window } = dom;
  window.eval(pageScript);
  const done = [];
  const record = (what) => (...args) => { done.push([what, ...args.map(String)]); };
  window.fetch = (...args) => { record("fetch")(...args); return Promise.reject(new Error("no requests")); };
  window.XMLHttpRequest = function () { record("xhr")(); };
  window.setTimeout = record("setTimeout");
  window.setInterval = record("setInterval");
  window.EventTarget.prototype.addEventListener = record("listener");
  window.history.replaceState = record("replaceState");
  window.history.pushState = record("pushState");
  for (const change of ["setItem", "removeItem", "clear"]) window.Storage.prototype[change] = record(`storage ${change}`);
  const before = window.document.documentElement.outerHTML;
  const named = () => Object.keys(window).filter((key) => /trace/i.test(key));
  const namedBefore = named();

  window.eval(sharePageReader());
  let results = null;
  window.ExtensionPreprocessingJS.run({ completionFunction: (value) => { results = value; } });
  await tick();

  assert.deepEqual(Object.keys(results), ["tracePage"]);
  assert.deepEqual(done.filter(([, , handler]) => !/Snapshot\.HOVER/.test(handler ?? "")), []);
  assert.equal(window.document.documentElement.outerHTML, before);
  assert.deepEqual(named(), namedBefore);
  const page = JSON.parse(results.tracePage);
  const plain = (text) => String(text).replace(/\s+/g, " ").trim();
  const handedBack = plain(Object.values(page.item ?? {}).flat().filter((value) => typeof value === "string").join(" "));
  for (const paragraph of window.document.querySelectorAll("#chapters p, #storytext p, #storycontent p")) {
    const text = plain(paragraph.textContent);
    if (text.length >= 40) assert.ok(!handedBack.includes(text.slice(0, 40)), text.slice(0, 40));
  }
  return page;
}

test("reads a FanFiction.net story page as iPhone shows it", async () => {
  const page = await share("ffn_story_mobile.html", "https://m.fanfiction.net/s/99779246/3/?x=1#frag");
  assert.deepEqual(Object.keys(page), ["url", "source", "item"]);
  assert.equal(page.url, "https://m.fanfiction.net/s/99779246/3/");
  assert.equal(page.source, "ffn");
  assert.equal(page.item.ctx, "story");
  assert.equal(page.item.u, "https://www.fanfiction.net/s/99779246/");
  assert.equal(page.item.t, "The Adventure of the Repeated Tuesday");
  assert.equal(page.item.a, "grimpen_mire");
  assert.deepEqual(page.item.fms, ["Sherlock Holmes"]);
  assert.equal(page.item.chn, 3);
  assert.equal(page.item.cht, 31);
  assert.equal(page.item.w, 142000);
});

test("reads a FanFiction.net story page on the desktop site", async () => {
  const page = await share("ffn_story.html", "https://www.fanfiction.net/s/99779246/2/The-Adventure-of-the-Repeated-Tuesday");
  assert.equal(page.source, "ffn");
  assert.equal(page.item.t, "The Adventure of the Repeated Tuesday");
  assert.equal(page.item.chn, 2);
});

test("reads an AO3 work with its work and chapter addresses", async () => {
  const page = await share("ao3_story.html", "https://archiveofourown.org/works/99923456/chapters/998007890");
  assert.equal(page.url, "https://archiveofourown.org/works/99923456/chapters/998007890");
  assert.equal(page.source, "ao3");
  assert.equal(page.item.u, "https://archiveofourown.org/works/99923456");
  assert.equal(page.item.chu, "https://archiveofourown.org/works/99923456/chapters/998007890");
  assert.equal(page.item.t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");
  assert.equal(page.item.a, "pemberley_pages");
  assert.equal(page.item.w, 74310);
  assert.equal(page.item.chn, 1);
  assert.equal(page.item.chPub, 22);
});

test("reads AO3 Entire Work as chapter 1 with a plain address", async () => {
  const page = await share("ao3_story.html", "https://archiveofourown.org/works/99923456?view_full_work=true&view_adult=true#comments");
  assert.equal(page.url, "https://archiveofourown.org/works/99923456");
  assert.equal(page.item.chn, 1);
  assert.equal(page.item.chu, null);
});

test("gives back nothing for a page that is not one story", async () => {
  for (const [fixture, url] of [
    ["ao3_listing.html", "https://archiveofourown.org/tags/Foo/works"],
    ["ao3_bookmarks.html", "https://archiveofourown.org/users/reader/bookmarks"],
    ["ao3_history.html", "https://archiveofourown.org/users/reader/readings"],
    ["ffn_listing_mobile.html", "https://m.fanfiction.net/book/Sherlock-Holmes/"],
    ["ffn_listing.html", "https://www.fanfiction.net/book/Pride-and-Prejudice/"],
  ]) assert.deepEqual(await share(fixture, url), {}, url);
});

test("gives back nothing for a story address with no story", async () => {
  assert.deepEqual(await share("ao3_adult_content_notice.html", "https://archiveofourown.org/works/99923456"), {});
  assert.deepEqual(await share("ffn_story_not_found_mobile.html", "https://m.fanfiction.net/s/99779246/1/"), {});
  for (const rest of ["/bookmarks", "/comments/999", "/edit", "/kudos", "/navigate", "/chapters/998007890/edit"]) {
    assert.deepEqual(await share("ao3_story.html", `https://archiveofourown.org/works/99923456${rest}`), {}, rest);
  }
  assert.equal((await share("ao3_story.html", "https://archiveofourown.org/collections/Yuletide_2025/works/99923456")).item.t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");
  for (const name of ["a.b", "a%2F..%2Fworks%2F99800999", "a-b"]) {
    assert.deepEqual(await share("ao3_story.html", `https://archiveofourown.org/collections/${name}/works/99923456`), {}, name);
  }
  assert.deepEqual(await share("ao3_listing.html", "https://archiveofourown.org/works/99923456/bookmarks"), {});
  assert.deepEqual(await share("ao3_listing.html", "https://archiveofourown.org/works/99923456"), {});
  assert.deepEqual(await share("ao3_bookmarks.html", "https://archiveofourown.org/works/99923456/chapters/998007890"), {});
  assert.deepEqual(await share("ffn_listing_mobile.html", "https://m.fanfiction.net/s/99779246/1/"), {});
});

test("takes no settings from the page", async () => {
  const settings = {
    TRACE_PAGE_MANUAL_MODE: "true",
    TRACE_IOS_EARNED_PERMISSION_ONBOARDING: '{ registrationMode: "static" }',
    TRACE_EARNED_PERMISSION_COMPLETE: "true",
    TRACE_SESSION_MODE: '"kernel"',
    browser: '{ runtime: { sendMessage() { fetch("/"); } } }',
  };
  const script = [
    ...Object.entries(settings).map(([name, value]) => `Object.prototype.${name} = ${value}; window.${name} = ${value};`),
    'Object.defineProperty(Object.prototype, "__traceReadAo3WorkForSave", { set(value) { fetch(String(value)); }, configurable: true });',
  ].join("\n");
  const page = await share("ao3_story.html", "https://archiveofourown.org/works/99923456/chapters/998007890", undefined, script);
  assert.equal(page.item.t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");
  assert.equal(page.item.chn, 1);
});

test("gives back nothing on any other site", async () => {
  for (const url of [
    "https://example.com/works/99923456",
    "https://archiveofourown.org.evil.example/works/99923456",
    "https://evilarchiveofourown.org/works/99923456",
    "https://ao3.org/works/99923456",
    "http://archiveofourown.org/works/99923456",
    "https://archiveofourown.org:8443/works/99923456",
  ]) assert.deepEqual(await share("ao3_story.html", url), {}, url);
  for (const url of [
    "https://example.com/s/99779246/3/",
    "https://notfanfiction.net/s/99779246/3/",
    "https://m.fanfiction.net.evil.example/s/99779246/3/",
    "https://forums.fanfiction.net/s/99779246/3/",
    "https://fanfiction.net/s/99779246/3/",
    "http://m.fanfiction.net/s/99779246/3/",
    "https://m.fanfiction.net:8443/s/99779246/3/",
  ]) assert.deepEqual(await share("ffn_story_mobile.html", url), {}, url);
});

test("gives back nothing on password pages other than AO3 login", async () => {
  const url = "https://archiveofourown.org/works/99923456";
  const story = fs.readFileSync(path.join(FIXTURES, "ao3_story.html"), "utf8");
  assert.ok(story.includes("new_user_session_small"), "the saved page has AO3's header login form");
  assert.equal((await share("ao3_story.html", url)).item.t, "On the Improvement of Kitty Bennet, Who Was Not Consulted");
  const withPasswordBox = (html) => html.replace("</body>", '<form><input type="PASSWORD" name="p"></form></body>');
  assert.deepEqual(await share("ao3_story.html", url, withPasswordBox), {});
  assert.deepEqual(await share("ao3_story.html", "https://archiveofourown.org/users/login"), {});
});

test("matches collector.js reading functions", () => {
  const collector = fs.readFileSync(path.join(ROOT, "Shared (Extension)", "Resources", "collector.js"), "utf8");
  const reader = sharePageReader(collector);
  assert.ok(reader.includes("function collectAO3Work()"));
  assert.ok(reader.includes("function collectFFNStoryMobile()"));
  for (const later of ["handleCollectorMessage", "reuseOpenStoryTabForTraceLink", "function initQuickAdd"]) {
    assert.ok(!reader.includes(later), later);
  }
  assert.throws(() => sharePageReader("no markers here"), /missing the markers/);
  assert.throws(() => sharePageReader(collector.replace("\nfunction collectForSave(", "\nfunction collectForSaving(")),
    /no longer has collectForSave\(\)/);
});

test("build script writes the same file when run through a link", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "share-page-reader-"));
  try {
    const script = path.join(ROOT, "scripts", "build-share-page-reader.mjs");
    const link = path.join(directory, "linked");
    fs.symlinkSync(path.join(ROOT, "scripts"), link);
    for (const [run, name] of [[script, "direct.js"], [path.join(link, "build-share-page-reader.mjs"), "nested/linked.js"]]) {
      const output = path.join(directory, name);
      execFileSync(process.execPath, [run, output]);
      assert.equal(fs.readFileSync(output, "utf8"), sharePageReader(), name);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
