# Keep a Copy, the standalone extension

This is a small free extension for Chrome, Edge and Firefox. When you bookmark a story on AO3, mark it for later, subscribe to it or leave kudos, it copies AO3's own download of that story to your computer. It needs no account, and it talks to no site but AO3.

It is unofficial. It isn't made by, affiliated with or endorsed by AO3 or the Organization for Transformative Works. The copies are for your own reading. It doesn't share them or put them anywhere but your own Downloads folder.

I make Trace, a reading tracker, and this shares its AO3 code with the Trace extension, which is why it lives in this repo. It doesn't need Trace and doesn't contact it.

This page is also its privacy policy. What it stores, and where it sends anything, is below.

## What starts a copy

- Bookmarking a story, marking it for later, subscribing to it or leaving kudos. Each one can be turned off in the popup. The extension notices the button you press on AO3's page.
- Opening a story, if you turn on "Every story I open". It's off to begin with.
- Pressing "Back up my lists". It reads your own Bookmarks, Marked for Later and work Subscriptions lists with your AO3 sign-in, a page at a time, and copies every story on them.

Stories their authors have limited to signed-in AO3 users (locked on AO3) are left alone unless you tick "Copy locked stories" in the popup. It's off to begin with. While it's off, such a story is listed as skipped and nothing more is asked for it. Ticking the box copies the ones listed so far.

Once a story is copied, opening it again later checks whether AO3's Download link has changed, even if you've since turned off what first copied it (a locked story only while its box is ticked). If the story has been updated, the file is fetched again and replaces the old one. Nothing is checked in the background on a timer: a copied story is only looked at again when you open it, when you run "Back up my lists" again, or when an HTML copy is swapped for your format (below).

On every other AO3 page it reads who is signed in from the page header and watches for those four buttons, and nothing else. It doesn't request tag, search or author pages, or follow links to find more stories.

## The file

The file is the one AO3 makes when you press Download on a story: EPUB unless you choose AZW3, MOBI, PDF or HTML in the popup. The extension doesn't build a file from the story's pages and doesn't read the story's text from the page.

For a story anyone can read, the address comes from the Download menu on the story's page. If you have the page open, that's the page it uses, unless the file's turn in the queue comes more than five minutes later, when the page is requested again first. If you don't (a backup, or a bookmark made from a listing), the extension requests the story's page signed out, reads the Download menu and requests the file, also signed out. That page request carries AO3's own `view_adult=true`, so the adult-content notice doesn't stand in for the page.

A locked story, if you've ticked the box for those, is different, because its page can't be read signed out and the extension doesn't request story pages with your sign-in. For these it requests the story's Chapter Index (`/works/<id>/navigate`) with your AO3 sign-in. The Download menu isn't read for these, so the extension puts the file's address together itself from the story's id and title, and requests the file signed out, as for any other story: once AO3 has made a story's file, it gives it to anyone who asks. If AO3 sends that request to its sign-in page instead, as it does when it hasn't made the file yet, the story is listed as skipped for now. It's tried again when you open the story, or the next time you run "Back up my lists". If you're signed out, these stories wait. They're copied when the extension next sees you sign in, or when you open the story yourself. Until a story is known to be locked it costs one more request, because its page is tried signed out first. With the box off, that one request is all it costs.

If AO3's Download menu doesn't have the format you chose but does have HTML, the extension copies AO3's HTML download instead. AO3 makes that file itself and converts the other formats from it, so it's the least work for AO3. The format you chose stays as it is, and the popup says while new copies are HTML. Locked stories, if you copy them, are copied as HTML the same way while this lasts.

When AO3 offers your format again, those HTML copies are swapped for it. The extension finds out from the Download menu of the next story page you open, or the next one it reads for a copy. It doesn't ask AO3 on a timer. It then goes through the HTML copies one story at a time, after anything else that's waiting and at the same pace: the story's page, then the file. The HTML file is removed once the new one is saved, so there's still one file per story. The browser only lets the extension remove a file that is still in its downloads list, so if you've cleared that list the HTML file stays beside the new one. The popup says how many are left and has a Pause button, and the toolbar icon shows the format's name until it's done. Pause holds all copying until you press Resume. If AO3 can't make the file for a story, its HTML copy stays, and that story is tried again a day later and after that once a week. After five in a row that AO3 can't make, the swapping stops for a day. A story that was updated in the meantime is copied in your format like any other update. If the menu goes back to HTML only, the swapping stops.

A file is only saved if it's under 50 MB and is checked to be the format asked for, not an error page. An HTML file is only saved if it is AO3's own download of that very story: it has to start with AO3's preface, whose "Posted originally on the" line names that one story and no other, then have its chapters, and end as AO3's file ends. A waiting page, a sign-in page or a story's page is HTML too, and none of those is ever saved. HTML files over 32 MB aren't saved either.

## Where files go

Under your browser's Downloads folder:

```text
Downloads/Keep a Copy/<Fandom>/<Title> – <Author> (<work id>).epub
```

The fandom is the first one the story lists. A browser extension can only save inside the Downloads folder.

When a story updates, the new file replaces the old one. If the new file is much smaller than an old one in the same format (under four fifths of its size), the old file is kept and the new one is saved beside it with the date in its name, in case chapters were removed.

If a story's title, author or first fandom changes, or you choose another format AO3 offers and open the story again, the new file gets the new name and the extension removes its own older file, but only if that file is still the one it saved, at the name it saved it under.

If a story is later hidden or deleted on AO3, it's listed as skipped. The file you already have stays where it is.

Turning the extension off or removing it leaves every file where it is.

Firefox opens its downloads panel for every file, and an extension can't stop that. To turn it off, type `about:config` in the address bar, search for `browser.download.alwaysOpenPanel` and set it to false. The popup says the same while copying is on. In Chrome and Edge the extension hides the download bubble while a file is saving, so it doesn't pop up.

## How fast it goes

One request to AO3 at a time, each 6 to 7 seconds after the last one finished. A story that isn't open in a tab takes two requests (its page, then the file), or three the first time for a locked story, so a backup copies about four or five stories a minute.

A backup makes a lot of requests, and so does swapping HTML copies for your format, at two a story. Each page of a list is one request and shows 20 stories, and each story is two more. A thousand stories is about 2,050 requests over roughly three and three quarter hours. It carries on while the browser is open, picks up where it left off after a restart, and can be paused from the popup. A second backup reads the lists again, but only fetches stories it has no copy of or that have changed. The Subscriptions list doesn't show when a story changed, so a story that is only there is refreshed when you open it.

## When AO3 says no

- A check page, a 403 or a 418: everything stops for 15 minutes, or for as long as AO3 asks (`Retry-After`), up to a day.
- A 429, a 503, another "busy" answer, no answer at all, or AO3 sending the request to another site: it tries again after 20 seconds, then every minute, until AO3 answers as usual. It never stops for this. When AO3 says how long to wait (`Retry-After`), it waits that long, up to a day. For the weekly check, it never asks sooner than its usual 30 seconds. It doesn't read the other site's page.
- A story that's gone (404 or 410): it's skipped.
- A Download menu that has neither the format you chose nor HTML: nothing is skipped. AO3 decides which formats it offers for the whole site, so this isn't about the one story. Everything stops for six hours, then the extension looks at the page of one story anyone can read, and stops again if neither your format nor HTML is there yet. If the only stories waiting are locked and it has no other story to look at, it asks nothing and goes on waiting. It carries on when a Download menu offers the format, or HTML, again, straight away if that's on a story's page you've just opened yourself. Your format stays as you set it.
- Ten stories in a row it can't copy, with no file saved in between: everything stops for 5 minutes, in case the fault is AO3's.
- Three files in a row that couldn't be saved to disk: everything stops for an hour.
- Signed out of AO3 while a backup is still reading your lists: everything stops until the extension sees you signed in again, or for a day. Once it's on to the stories, the locked ones are skipped and the rest carry on.
- Any one request for a story is tried three times at most, then the story is listed as skipped. "Try again" in the popup puts those back in the queue, at the same pace.

The popup says when it has stopped and why. When AO3 turned it away, or asked it to wait more than two minutes and said for how long, it also says when it will try again.

## What it stores

Everything it stores stays in the browser, in the extension's own storage:

- your settings
- the AO3 username you're signed in as, read from the page header, so it can find your lists. If more than one AO3 account is used in this browser, each name is kept, up to 20. Turning the extension off forgets them all
- for each copied story: its id, title, author, first fandom, whether it's complete, whether it's locked, and its file: where and when it was saved, its size and format, AO3's number for that version of the story, and the browser's own id for the download
- which stories are waiting, which were skipped and why, and when the next request is due

While you press a button on AO3 and the page moves on, the extension holds what you pressed in that tab's session storage for a moment, so it isn't lost.

Removing the extension removes all of this. Your files stay.

## Sites, sign-in and your files

- It only talks to `archiveofourown.org` and AO3's download host. There's no Trace server, analytics or error reporting in it. If AO3 itself sends a signed-out request on to another site, the browser follows it and the extension then stops. A request sent with your sign-in follows no redirect, except a story's Chapter Index: when AO3 refuses that one (a story it hides from you), it is followed to AO3's refusal, so AO3 doesn't show you that message on the next page you open.
- Your AO3 sign-in goes only with requests for your own lists, and for a locked story's Chapter Index if you've ticked the box for those. The browser sends it, the same as if you'd opened those pages. The extension doesn't ask for your AO3 password and has no cookies permission.
- Story pages are requested signed out. AO3 adds a story to your History when its page is opened signed in, so copying a story leaves your History as it was.
- Its page script doesn't run on AO3's log-in, log-out, sign-up or password-reset pages, or on the pages where you change your password, email or username. Every other signed-out AO3 page has AO3's small log-in form in its header. From a form, the script only reads the address it posts to, not what's typed into it.
- Files only go to your own Downloads folder. Nothing is uploaded, shared or re-hosted.
- It's free.

## Permissions

| Permission | Why |
|---|---|
| `downloads` | Saving each file into the Downloads folder, replacing its own older copy of the same story, and checking that a save finished. |
| `downloads.ui` (Chrome, Edge) | Hiding the browser's download bubble while a copy is saving, during a backup and while HTML copies are swapped for your format, so it doesn't pop up for every file. While it's hidden it's hidden for your other downloads too. After a single copy it's shown again within a couple of seconds of the file being saved, and after a backup when the backup ends, pauses or is stopped by AO3. |
| `offscreen` (Chrome, Edge) | Chrome's background script can't hold a file to hand to the downloads API, so a hidden page holds it until it's saved. |
| `alarms` | Waking once a minute, so a queue carries on when no AO3 page is open. |
| `storage` | Only used if the browser's IndexedDB isn't available. |
| `archiveofourown.org` and its subdomains | On AO3's pages, reading who is signed in from the header and seeing which of the four buttons you press. In the background, reading your own lists for a backup, a story's page or Chapter Index, and the file, which AO3 serves from `download.archiveofourown.org`. |

## Where to look in the code

- `scripts/build-keep-a-copy.mjs`: the manifest (permissions and sites) and what goes in the package.
- `src/extension-runtime/keep-a-copy-page.mts`: the script that runs on AO3's pages.
- `src/extension-runtime/keep-a-copy.mts`: what is kept, the queue, the pace and every stop.
- `src/extension-runtime/keep-a-copy-fetch.mts` and `keep-a-copy-runtime.mts`: the requests to AO3 and the saves.
- `src/extension-runtime/keep-a-copy-popup.mts` and `src/keep-a-copy/popup.html`: the popup.

To build it yourself: `npm ci`, then `npm run build:keep-a-copy`, and load `dist/keep-a-copy-chrome` or `dist/keep-a-copy-firefox` as described in the [README](../README.md#trying-it-in-your-browser).

## Changes

### 1.0.2

- HTML copies saved while AO3 wasn't offering your format are swapped for it once AO3 offers it again, including copies 1.0.1 made. The popup says how many are left and has a Pause button, and the toolbar icon shows the format's name while it runs.

### 1.0.1

- When a story you keep is one AO3 hides from you, AO3 no longer shows "Sorry, you don't have permission to access the page you were trying to reach." on the next AO3 page you open.

### 1.0.0

- First release.

## Reporting problems

Please open an [issue](https://github.com/tracefiction/trace-browser-extension/issues). For anything about security or privacy, email me instead, as described in [SECURITY.md](../SECURITY.md).
