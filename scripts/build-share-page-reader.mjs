#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COLLECTOR_PATH = path.join(ROOT, "Shared (Extension)", "Resources", "collector.js");
const CORE_START = "// COLLECTOR_CORE_START";
const READ_END = "\n// COLLECTOR_READ_END";
const READS_WITH = [
  "collectForSave", "hasStableAo3ChapterSignal", "shouldDisableTraceContentScript", "one",
];

const HEAD = `var ExtensionPreprocessingJS = (function () {
var globalThis = { __proto__: null, chrome: { __proto__: null, runtime: { __proto__: null, lastError: null, sendMessage: function () {} } } };
`;

const TAIL = `
function sharedStorySite() {
  if (location.protocol !== "https:" || location.port) return null;
  var host = String(location.hostname).toLowerCase();
  var path = String(location.pathname || "");
  if (
    host === "archiveofourown.org" || host.endsWith(".archiveofourown.org") ||
    host === "archiveofourown.gay" || host.endsWith(".archiveofourown.gay") ||
    host === "archive.transformativeworks.org"
  ) {
    return /^\\/(?:collections\\/[A-Za-z0-9_]{1,255}\\/)?works\\/\\d+(?:\\/chapters\\/\\d+)?\\/?$/.test(path) ? "ao3" : null;
  }
  if (host === "www.fanfiction.net" || host === "m.fanfiction.net") {
    return /^\\/s\\/\\d+(?:\\/|$)/.test(path) ? "ffn" : null;
  }
  return null;
}

function readSharedStoryPage() {
  try {
    var site = sharedStorySite();
    if (!site || shouldDisableTraceContentScript()) return {};
    if (site === "ao3" && !hasStableAo3ChapterSignal()) return {};
    if (site === "ffn" && !one(document, "#storytext, #storytextp, #storycontent")) return {};
    var collected = collectForSave();
    var item = collected.items.length === 1 ? collected.items[0] : null;
    if (collected.source !== site || !item || item.ctx !== "story" || !item.t) return {};
    return { url: location.origin + location.pathname, source: site, item: item };
  } catch (_) {
    return {};
  }
}
return {
  run: function (request) {
    request.completionFunction({ tracePage: JSON.stringify(readSharedStoryPage()) });
  },
};
})();
`;

export function sharePageReader(collector = fs.readFileSync(COLLECTOR_PATH, "utf8")) {
  const start = collector.indexOf(CORE_START);
  const end = collector.indexOf(READ_END);
  if (start < 0 || end < start) {
    throw new Error("collector.js is missing the markers the share page reader is cut by");
  }
  const reading = collector.slice(start + CORE_START.length, end);
  for (const name of READS_WITH) {
    if (!reading.includes(`\nfunction ${name}(`)) {
      throw new Error(`collector.js no longer has ${name}() among its reading functions`);
    }
  }
  return HEAD + reading + TAIL;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = process.argv[2];
  if (!output) {
    console.error("usage: node scripts/build-share-page-reader.mjs <output.js>");
    process.exit(2);
  }
  fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
  fs.writeFileSync(output, sharePageReader());
}
