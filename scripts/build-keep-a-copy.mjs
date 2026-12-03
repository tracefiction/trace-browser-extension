#!/usr/bin/env node

import { build as esbuild } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = path.join(ROOT, "src", "extension-runtime");
export const NAME = "Keep a Copy";
export const STORE_NAME = "Keep a Copy for AO3 (unofficial)";
export const VERSION = "1.0.0";
export const DESCRIPTION = "Unofficial. Downloads a copy of a story from AO3 when you bookmark it, mark it for later, subscribe or leave kudos.";
export const FIREFOX_ID = "keep-a-copy@tracefiction.com";
export const HOMEPAGE_URL = "https://github.com/tracefiction/trace-browser-extension/blob/main/docs/keep-a-copy.md";
export const ICON_SIZES = [16, 32, 48, 128];
const iconFile = (size) => `icon-${size}.png`;
const iconSource = (size) => path.join(ROOT, "src", "keep-a-copy", size <= 32 ? "icon-small.svg" : "icon-large.svg");
const AO3_HOSTS = ["https://archiveofourown.org/*", "https://*.archiveofourown.org/*"];
const AO3_AUTH_PAGES = [
  ...["users/login", "users/logout", "users/sign_up", "users/password", "signup"]
    .flatMap((page) => ["", "?*", "/*"].map((rest) => `https://archiveofourown.org/${page}${rest}`)),
  "https://archiveofourown.org/users", "https://archiveofourown.org/users?*",
  ...["change_password", "changed_password", "change_email", "changed_email", "confirm_change_email", "change_username", "changed_username"]
    .flatMap((page) => ["", "?*"].map((rest) => `https://archiveofourown.org/users/*/${page}${rest}`)),
];

const icons = (sizes) => Object.fromEntries(sizes.map((size) => [String(size), iconFile(size)]));

export function keepACopyManifest(browser) {
  const manifest = {
    manifest_version: 3,
    name: STORE_NAME,
    version: VERSION,
    description: DESCRIPTION,
    homepage_url: HOMEPAGE_URL,
    permissions: ["downloads", "storage", "alarms", ...(browser === "chrome" ? ["downloads.ui", "offscreen"] : [])],
    host_permissions: AO3_HOSTS,
    background: browser === "chrome" ? { service_worker: "background.js" } : { scripts: ["background.js"] },
    icons: icons(ICON_SIZES),
    action: { default_title: NAME, default_popup: "popup.html", default_icon: icons([16, 32]) },
    content_scripts: [{ matches: ["https://archiveofourown.org/*"], exclude_matches: AO3_AUTH_PAGES, js: ["page.js"], run_at: "document_idle" }],
  };
  if (browser === "firefox") {
    manifest.browser_specific_settings = {
      gecko: { id: FIREFOX_ID, strict_min_version: "140.0", data_collection_permissions: { required: ["none"] } },
    };
  }
  return manifest;
}

export async function writeIcons(out) {
  for (const size of ICON_SIZES) {
    await sharp(iconSource(size), { density: 72 * Math.ceil(size / 16) }).resize(size, size).png().toFile(path.join(out, iconFile(size)));
  }
}

export async function buildFor(browser) {
  const out = path.join(ROOT, "dist", `keep-a-copy-${browser}`);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  await esbuild({
    entryPoints: {
      background: path.join(RUNTIME, "keep-a-copy-standalone.mts"),
      page: path.join(RUNTIME, "keep-a-copy-page.mts"),
      popup: path.join(RUNTIME, "keep-a-copy-popup.mts"),
      ...(browser === "chrome" ? { offscreen: path.join(RUNTIME, "keep-a-copy-offscreen.mts") } : {}),
    },
    outdir: out,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2022"],
    logLevel: "silent",
    define: { __KEEP_A_COPY_FOLDER__: JSON.stringify(NAME) },
  });
  await writeIcons(out);
  fs.copyFileSync(path.join(ROOT, "src", "keep-a-copy", "popup.html"), path.join(out, "popup.html"));
  if (browser === "chrome") fs.writeFileSync(path.join(out, "offscreen.html"), '<!doctype html>\n<meta charset="utf-8">\n<script src="offscreen.js"></script>\n');
  fs.copyFileSync(path.join(ROOT, "LICENSE"), path.join(out, "LICENSE"));
  fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(keepACopyManifest(browser), null, 2)}\n`);
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const browser of ["chrome", "firefox"]) console.log(`Built ${path.relative(ROOT, await buildFor(browser))}`);
}
