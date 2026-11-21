#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildFor } from "./build-keep-a-copy.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const run = (command, args, cwd = ROOT) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

const clean = spawnSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
if (clean.status !== 0 || clean.stdout.trim() !== "") {
  console.error("Packages come from a committed checkout: commit first. (A Trace build or npm test leaves the Safari resources changed: npm run build:safari puts them back.)");
  process.exit(1);
}

for (const browser of ["chrome", "firefox"]) {
  const dir = await buildFor(browser);
  const zip = path.join(DIST, `keep-a-copy-${browser}.zip`);
  fs.rmSync(zip, { force: true });
  run("zip", ["-q", "-r", "-X", zip, ".", "-x", "*.DS_Store", "-x", "*__MACOSX*", "-x", "*/._*", "-x", "._*"], dir);
  console.log(`Wrote ${path.relative(ROOT, zip)}`);
}

const source = path.join(DIST, "keep-a-copy-amo-source.zip");
fs.rmSync(source, { force: true });
run("git", ["archive", "--format=zip", "-o", source, "HEAD"]);
console.log(`Wrote ${path.relative(ROOT, source)}`);
