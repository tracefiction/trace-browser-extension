# Keep a Copy (standalone): Mozilla add-on review, reproducible build

This file is in the source archive submitted to addons.mozilla.org (AMO) with the standalone Keep a Copy extension (`keep-a-copy@tracefiction.com`). It gives the step-by-step build instructions AMO asks for.

The archive is the whole `trace-browser-extension` repository, because this extension shares its AO3 code with the Trace extension. Only the files listed below go into it. `README.mozilla.md` describes the separate Trace extension and doesn't apply here.

## What you are reviewing

The extension copies AO3's own download of a story (EPUB by default) when the reader bookmarks it, marks it for later, subscribes to it or leaves kudos on archiveofourown.org. Files go to the browser's Downloads folder, under `Keep a Copy/`. It has no account, makes requests to archiveofourown.org only, and sends no data anywhere else. [`docs/keep-a-copy.md`](docs/keep-a-copy.md) describes what it does in full.

| Shipped file | How it is produced |
|--------------|--------------------|
| `background.js` | Bundled by `scripts/build-keep-a-copy.mjs` with esbuild from `src/extension-runtime/keep-a-copy-standalone.mts` and the modules it imports in `src/extension-runtime/`. It's an unminified IIFE with no remote code. |
| `page.js` | Bundled the same way from `src/extension-runtime/keep-a-copy-page.mts` (the AO3 content script). |
| `popup.js` | Bundled the same way from `src/extension-runtime/keep-a-copy-popup.mts`. |
| `popup.html` | Copied from `src/keep-a-copy/popup.html`. |
| `icon-16.png` … `icon-128.png` | Drawn from `src/keep-a-copy/icon-small.svg` (16, 32) and `icon-large.svg` (48, 128) with `sharp`. |
| `manifest.json` | Written by `keepACopyManifest("firefox")` in `scripts/build-keep-a-copy.mjs`. The name, version and add-on id are constants in that file. |
| `LICENSE` | Copied from the repository root. |

## Environment

- Node.js 22 or 24, with npm 9 or later.
- macOS, Linux or Windows. Packaging the zip uses the `zip` command.

## Steps

From the root of this archive:

```bash
npm ci
npm run build:keep-a-copy
```

This writes `dist/keep-a-copy-firefox/`, and `dist/keep-a-copy-chrome/` too. The Firefox folder should match the submitted package file for file:

```bash
mkdir -p /tmp/keep-a-copy-submitted && unzip -o -q <submitted package>.zip -d /tmp/keep-a-copy-submitted
diff -r dist/keep-a-copy-firefox /tmp/keep-a-copy-submitted
```

## For maintainers

From a committed checkout, `npm run package:keep-a-copy` builds both browsers again and writes `dist/keep-a-copy-chrome.zip`, `dist/keep-a-copy-firefox.zip` and `dist/keep-a-copy-amo-source.zip` (tracked files only, via `git archive`).
