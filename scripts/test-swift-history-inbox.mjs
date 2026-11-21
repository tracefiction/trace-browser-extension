#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

if (process.platform !== "darwin") {
  console.log("Skipping Swift History inbox tests outside macOS");
  process.exit(0);
}

const output = path.join(os.tmpdir(), `trace-history-inbox-${process.pid}`);
const moduleCache = path.join(
  os.tmpdir(),
  `trace-history-inbox-module-cache-${process.pid}`,
);
let exitStatus = 1;
try {
  const compile = spawnSync(
    "xcrun",
    [
      "swiftc",
      "Shared (Extension)/TraceSafariProviderCodec.swift",
      "Shared (Extension)/TraceSafariImportInbox.swift",
      "Shared (Extension)/TraceSafariHistoryInbox.swift",
      "test/swift/TraceSafariHistoryInboxTests.swift",
      "-module-cache-path",
      moduleCache,
      "-o",
      output,
    ],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  if (compile.status !== 0) {
    process.stderr.write(compile.stderr || compile.stdout);
    exitStatus = compile.status ?? 1;
  } else {
    const run = spawnSync(output, [], { encoding: "utf8" });
    process.stdout.write(run.stdout);
    process.stderr.write(run.stderr);
    exitStatus = run.status ?? 1;
  }
} finally {
  rmSync(output, { force: true });
  rmSync(moduleCache, { force: true, recursive: true });
}
process.exit(exitStatus);
