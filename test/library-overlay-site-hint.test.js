const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const FIXTURES = path.join(__dirname, "fixtures");

function ao3PublishedChaptersNearAnchor(anchor) {
  const row = anchor.closest(
    'li.work.blurb, li.work[id^="work_"], .work.blurb',
  );
  if (!row) return null;
  const stats =
    row.querySelector("dd.stats dl.stats") || row.querySelector("dl.stats");
  const dd = stats && stats.querySelector("dd.chapters");
  if (!dd) return null;
  const raw = (dd.textContent || "").replace(/\s+/g, " ").trim();
  const m = raw.match(/(\d+)\s*\/\s*(\d+|\?)/);
  if (m) {
    const pub = parseInt(m[1], 10);
    return Number.isFinite(pub) ? pub : null;
  }
  const lone = raw.match(/^(\d+)/);
  if (lone) {
    const n = parseInt(lone[1], 10);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function siteChaptersAheadDelta(platform, anchor, entry) {
  if (!entry || !entry.chapters) return null;
  const pub =
    platform === "ao3" ? ao3PublishedChaptersNearAnchor(anchor) : null;
  if (pub == null) return null;
  const cur = entry.chapters.current;
  const tot = entry.chapters.total;
  const cap = Math.max(
    typeof cur === "number" && Number.isFinite(cur) ? cur : 0,
    typeof tot === "number" && Number.isFinite(tot) ? tot : 0,
  );
  if (!(pub > cap)) return null;
  return pub - cap;
}

test("an AO3 14/40 row reads as 14 chapters published", () => {
  const html = fs.readFileSync(
    path.join(FIXTURES, "ao3_listing.html"),
    "utf8",
  );
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/tags/Hurt*s*Comfort/works",
    contentType: "text/html",
  });
  const a = dom.window.document.querySelector(
    'a[href="https://archiveofourown.org/works/99100016"]',
  );
  assert.ok(a);
  assert.equal(ao3PublishedChaptersNearAnchor(a), 14);
});

test("no badge when Trace has as many chapters as the site", () => {
  const html = fs.readFileSync(
    path.join(FIXTURES, "ao3_listing.html"),
    "utf8",
  );
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/tags/Hurt*s*Comfort/works",
    contentType: "text/html",
  });
  const a = dom.window.document.querySelector(
    'a[href="https://archiveofourown.org/works/99100013"]',
  );
  assert.ok(a);
  assert.equal(ao3PublishedChaptersNearAnchor(a), 41);
  const delta = siteChaptersAheadDelta("ao3", a, {
    status: "READING",
    chapters: { current: 41, total: 90 },
  });
  assert.equal(delta, null);
});

test("shows +1 when the site has one more chapter than Trace", () => {
  const html = fs.readFileSync(
    path.join(FIXTURES, "ao3_listing.html"),
    "utf8",
  );
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/tags/Hurt*s*Comfort/works",
    contentType: "text/html",
  });
  const a = dom.window.document.querySelector(
    'a[href="https://archiveofourown.org/works/99100013"]',
  );
  assert.ok(a);
  const delta = siteChaptersAheadDelta("ao3", a, {
    status: "READING",
    chapters: { current: 40, total: 40 },
  });
  assert.equal(delta, 1);
});

test("a finished 40/40 story shows no Updated badge at 14/40", () => {
  const html = fs.readFileSync(
    path.join(FIXTURES, "ao3_listing.html"),
    "utf8",
  );
  const dom = new JSDOM(html, {
    url: "https://archiveofourown.org/tags/Hurt*s*Comfort/works",
    contentType: "text/html",
  });
  const a = dom.window.document.querySelector(
    'a[href="https://archiveofourown.org/works/99100016"]',
  );
  assert.ok(a);
  const delta = siteChaptersAheadDelta("ao3", a, {
    status: "COMPLETED",
    chapters: { current: 40, total: 40 },
  });
  assert.equal(delta, null);
});
