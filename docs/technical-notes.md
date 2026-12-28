# How the extension works, in detail

The README covers what the extension reads and sends. This is the longer version: how it keeps accounts and saves apart, what it stores where, what the Safari build tells the Trace app, and why some generated files are committed. It's here for anyone who wants to check the details against the code.

Everything that talks to Trace's servers is in the background script, built from `src/extension-runtime/` and `src/extension-core/`. The scripts on AO3 and FanFiction.net pages read the page and ask the background for what they need.

## Keeping accounts apart

The extension keeps your session, its own key for Trace's servers and its copy of your library in one IndexedDB database that belongs to the extension. The scripts on AO3 and FanFiction.net run as part of those pages, so they can't open it. They only get small, checked answers back through extension messages.

A page script can only ask about a limited number of stories on its own site, as the browser reports it. It gets back copies of those library entries and your preferences, and whether you're connected. The background turns the request down if it comes from a login page or from a frame inside the page, names another site, or has a story key that doesn't check out.

The popup gets whether you're connected, a few counts and yes-or-no summaries, what kind of page the current tab is, and preferences that aren't private. It doesn't get an account id or a key.

Replies to AO3 and FanFiction.net pages carry a short token that changes whenever the account session changes. It doesn't name the account, and it's only compared with the last one. When a page sees it change, it drops what it had noticed about reaching the end of a story, any finish it was about to send and anything not yet confirmed, then reads the current account before it writes anything. A finish carries the token it was gathered under, and the background turns it down once another account session is current. When the account changes, the extension tells open pages to read it again.

## When it asks Trace about your account

Browsers stop the background script after a short while and wake it again for all sorts of things, most of which have nothing to do with Trace. Waking doesn't ask Trace anything. When Trace accepts the extension's key, the background keeps when that was, next to the key, for that key and account session only.

- A page, a save or a change to your Library asks Trace something itself, with the same key. If the last check is less than a day old there's no separate check first: if Trace turns the key down, the answer to that request says so and the extension stops using it.
- After a wake, whatever only repeats whether you're connected, like the status Trace's website gets, needs a check from the last 30 seconds, and asks if there isn't one. Once Trace has answered this background, it isn't asked again just for that. A save that's refused without asking Trace, because your Library is full, needs the same check.
- Keep a Copy reading the Library kept in the extension needs a check from the last 5 minutes.

If Trace turns the key down, the first request to hear it gets a new one, if there is one, and everything else the page sent waits for it.

Signing in or out, a different account and a refused key each drop what was kept. So does a time that's in the future, because the clock was moved.

The copy of your Library is asked for again once it's 30 seconds old, and when the extension knows it changed something in it. The account's details (your plan, how many stories you have, the limit) are asked for again after an hour, because pages don't use them, except while your Library is full, when they're as fresh as the Library. The popup and Keep a Copy ask for fresh ones. The times are kept in the extension's IndexedDB, so they still count after the background has been stopped, and they count for nothing without the copy they belong to.

## Saving and changing stories

A save only accepts a limited story-page payload, and the story in it must match the top-level AO3 or FanFiction.net page the browser says sent it. Your Trace key stays in the background code that calls Trace's API.

If a save times out, it isn't sent again until the extension has checked your library for the story. Being connected doesn't count as a story being saved. On iPhone and iPad the extension tells the app a story is saved in only two cases: Trace's server sent back the library entry for that story, or a check of your library settled a save whose answer was lost.

Automatic tracking is sent separately from saving. Trace's server only moves your progress forward, and it has to confirm the chapter. If the answer is lost, the extension checks your library before it reports the story as saved. On iPhone and iPad it first takes up the Trace app's current account, so state left over from before can't write to an old account.

If an automatic progress save can't reach Trace, the background keeps it and the page says "Will save when online" (or "Will save soon" when the browser is online but Trace couldn't be reached). It keeps one per account and story, the one furthest through the story, and sends it when the browser is back online, when a story page or the popup opens, or on an alarm that waits longer after each failed try (1 minute up to an hour). A save of the same or a later chapter drops it, so progress can't go backwards. So does a manual change of the story's progress or status, and before it's sent again it's dropped if the library the extension holds no longer has the story, already has that chapter or a later one, or shows a progress or status change made elsewhere. The background then tells the story's open page, so "Will save…" goes away. Signing out, a change of account or turning automatic saving off throws it away, and one that's still waiting after a week is dropped.

Changing an entry (its status, rating, chapter progress or whether the story is complete) has to name the exact library entry the extension holds for that story on the page's own site. Hiding and unhiding a story work by story instead, because a hidden story needn't be in your library. The background refreshes its copy of your library before and after each change. A timeout or a reply that doesn't make sense is settled by checking your library.

Marking a story finished has its own request, which is safe to repeat. The server has to send back the exact story and entry that were asked for. If the answer is lost, the same request may be sent once more.

Listing pages, FanFiction.net's included, find out which of the stories they show are in your library by asking the background. When a listing page sends story details, the batch is capped in number and in size, and every story in it must be on the page's own site.

The popup's import only works from the popup itself. It reads only the current AO3 or FanFiction.net tab and opens only Trace's import page. On a computer, Trace's website can also ask the extension to save the first story you pick, for one checked story address, and that save goes through the same path as any other.

## Saved AO3 filters

Saved filters live in the extension first, so you can make, change and delete them while signed out or offline. When you're signed in, the background syncs them in batches of at most 100. The most recent change wins, except that a newer change made here and not yet sent beats an older one on the server. The background pulls changes from your other devices from time to time. If a sync request's answer is lost, it isn't repeated straight away.

Connecting, disconnecting and account recovery take turns with merging synced filters, so a reply meant for one account can't be merged after another account takes over. A session change cancels the sync request in flight first, so it doesn't sit out a network timeout. Trace keys and account ids stay out of the filters script and out of extension local storage.

## Signing in

On Chrome, Firefox (Android included) and Safari on Mac, the background swaps your Trace website sign-in for the extension's own key, and only for a sign-in it asked for. The key stays in the extension's IndexedDB, and only the background uses it, for the extension's own requests to Trace. Each install has a random id, not a browser fingerprint, and Trace's server keeps only a hash of the key. Once connected, the extension doesn't need a Trace tab open.

A session ends after 90 days without use, and after 365 days whatever happens. If Trace's server turns the key down, the extension stops using it. Disconnect removes the key straight away and asks the server to cancel it. If you're offline the server may not hear about it, because the key is thrown away, not kept to try again. Disconnecting a browser leaves the Trace iPhone app's key alone. On iPhone and iPad the extension uses the key the app holds.

On a computer, Connect on an AO3 or FanFiction.net page does the same as Connect in the popup. If no signed-in Trace page answers, the extension opens the Trace website and keeps a connect request that holds only an expiry time, at most 30 minutes away. First install does the same. While the request is waiting, a Trace page that shows you're signed in sets off one Connect. `sync.js` asks the page for its token once when it loads, then tells the background the page is signed in, without the token. The token the page posts isn't passed on or accepted. Disconnect withdraws the request. When the connection changes, open AO3 and FanFiction.net pages update without a reload.

If Connect opened Trace from a story, signing in takes you back to that tab without reloading it. For that, the extension keeps only the two tab ids and an expiry. If the tab has closed or you've moved away, you're still connected and the tab you're on stays as it is.

Trace's website can only ask the extension for its status and to save a first story, and only from a top-level page on Trace's own address. Connect and Disconnect come only from Trace's website or the popup, not from AO3 or FanFiction.net pages. The status the website gets holds only yes-or-no values, a few named states, times and which browser this is.

## What's stored where

- The extension's IndexedDB: your session, the extension's key, when Trace last accepted it, its copy of your library and when that was last read, automatic progress saves and Finished answers waiting to be sent, which stories to ask "When did you read it?" about (the account, the story, its library entry and when to stop asking; a day from the save, 50 at most), and Keep a Copy's queue.
- Extension local storage: the AO3 work numbers Keep a Copy last got from Trace for your Keep a Copy filter, preferences that aren't private, records of whether the scripts on AO3 and FanFiction.net are set up and working (with addresses, titles and account details stripped out), and how long the API check below is still good for.
- Extension local storage also holds the tags chosen in **Hide stories by tag** (`traceHiddenTagsV1`) and whether it's on. The popup writes the list, and the AO3 page script reads it and can take a tag off. It's never sent, isn't tied to an account, and stays after you sign out.
- Extension storage also holds a waiting connect request, which is only an expiry time.
- A tab's `sessionStorage`: on iPhone and iPad, the story key and times for a "saved" note, so a page that's replaced can finish showing it.
- On iPhone and iPad, at most 32 event names and times, kept in extension local storage for working out problems on the device. It's only event names and times, and none of it is sent to Trace.
- The shared container between the Trace app and its Safari extension: the setup records, the automatic-saving setting, the website-access reading and the readiness report described below. None of these are sent to a server.

## Chrome, Firefox and Edge site access

Trace checks it still has every site it declares with `permissions.contains` on install and update, on startup, when permissions change and when the popup opens. Those are AO3 and its mirrors, both FanFiction.net addresses, and Trace's own web and API addresses. While any is missing, the toolbar icon shows a "!" with the tooltip "Site access is off. Click to allow."

To fix it, click the icon, then "Allow Trace on AO3 and FanFiction.net". That asks for every site at once and closes the popup straight away, so nothing covers Firefox's question. The "!" clears only once every site is allowed. If you say no, the button stays so you can try again.

A toolbar click can turn Trace on for the current page without lasting access. While the popup is closed, that page shows a line you can't dismiss: "Trace is only on for this page. Allow it on AO3 to keep it on. Click the Trace icon." On FanFiction.net it names FanFiction.net. It goes once every site is allowed, without a reload.

The popup asks for access from its own click, because the request needs your click, and passing it through the background would lose that. Safari has its own website access flow, described in [safari-website-access.md](safari-website-access.md).

## After an extension update

When the background starts, and on install or update, Trace puts its scripts back into AO3 and FanFiction.net tabs that are already open and allowed. It asks the browser only for tabs at those addresses, using the access it already has. The scripts check they aren't already running. If putting them back fails, the tab isn't reloaded.

If the popup can't reach the page, it shows "Reload this page to keep going" with a "Reload page" button. Reloading is left to you.

## Version and browser details

Chrome, Edge and Safari may add the extension's version and a rough browser and phone-or-computer type to signed-in requests to Trace. The server uses them to count how many people have each release and to spot failures across everyone. Firefox sends none of this.

Before adding them the first time, the extension checks Trace's API accepts them with an OPTIONS request that has no body, and gives it one second. A success is remembered for that API address for an hour. If the check fails or times out, the real request goes once without the extra details, and they stay off until the background next starts. Firefox doesn't send the check.

## What the Safari build tells the Trace app

The Safari extension and the Trace app share a container on the device. On iPhone and iPad the extension writes these into it.

During setup, each confirmed save leaves a record: the library entry id, the story key, the account id, ids for the setup attempt, times, the API address and a hash the app uses to check it's the same sign-in it gave the extension. The app checks its current account and reads that exact entry before it shows one. The extension keeps the first and the most recent confirmed stories, up to 32, one per entry. After 24 hours a record no longer counts as current. If writing a record fails, the save itself isn't repeated or held up. Automatic tracking that adds a story to your library leaves a record too.

Which API the records are for comes from the build's own settings, not from a message, so a page can't choose it. A build for Trace's real service accepts only Trace's real API address, and records from a development build and a real one never mix.

The automatic-saving setting is written when you change it and when a story page checks in. It holds a version, the account id, the API address, the same sign-in hash, whether it's on, when it was set and when it was read, in milliseconds since 1970. The app accepts it only for its current account, API address and sign-in. Any other reading, or one more than 24 hours old, counts as unknown. An older reading can't replace a newer one.

Website access is written as a time and a list of the story-site patterns Safari currently allows, using the `TRACE_IOS_EXTENSION_HEARTBEAT` message. A story page sends it when it runs. The background also sends it when the popup opens, when Safari reports a change, and about once a day, because once access ends (when an Allow for One Day grant runs out, say) no page runs to say so.

An install that has never had all five sites sends nothing. After that, missing access is reported only when `permissions.contains` says so twice, two seconds apart, and `permissions.getAll` also answered. A reading the same as the last one isn't sent again within five minutes. If the app didn't take one, the background waits one minute, then five, then thirty at most, and opening the popup tries once straight away. For this it keeps when a reading was last delivered, whether all five sites have ever been allowed, a hash of the last reading and how long to wait before trying again. Chrome and Firefox have none of this. Safari on Mac can't be told apart from an iPad until Safari reports its platform, so it sets the same listeners up, but they send nothing and set no alarm.

The readiness report says whether Trace in Safari can save by itself. It answers four things separately: website access, the page scripts, the account and the automatic-saving setting. It's sent when the popup opens, when any of those change, and about once a day. The messages and values are in [safari-readiness-report.md](safari-readiness-report.md).

To name the story it's confirming, the popup may ask the open page for its title, author and site. That answer is only shown in the popup.

## Colours on AO3 and FanFiction.net pages

Trace's actions on AO3 and FanFiction.net pages use teal (`--trace-page-teal`: #176E72 on light pages, #8BCDC8 on dark ones). That covers "+ Add to Trace", "Open in Trace", Undo, the story sheet, the list sheet, the finish card and saved filters. The popup and the Trace app use vermilion (#C24C22 light, #FC6A38 dark) for actions.

The split is deliberate (decided 11 Dec 2026): vermilion beside AO3's own red reads as part of AO3's page, while teal reads as Trace on someone else's page. Don't switch page actions to vermilion. New page UI takes its colours from the page-luminance tokens, not from the phone's dark mode. The History import bar is the one exception and still uses vermilion for its own actions.

## Committed build files

`Shared (Extension)/Resources/background.js`, `popup-config.js` and `content-config.js` are generated, but they're committed because Safari uses the files in `Shared (Extension)/Resources` as they are. `background.js` is `src/extension-runtime/index.mts` bundled with what it uses, and its header records the API and web addresses it was built for, so a release can be checked. The Chrome and Firefox builds go into `dist/`, which isn't committed.

The committed files must be exactly what `npm run build:safari` writes. The Trace app rebuilds them and won't archive if any file differs. Don't edit them by hand or fix a merge conflict inside them: run the build again and commit what it writes. `npm run check:safari-resources`, the first step of `npm test`, builds a copy and fails if the committed files differ from it.

For a tagged release, the version in `package.json` should match the version in the generated manifest.
