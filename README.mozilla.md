# Trace: Mozilla add-on review, reproducible build

This file is in the source code zip submitted to addons.mozilla.org (AMO). It gives the step-by-step build instructions AMO asks for.

## What you are reviewing

The Trace browser extension (Manifest V3). Most shipped files under `Shared (Extension)/Resources/` are hand-written JavaScript, HTML and CSS, committed as they are and copied into the package unchanged.

The build generates these shipped files:

| Shipped file | How it is produced |
|--------------|--------------------|
| `background.js` | Bundled. `scripts/build.mjs` uses esbuild to bundle the TypeScript sources in `src/extension-runtime/` and `src/extension-core/` (entry: `src/extension-runtime/index.mts`) into one IIFE, minified by esbuild (no source map). It also prepends readable lines recording the configured Trace origins and build flags, and the list of source files bundled. There is no obfuscation or remote code. |
| `*.min.js` (`collector.min.js`, `library-overlay.min.js`, `library-overlay-keys.min.js`, `trace-finish-qualify.min.js`, `trace-reading.min.js`, `ao3-saved-filters.min.js`, `sync.min.js`, `trace-open-veil.min.js`) | `scripts/build.mjs` minifies the hand-written page script of the same name in `Shared (Extension)/Resources/` with esbuild's `transform` (`minify: true`). The manifest loads these copies; the readable files ship too. |
| `manifest.json` | `scripts/build.mjs` sets `version` from `package.json`, and the permissions, optional permissions (`downloads`, asked for only when you turn on Keep a Copy), host permissions and content scripts for the release origins. The Firefox package adds `browser_specific_settings`. |
| `popup-config.js`, `content-config.js` | Small generated configuration files holding the Trace origins and build flags. |

`npm run build:core` first type-checks and compiles the same TypeScript with `tsc` (`tsconfig.extension-core.json`) into `.trace-build/`, which is not shipped.

## Environment

| Requirement | Version and notes |
|-------------|-------------------|
| OS | macOS, Linux, or Windows with a POSIX shell (`bash`) for the optional packaging script. Any OS works if you run the `npm` commands yourself. The store zip step uses the `zip` command. |
| Node.js | 22 or 24 (see `engines` in `package.json`). |
| npm | Comes with Node. npm 9 or later is recommended. |

## Steps to reproduce the Firefox store package

Run these commands from the root of this archive.

### 1. Install dependencies

```bash
npm ci
```

If `npm ci` fails because the archive has no lockfile, run:

```bash
npm install
```

### 2. Set the production addresses

Copy the example env file:

```bash
cp .env.example .env
```

Edit `.env` and set the HTTPS production origins, with no trailing slashes. They must match the submitted XPI, which has the same values in its `background.js` and in the `host_permissions` of `dist/firefox/manifest.json`:

```bash
TRACE_API_BASE=https://api.tracefiction.com
TRACE_WEB_ORIGIN=https://www.tracefiction.com
```

`build:release` accepts exactly these two values. It rejects any other origin, including `https://tracefiction.com` without `www`, non-HTTPS values and localhost. Instead of creating `.env`, you can pass the two variables on the command line:

```bash
TRACE_API_BASE=https://api.tracefiction.com TRACE_WEB_ORIGIN=https://www.tracefiction.com npm run build:release
```

### 3. Run the release build

The build entry point is:

```bash
npm run build:release
```

This runs `npm run build:core` (the `tsc` compile described above), then `TRACE_BUILD_MODE=release TRACE_AO3_HISTORY_IMPORT=${TRACE_AO3_HISTORY_IMPORT:-1} node scripts/build.mjs`. That step:

1. Bundles `src/extension-runtime/index.mts` with esbuild into `Shared (Extension)/Resources/background.js`, minified, and writes a minified `name.min.js` next to each hand-written page script.
2. Writes `Shared (Extension)/Resources/manifest.json`, `popup-config.js` and `content-config.js`. The version comes from `package.json`, and the origins come from the environment.
3. Writes `dist/chrome` and `dist/firefox`. The Firefox manifest includes `browser_specific_settings` for AMO.

### 4. Make the store zip and compare

```bash
npm run zip:firefox
```

This writes `dist/trace-firefox-store.zip`, in the same layout as the store upload. `manifest.json` is at the root of the zip, not inside a folder, and macOS Finder files are left out.

The result should match the submitted package file for file. To check:

```bash
mkdir -p /tmp/trace-rebuilt && unzip -o -q dist/trace-firefox-store.zip -d /tmp/trace-rebuilt
diff -r /tmp/trace-rebuilt <unzipped submitted package>
```

## Scripts in `package.json`

| Script | What it does |
|--------|--------------|
| `npm run build` | Development build. Its origins default to localhost, and it allows localhost in the manifest. |
| `npm run build:core` | Type-checks and compiles the TypeScript sources with `tsc` into `.trace-build/` (not shipped). |
| `npm run build:release` | The store and AMO build: `build:core`, then the esbuild bundle and the manifests. It accepts only the production Trace origins. |
| `npm run zip:firefox` | Zips the contents of `dist/firefox` for AMO, leaving out macOS Finder files. |
| `npm run zip:chrome` | Zips `dist/chrome` for the Chrome Web Store. |

## Making the source zip (for maintainers)

From a committed git checkout:

```bash
npm run package:amo-source
```

This writes `dist/trace-browser-extension-amo-source.zip` with tracked files only (via `git archive`), so secrets, `node_modules/` and `dist/` are not included. It stops if the working tree has uncommitted changes.

For an overview of the project, see `README.md`.
