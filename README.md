# Trace browser extension

This is the source code for the Trace extension on Chrome, Edge, Firefox and Safari. I make Trace, and I've made this public so you can check for yourself what it does on AO3 and FanFiction.net.

It reads the details of the stories you open (title, author, tags, chapters, word count) and where you are in them, and sends those to your Trace library. It never asks for your AO3 or FanFiction.net password. It doesn't ask for permission to read your cookies, and it doesn't send story text or whole pages to Trace. If anything claiming to be Trace ever asks for your AO3 or FanFiction.net password, it isn't me.

This repo also builds a second, smaller extension: a free one with no account that saves AO3's own download file of the stories you bookmark. It's described in [docs/keep-a-copy.md](docs/keep-a-copy.md), and nothing below is about it.

The Safari extension ships inside the Trace iPhone app. The app lives in a separate private repo, but it builds the extension from a pinned commit of this one. What runs in Safari is this repo at whatever commit the app has pinned.

## What it reads

On AO3 and FanFiction.net story and listing pages, the extension reads what's already shown on the page:

- the story's address, title and author
- fandoms, tags, warnings, rating, characters and relationships, where the site lists them
- chapter and word counts
- which chapter you're on

On your own AO3 History page, and only when you import it, it reads what each row of the listing shows:

- the story's address, title, author, fandoms, summary, language, word and chapter counts, kudos and hits
- its tags, and which kind each one is: Archive Warning, relationship, character or additional tag
- its rating and categories, and whether AO3 marks it complete or in progress
- the date it was last updated
- your "Last visited" date and visit count, and AO3's note beside them: latest version, minor edits since, or update available
- whether you marked it for later (for those, the date isn't kept)
- how many rows are stories since deleted from AO3, and how many rows Trace couldn't read. A deleted story has no title or address, so it's only counted
- the oldest "Last visited" date on any row so far, including rows marked for later and deleted stories. That's how Trace knows how far back it has read

That's how Trace saves a story, keeps your place, and shows on AO3 whether a story's already in your library. When you reach the end of the last posted chapter, it notices from the page layout and how you've scrolled, and marks the story finished or caught up, with Undo. If the site doesn't say whether the story is complete, it asks you instead. It doesn't read the story text to do this.

While you read a story, it notes where you are: the chapter, which paragraph and how far into it, and when. That's kept in the extension on your device, for your last 300 stories, and isn't sent anywhere. It doesn't keep any of the text.

It counts the words in each chapter you read, and times how long you spend reading it with the page in front and moving (not idle), to learn your reading pace. Only the counts and times are kept, on your device, and nothing is sent.

If you turn on **Hide stories I've read**, it hides the stories you've finished or dropped on AO3 and FanFiction.net lists. That happens in your browser, on the page you're looking at. Nothing is sent, and AO3 and FanFiction.net aren't asked for anything extra.

If you turn on **Hide stories by tag**, it hides stories on AO3's lists that have a tag you've chosen. It reads the tags already on the page you're looking at. Your list of tags is kept in this browser, with or without a Trace account, and isn't sent to Trace or anyone else.

When you save a story, Trace may tell the extension to ask when you read it. The extension keeps a note of that on your device: which story, which account and when to stop asking, a day later. It keeps no more than 50 of these. Changing the story's status, finishing it or signing out deletes the note, and one that's run out is deleted the next time the extension looks.

If you save an AO3 search filter, the filter is kept in the extension so you can use it again. When you're signed in, it's also synced to your account so it shows up on your other devices.

The Trace iPhone app's share sheet uses the same reading code. When you share an AO3 or FanFiction.net story page from Safari to Trace, Safari runs it once on that page and gives the story's details to the app, which saves them to your library. On any other page, or a page with a password box (apart from AO3's usual header login form), it gives the app nothing. It doesn't fetch anything or change the page.

## The pages it fetches, and why

Most of the time the extension only looks at the page you have open. In four cases it fetches another page itself, always from your own AO3 or FanFiction.net tab, as if you'd opened the page. You can turn off the two summary lookups with **Improve story details** in the popup. The other two only happen when you press something. Keep a Copy, below, also fetches from AO3, but only while you have it turned on.

### FanFiction.net summaries

FanFiction.net's phone pages don't show a story's summary, but the author's page does. So when you save a story from a phone page, Trace fetches that author's story list (`/u/<author>/?a=s`) from your tab, finds the story and keeps only its summary. It does the same, slowly, for other saved FanFiction.net stories that are missing one (sometimes reading the story's own page first to find the author). It only does this while you have FanFiction.net open: one request at a time, at least 30 seconds apart and usually minutes, and only a few per visit. It never opens a new tab. If FanFiction.net shows a check page or an error, it stops for about an hour.

### AO3 summaries

AO3 only shows a story's summary on chapter 1. If you start reading at chapter 2 or later, Trace looks the story up in AO3's search, at most once a day per story, and keeps the summary from the search result. It doesn't open the story, so nothing gets added to your AO3 History.

### Bare links on AO3

Some AO3 pages, like Subscriptions, list a story as just a link. When you press **+ Add to Trace** beside one, Trace searches AO3 for that story and saves the details from the search result. Again, it doesn't open the story itself.

### Your AO3 History

When you import your AO3 History, Trace reads each page of it from your AO3 tab. It reads one page at a time, about 7 pages a minute, and only while that tab is in front. It reads the listing and nothing else, and it never opens a story. What it reads is kept in your browser. On a computer, **Continue in Trace** hands what Trace has read to Trace's import page in the same browser, where you add the stories to your Library. That's the whole History once the read finishes; if it pauses partway, **Add what Trace has found so far** hands over the stories read until then. The import page may keep its copy for up to 7 days, or until you add it. On iPhone, **Review in Trace** hands it to the Trace app, where you choose what to add. Nothing is saved before that. The app is also told when the read began and whether that's the whole History. Trace's page is also told whether it has the whole History, when the read began, how far back it got, and how many rows were deleted stories or couldn't be read.

If your History is turned off, AO3 sends you to your Preferences instead of the listing. Trace then tells you it's off, and reads nothing.

### Keep a Copy

Keep a Copy saves AO3's own EPUB of each AO3 story in your Library to Downloads › Trace on your computer, and saves it again when the story updates. Stories you've marked Dropped aren't copied. If you choose which stories to copy in Trace, it copies the ones your Keep a Copy filter picks instead: it asks Trace for that list of AO3 work numbers when it checks your Library, and keeps the last one in your browser for when Trace can't be reached. A story it stops copying keeps its file, which isn't updated any more. It's off until you turn it on in the popup.

On Chrome, Edge and Firefox, turning it on asks your browser for permission to save downloads (Chrome and Edge call it "Manage your downloads"). Trace doesn't have that permission until you say yes, and gives it back when you turn Keep a Copy off. On Chrome and Edge the same question covers hiding the download bubble while a file saves, and a hidden page that lets the background script hand the file to the browser. It isn't offered on Firefox for Android yet. In Safari it works through the Trace app instead, as described in [keep-a-copy-native-protocol.md](docs/keep-a-copy-native-protocol.md).

It fetches from the background script rather than your tab: the story's page and AO3's file signed out, one request at a time, at about the pace of the History import. A story AO3 only shows to signed-in readers is read from its Chapter Index with your AO3 sign-in. Before you turn it on, the popup says how many stories it will copy and roughly how long the first copy takes, and while that runs you can pause it.

It takes turns with the History import, so the two never ask AO3 at the same time. When AO3 asks one of them to wait, the other waits too.

If you turn on **Also copy stories I subscribe to on AO3** under **Which stories** in Trace's Keep a Copy and save, Keep a Copy also reads the works on your AO3 Subscriptions page (`/users/<you>/subscriptions?type=works`), every page, with your AO3 sign-in, at the same pace, about once a day. It sends Trace the AO3 work numbers on it and the time it began reading, and nothing else from the page: no titles, no series or author subscriptions, and not your AO3 username. It only sends a read that got through every page. A read cut short, because AO3 was busy or you were signed out, isn't sent. When you turn that off and save, it stops reading and forgets what it read, and Trace deletes the list it holds. Deleting your Trace account deletes the list too. Turning Keep a Copy off on one device only stops that device reading it.

Apart from that list, nothing Keep a Copy reads or saves is sent to Trace. Trace's server has a switch that can stop it for everyone, in case AO3 ever needs me to. Your files stay where they are.

There's more on the limits and timings in [docs/technical-notes.md](docs/technical-notes.md).

## What it sends to Trace

When you save a story, read one, or change something with Trace's buttons on AO3 and FanFiction.net, the extension sends:

- the story details listed above
- your reading progress
- the status you pick: Saved, Reading, Caught up, Paused, Finished or Dropped
- what you tell it at the end of a story, including whether the story is complete, ongoing, on hiatus or abandoned
- that you reached the end of the last posted chapter, for stories already in your library
- stories you've chosen to hide from Trace's lists (this only hides them in Trace, not on AO3 or FanFiction.net)
- AO3 filters you've saved
- if you turn on **Also copy stories I subscribe to on AO3** under **Which stories** in Trace's Keep a Copy and save: the AO3 work numbers on your AO3 Subscriptions page, and when they were read (see [Keep a Copy](#keep-a-copy))
- from an AO3 History import, for the stories you choose to add: the story details read from your History, as listed above, each story's last-visited date, which Trace uses as the last-read date, and how many visits AO3 has counted
- a key from your Trace sign-in, so the server knows it's you. It only works for the extension's own requests
- on Chrome, Edge and Safari, the extension's version and roughly what browser you're on (phone or computer), so I can see when a release breaks something. Firefox sends none of this

On iPhone and iPad the Trace app hands the extension that key, so the extension never sees your Trace sign-in itself.

## What it never sends

- your AO3 or FanFiction.net password
- browser cookies
- private messages, drafts, comments or account settings
- the story text or the full page
- anything about sites other than AO3, FanFiction.net and Trace

## Where to look in the code

- `Shared (Extension)/Resources/manifest.json`: which sites the extension can run on and which permissions it asks for. `scripts/build.mjs` generates the Chrome and Firefox manifests, and it's also where AO3 and FanFiction.net login and sign-up pages are excluded (`SITE_AUTH_EXCLUDE_MATCHES`). The page scripts also switch themselves off on any page with a password box (apart from AO3's usual header login form).
- `Shared (Extension)/Resources/collector.js`: what it reads from AO3 and FanFiction.net pages.
- `scripts/build-share-page-reader.mjs`: builds the file the iPhone app's share sheet gives Safari. It's `collector.js` up to the end of its reading functions, plus a few lines that call them. `test/share-page-reader.test.mjs` checks what it hands back and that it does nothing else.
- `Shared (Extension)/Resources/library-overlay.js`: the Trace buttons and story sheet you see on those pages.
- `Shared (Extension)/Resources/sync.js`: how it picks up your sign-in from the Trace website.
- `src/extension-runtime/` and `src/extension-core/`: everything that talks to Trace's servers. Only the background script does that. The page scripts ask it for what they need.
- `Shared (Extension)/Resources/trace-reading.js`: the reading extras that stay on your device: your place in a chapter, your reading pace, **Hide stories I've read** and **Hide stories by tag** on lists, and the rating card at the end of a story.
- `Shared (Extension)/Resources/trace-open-veil.js`: when a link from Trace opens a story in a new tab, this hides that page for up to 1.2 seconds while the extension checks whether the story is already open in another tab. If it is, Trace switches to that tab and closes the new one, so you don't see a page flash up and disappear.

`Shared (Extension)/Resources/background.js`, `popup-config.js` and `content-config.js` are generated, but committed because Safari uses them as they are. Don't edit them by hand. Run `npm run build:safari` and commit what it writes. `npm test` fails if they're out of date.

## Building it

You'll need Node 22 or 24.

```bash
npm install
npm test
```

For a local build pointed at a local Trace server, copy `.env.example` to `.env`, set

```bash
TRACE_API_BASE=http://localhost:3001
TRACE_WEB_ORIGIN=http://localhost:5173
```

and run `npm run build`.

A release build only accepts the real Trace addresses:

```bash
TRACE_API_BASE=https://api.tracefiction.com TRACE_WEB_ORIGIN=https://www.tracefiction.com npm run build:release
```

`npm run check:release` runs every test and then the release build, the same as CI. It needs the same two addresses. Without them the build stops at the localhost default. That's on purpose.

The screenshot tests use Playwright's Chromium. After a fresh install, run `npm run visual:install-browsers` once, then `npm run visual:screenshots`.

## Trying it in your browser

**Chrome or Edge:** go to `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick `dist/chrome`.

**Firefox:** go to `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and pick `dist/firefox/manifest.json`.

**Safari:** Apple only allows Safari extensions inside an app, and the Trace app's Xcode project isn't public. The app builds from the files under `Shared (Extension)/`, `iOS (Extension)/` and `macOS (Extension)/`.

If Chrome, Edge or Firefox loses access to AO3 or FanFiction.net, the Trace icon shows a **!**. Click it, then **Allow Trace on AO3 and FanFiction.net**.

## What's where

- `Shared (Extension)/Resources/`: the extension itself, used by Safari as it is and copied into the Chrome and Firefox builds in `dist/`
- `Shared (Extension)/*.swift`: the Safari side of talking to the Trace app
- `iOS (Extension)/` and `macOS (Extension)/`: Safari extension settings used by the app
- `src/`: the background script source
- `scripts/`: build and packaging
- `test/`: tests
- `README.mozilla.md`: build notes for Firefox's source review
- `README.keep-a-copy.mozilla.md`: the same for the standalone Keep a Copy extension

And in `docs/`:

- [technical-notes.md](docs/technical-notes.md): how the extension works in detail. Start here
- [keep-a-copy.md](docs/keep-a-copy.md): the standalone Keep a Copy extension, and its privacy policy
- [keep-a-copy-native-protocol.md](docs/keep-a-copy-native-protocol.md): how Keep a Copy in Safari hands off to the Trace app
- [native-import-handoff.md](docs/native-import-handoff.md): handing a Library import to the Trace app
- [native-history-handoff.md](docs/native-history-handoff.md): handing an AO3 History import to the Trace app
- [safari-readiness-report.md](docs/safari-readiness-report.md): what the Safari extension tells the Trace app about whether it's ready to save
- [safari-website-access.md](docs/safari-website-access.md): how the extension asks for website access on iPhone and iPad

## Reporting problems

If AO3 or FanFiction.net changed something and Trace stopped working on a page, or you've found a bug, please open an [issue](https://github.com/tracefiction/trace-browser-extension/issues). There's a template for each. For anything about security or privacy, email me instead, as described in [SECURITY.md](SECURITY.md).

I'm not taking feature pull requests, mostly because of the licence. If you've got a small bug fix, open an issue first and we can talk about it.

## Licence

The code is source-available under the PolyForm Noncommercial License 1.0.0. You're welcome to read it, check it and run it for yourself, but not to use it commercially.
