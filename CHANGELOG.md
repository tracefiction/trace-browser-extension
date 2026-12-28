# Changelog

This file lists the changes that matter to people using the Chrome, Edge and Firefox extension. The Safari extension ships inside the Trace iPhone app, and its notes go with each app release.

## Unreleased

- **Hide stories I've read** is a new setting in the popup. Turn it on and stories you've finished or dropped don't show in AO3 and FanFiction.net lists. A small line says how many are hidden on the page, with **Show** to bring them back there. A finished story with new chapters still shows. It's off until you turn it on, and nothing is sent. It doesn't hide anything on people's own pages, in your AO3 History or bookmarks, or in a series.
- It replaces **Fold what I've read**, which is gone from lists. If you had folding on, the new setting is on.
- **Hide stories by tag** is a new setting in the popup. Pick from AO3's warnings or type your own tags, and stories that have one don't show in AO3's tag pages, searches and collections. A small line says how many are hidden, with **Show** to bring them back there. Each one then says which tag hid it, and you can stop hiding that tag from the story. It works without an account, it's off until you turn it on, and your list stays in your browser. It doesn't hide anything on people's own pages, in your AO3 History or bookmarks, or in a series. If you open the page of a tag you hide, that tag doesn't hide anything there, and your others still do.
- A tag hides that exact tag, whatever the capitals or accents. Press **Exact** beside it to change it to **Contains**, which hides longer tags with those words in them too. Your list has its own screen in the popup, where one box finds a tag or adds one, and it holds up to 2,000.
- The popup's settings now show when you're signed out, with the two that work without an account: **Saved filters on AO3** and **Hide stories by tag**.
- **Mark read to 80** on a complete story now makes it **Finished**. Before, it always said **Caught up**, even if you'd just picked **Finished**. A story that's still going is still **Caught up**.
- When you pick **Finished**, Trace shows the last chapter straight away (**Finished 80/80**). Before, it could keep showing your old chapter, with **+N new** and **Mark read to**, until you reloaded the page. In lists, the sheet for a **Finished** story no longer says **Caught up** beside the chapter.
- If Trace can't be reached when you finish a story or read a chapter, it's now dated when you read it, once it's sent. If you read several chapters of a story before then, only the furthest is sent, dated when you read that one. Trace keeps it for up to a week.
- Marking a story you've just added **Finished** or **Dropped** asks **When did you read it?** in the story sheet and the list sheet. If you read it before, Trace doesn't count today's visit as reading. It can ask for up to a day after you add the story, until you change its status or sign out. If the story was already Finished or Dropped on another device, it tells you instead of saying your answer was saved.
- A story you brought in from your AO3 History and haven't sorted now says **No status yet** in lists, on the story page and in the popup, and its sheet says **Last opened on AO3 3 weeks ago**. Before, it said **Saved** and **Opened chapter 1**, as if you'd told Trace that.
- When Trace doesn't know which chapter you're on, lists and the story page leave it out. Before, they could say **Chapter 1**, **0/20** or **Not started**.
- The AO3 History import now passes on how many times AO3 says you've opened a story that's Marked for Later. It leaves out the date, because AO3 changes that when you mark the story.
- **+ Add to Trace** on a FanFiction.net list now saves the story's word count, chapters, genre and characters, and whether it's complete. Before, it saved only the title, author and summary, and on a computer the summary ended with the list's stats and the words on Trace's own buttons. A story with a single chapter is saved as **1/1** when it's complete, as it is from its own page.
- On FanFiction.net, Trace takes **Complete** only from the site's own line about a story (rating, words, dates). A summary or chapter title that says "Status: Complete" no longer marks the story complete.

## 1.0.14

- On AO3 and FanFiction.net lists and on the story page, a story you'd caught up with or finished says how many chapters came out since: **Caught up 12/15 +3 new**. Screen readers hear it too, along with a Hiatus or Abandoned mark. The note beside Hiatus now says **+2 new** in place of **+2 ch**. A story you're partway through shows its place (**Reading 3/52**) without a count, and one you've only saved doesn't show **+N new** or **Mark read to**.
- AO3 collection and challenge listings (exchanges, prompt memes) show Trace's badges and **+ Add to Trace**, like other AO3 lists.
- If **+ Add to Trace** on a list fails, it keeps saying **Couldn’t add** with a short reason until you tap it again. Tapped while offline, it says **Will add when online** and adds the story once you're back online, while the page is open.
- A story you hid in a list now reads **You hid *title* · Show**.
- AO3 stories with several authors are saved with all of them ("A, B"), and anonymous stories with **Anonymous**.
- The In Library badge in AO3 lists has a taller tap area, like **+ Add to Trace** and **Hide**, without changing how it looks.
- Reading progress follows what you read, not just what you open. Opening a chapter more than one past your place (a "new chapter" link, a peek at the ending) shows **Opened ch 12** and moves your place only after about 30 seconds of reading with some scrolling; the automatic Finished on a story's last chapter waits the same way. AO3's Entire Work view, including the "Show the whole work by default" setting, now updates your chapter as you read, and can ask whether the story is complete at its end. Reading to the end of chapter 1 marks a Saved story Reading, and a Saved story you opened says **Opened chapter 1 · today** instead of **Not started**.
- On a phone, the story sheet and the sheet in story lists fill the width, dim the page behind them, and slide up and down (a quick fade with Reduce Motion). Tap the dimmed page to close. The story sheet uses the app's text sizes and status grid. It offers **Continue at chapter 6** when you open an earlier chapter, and **Read chapter 13** when new chapters are out. **Catch up to 14** is now **Mark read to 14**. **Hide** on the story sheet says **Hide in lists**, and afterwards **Hidden from AO3 lists · Undo**. If saving a chapter fails for a story already in your Library, it keeps its status and says **Chapter 10 not saved yet** instead of **Not saved**.
- Finishing a story offline no longer loses the Finished mark. If Trace can't be reached when you reach the end (or answer **Is this story complete?**), it keeps your answer, says **You’re offline. Trace will mark this Finished when you’re back online.**, and sends it when you're back, unless the story's status changed meanwhile. A real failure now says what failed: **Couldn’t mark this Finished**.
- After you answer **Is this story complete?**, the note offers **Undo**, like the automatic **Marked Finished** note.
- The finish question also comes for readers who scroll without touching the story text, such as screen reader users, after a longer stay at the end. Screen readers announce it when it appears.
- On phones the **Marked Finished** toast sits centred with even margins and shows the status's own dot.
- In a private window (where you've allowed Trace), Trace no longer saves stories or your chapter on its own. **+ Add to Trace** still saves when you tap it, and the story sheet says so.
- When Trace opens a story on AO3 just so you can look at it, that page works the same way: Trace doesn't save the story, move your chapter, mark it Finished or keep your place from it. **+ Add to Trace** and the story sheet still work. The next chapter you open counts as usual.
- When your Library is full, the daily reminder card now says **Your Library is full** instead of **This story wasn’t added**, and it doesn't appear on a story that's already in your Library. A story that couldn't be added shows **Library full** in grey with an info mark, not a red **Full**.
- Trace's cards on AO3 and FanFiction.net carry a small Trace mark, and with your system's increased-contrast setting on, Trace's buttons and outlines on those pages are darker.
- The **Automatic progress** setting is now called **Save as you read**: "Saves stories you open and updates your chapter". It always did both, so turning it off also stops new stories being saved.
- AO3 History import: when Trace has read your History, the bar on the AO3 page has a **Continue in Trace** button that opens it in Trace, a small × to hide it, and the same light or dark look as the page. Once Trace has your History, the popup shows one line, **Ready in Trace**, with **Continue in Trace** and **Remove from the extension**, and the extension clears its copy by itself after 7 days. Trace's import page may keep its own copy for up to 7 days, or until you add it.
- The AO3 History import in the popup is plainer. It shows its two steps, **Read your History** and **Add to Library**, says about how long it takes and that only you can see your History, and ends with **Continue in Trace**, where you add the stories to your Library. While it reads, the popup and the bar on the AO3 page show the page it's on and about how long is left, and no longer offer this year's stories partway through. The bar uses the same words as the popup. After **Pause** it offers **Carry on**, and **Stop and delete…** is now **Cancel the import**, which asks first. If AO3 stops the read partway, **Add what Trace has found so far** takes those stories to Trace, and if your History is empty, the popup and the bar say so instead of offering to add nothing. A long History says how many hours are left.
- **Where you stopped**: open a chapter, or the Entire Work page, at the top and Trace offers to jump back to the paragraph you were reading, with how far in you were and when. Opened from the Trace app, it goes straight there. On an earlier chapter of a story you're reading, it offers **Continue** to the chapter you're on. Your place stays on your device.
- **Fold what I've read** on AO3 and FanFiction.net lists folds stories you've finished or dropped to one line, with **Show** to open one again. Trace offers it once, on a page with three or more. It's a setting on this device and nothing is sent.
- After about five chapters, Trace knows your reading pace: the story sheet says about how long is left, and lists show **≈ 9 h for you** beside Words. Only word counts and times are kept, on your device.
- The note at the end of a story asks **How was it?** with five stars, and on AO3 offers **Read next** for the next part of a series you haven't finished. If you pass the stars by three times running, the note goes back to how it was.
- The story sheet and the sheet in story lists carry the small Trace mark too. The list sheet opens on the story's title, like the story sheet, so the chosen status no longer shows a second focus ring. With increased contrast on, the AO3 History bar's grey text is darker and its grey button and × get an outline. The × on **Where you stopped** and on the **Fold what I've read** offer is easier to tap, without looking any different. If you switch Trace accounts while a chapter you jumped ahead to is waiting to count, that page can still update your chapter.
- Keep a Copy swaps the HTML copies it saved while AO3 wasn't offering EPUB for the EPUB, once AO3 offers it again. The popup says how many are left, and **Pause** holds it. If AO3 can't make a story's EPUB, the HTML copy stays and Trace tries again a day later, then once a week.
- When Trace can't reach your Library or a page, the popup tries again by itself first, then shows one message: **Trace couldn’t connect**, with the next step: **Try again**, **Reload page** for a page that lost Trace, or **Open Trace** when your account can’t be reached. If Trace can’t tell whether a save went through, it says so and offers **Check again** instead of saving twice.
- In Chrome and Edge, the store and your list of extensions now show Trace as **Trace: Fanfiction Reading Tracker for AO3 and FanFiction.net**. The toolbar button still says **Trace**.

## 1.0.13

- Keep a Copy follows your Keep a Copy filter in Trace, once Trace offers one: it copies the stories the filter picks. A story it stops copying keeps its file, which isn't updated any more. Without a filter it copies every story except Dropped, as before.
- If you turn on **Also copy stories I subscribe to on AO3** under **Which stories** in Trace's Keep a Copy and save, Keep a Copy reads the works on your AO3 Subscriptions page about once a day, signed in, at the same pace as its copies, and sends Trace their AO3 work numbers, so it can copy the ones in your Library and Trace can show them under Subscribed on AO3. It sends nothing else from the page, and only a read that got through every page.
- If an automatic progress save can't reach Trace, Trace keeps it and sends it later instead of dropping it. The story page and the popup say **Will save when online** while you're offline, or **Will save soon** if Trace is busy, in place of **Not saved**.

## 1.0.12

- If your Library has more than 10,000 stories, every story in it now shows as saved on AO3 and FanFiction.net, on the story page and in the popup. Trace only kept your 10,000 most recently changed stories in the browser, so older ones showed as not saved.
- Saving a story into a Library of 10,000 or more no longer says it failed. The story was saved; Trace just couldn't keep it in the browser's copy.
- **+ Add to Trace** on AO3 lists says **Adding…** as soon as you press it, and reads only that story. It also has a bigger tap area and looks pressed while you press it.
- Before an Add, Trace checks just that story instead of downloading your whole Library.
- AO3 story pages load less of Trace: the saved-filters sheet now loads only on story lists, and Trace's page scripts are smaller.
- Plainer wording: **Open Library** in place of **Manage library**, FanFiction.net named in full, story statuses **Complete**, **Ongoing** and **Abandoned** as in the app, and **Continue** in the History import.
- The "Marked …" note after you finish a story stays on screen while your pointer or keyboard focus is on it.
- In dark mode, buttons use a slightly deeper orange, matching the Trace app.

## 1.0.11

- Keep a Copy: turn it on in the popup and Trace saves AO3's own EPUB of each AO3 story in your Library to Downloads › Trace, and saves it again when the story updates. Stories you've marked Dropped aren't copied. It's off until you turn it on, and it isn't offered on Firefox for Android yet.
- Turning it on asks your browser for permission to save downloads. Trace doesn't have that permission until you say yes, so updating to 1.0.11 asks you nothing. Turn Keep a Copy off and Trace gives the permission back.
- Before you turn it on, the popup says how many stories it will copy and roughly how long the first copy takes. While that first copy runs, it says how long is left, and **Pause** stops it until you press **Resume**.
- Keep a Copy and the AO3 History import take turns asking AO3, so running both doesn't double what Trace asks of it.

## 1.0.10

- No changes in Chrome, Edge or Firefox. The version moves to 1.0.10 to match the Trace iPhone app, which carries the Safari extension.
- In Safari, Keep a Copy: when a story you keep is one AO3 hides from you, AO3 no longer shows "Sorry, you don't have permission to access the page you were trying to reach." on the next AO3 page you open.

## 1.0.9

- No changes in Chrome, Edge or Firefox. The version moves to 1.0.9 to match the Trace iPhone app, which carries the Safari extension.

## 1.0.8

- When you import your AO3 History, Trace now also keeps each story's tag kinds, rating, categories, complete or in-progress status, language, kudos, hits, last-updated date and AO3's update note. It reads them from the same History pages at the same pace, still without opening a story.
- On a computer, you can review this year's stories before the whole History is read. AO3 lists your History newest first, so once Trace has read back past 1 January, the sheet offers **Review 2026 in Trace** while it reads the rest. **Review in Trace** at the end hands over the whole History in its place.
- The sheet said Trace reads about 10 pages a minute. It reads about 7, and now says so.
- If your AO3 History is turned off, Trace says so. It used to say it couldn't read AO3's History right now.
- On a computer, when Trace can't open your History for review, the message no longer talks about passing it to the app.
- **Site settings** in the toolbar popup show every switch. The list was capped at a fixed height, so **Improve story details** was cut off and you had to scroll inside the box to reach it.
- Clearer wording in the toolbar tooltip and two page notices.
- Improve story details no longer stops on FanFiction.net when a story's page includes Cloudflare's script. It took that page for FanFiction.net's check page.

## 1.0.7

- The popup and Trace's notes on AO3 and FanFiction.net use plainer words. The settings say what each switch does, so **Library memory on sites** is now **Show Trace in AO3 and FFN lists**. Messages about signing in or a full Library say what happened and what you can do, without words like "extension session" or "rate limited".
- The story sheet no longer says chapters are new when they aren't. When you were behind on a story, the sheet said **3 new chapters since you last read**, even if you'd read it today and nothing had been posted since. That number is the chapters after the one you're on, so it now says **3 more chapters after your place**, beside **Catch up**.

## 1.0.6

- Under the chapter you're on, the story sheet now says when you last read it: **Last read today**, **yesterday**, **3 days ago** and so on up to three weeks, then the date. A saved story you haven't started shows no line.
- Connecting from the popup takes you back to your story. When **Connect** in the toolbar popup finds you signed out of the Trace website, Trace opens it in a new tab as before. Signing in there now finishes connecting without pressing **Connect** again, and Trace takes you back to the AO3 or FanFiction.net tab you were reading, at the same place. The Trace tab it opened for signing in then closes, whether you connected from the popup or from Trace's notice on the page.
- If the extension is turned off, removed or updated while a Trace tab is open, it now tells the page, and the page asks you to bring it back instead of staying green. When the extension is signed out, **Reconnect** on that page connects it again in one press.

## 1.0.5

- Trace no longer opens stories in the background. To find missing descriptions, 1.0.4 opened saved stories' pages in the background while you browsed AO3, and they showed up in your AO3 History as if you had opened them. Trace no longer does this. Descriptions for stories you read from chapter 2 on now come from AO3's search. Other saved stories without one wait until you save or open them on a page that shows it.
- **Add to Trace** works on your AO3 Subscriptions page. The button beside a subscribed story used to do nothing. It now saves the story with its tags, description and counts.

## 1.0.4

- Import your whole AO3 History. On your AO3 History page, Trace reads every page of it in your own browser. You then choose what to add on Trace's review page before anything is saved.
- AO3 stories get their description wherever you saved them from. AO3 shows a story's summary only on its first chapter, so a story saved from a later chapter, or imported from your open tabs, could stay in your Library without one. While you browse AO3, Trace now reads the summaries of those stories from their first page in your own browser, one at a time and slowly, and adds them to your Library. It only does this while **Improve story details** is on.

## 1.0.3

- Signing in with a different account now brings back all of that account's saved filters, and none of the last account's.

## 1.0.2

- At the top of AO3's Filters (the sidebar on a computer, the Filters panel on a phone), your saved filters for the tag sit as plain lines, and every other saved filter is one click away. Applying one shows a line above the stories with **Clear**. Saving asks whether it's a new filter or an update. Saving, editing and the full list open in a card instead of inside the sidebar.
- A filter saved for a tag now shows on that tag's page whichever way you reached it, and your saved filters are fetched again when Trace connects.
- **Connect** shows **Checking Trace…** straight away. If it can't get your sign-in from the Trace website, it opens the website in a new tab and says why, instead of doing nothing.
- FanFiction.net stories get their description. FanFiction.net's phone pages don't show a story's summary, so a story saved there could reach your Library without one. Trace now reads the summary from the story's full page in your own browser, one story at a time and slowly, and adds it to the story. It only does this while **Improve story details** is on.

## 1.0.1

- Story summaries keep their paragraphs. An AO3 summary with several paragraphs was saved as one run of text. Trace now keeps the paragraphs and line breaks, and stories you saved before get theirs back the next time Trace reads the summary.

## 1.0

### Your Library

- Stories you start part-way through get their description. AO3 shows a story's summary only on its first chapter. If you're on a later chapter when Trace first sees a story, Trace now reads the summary from the first chapter in the background, so the story's description is filled in. It never reads a chapter's own summary as the story's.
- Importing from your AO3 History keeps when you last read each story. On your own AO3 History page, Trace now reads each story's **Last visited** date. When you import from that page, Trace uses it as the story's last-read date, unless it has seen you read the story more recently. If you choose, it can also stand in as a rough finish date for finished stories that have none. Stories marked for later are left out, and the visit count isn't kept.

### On the page

- Trace no longer shows a note at the bottom of the page when it saves a story or keeps your chapter. Trace's label on the story page already shows that it's **Saved** or which chapter you're reading. A story that's new to your Library gets one brief fade-in of that label instead (none with Reduce Motion). A save that fails still says **Not saved**.
- When a story can't be saved automatically, the page now says **Not saved**. A story you tried to add says **Couldn’t add**, and a connection problem says **Try again**.
- AO3 saved filters show everything they keep. In AO3's Filters sidebar, the **Saved filters** panel no longer cuts filters off, which happened most on a phone. Every saved filter is listed (past eight, **Show all** shows the rest), and each one shows all of its filters in full. Before you save, **What it keeps** lists every filter you've chosen, and **Show it on** is a plain choice between the tag you're on and every AO3 search.
- If Trace couldn't check your Library when it went to save a story, it tries the save once more before saying anything. If the page does show **Not saved** and the story turns out to be saved after all, the page corrects itself.
- A story is only marked Finished for the reader who read it. If a different Trace account is connected while a story page is open, the page forgets the previous account's reading. Its end-of-story note and **Undo** go away, nothing unconfirmed is carried over, and the page shows the new account's Library. The story is marked Finished only once the connected reader reaches the end themselves. Lists that were already open show the new account's marks too.

### The popup

- If a first attempt to connect doesn't go through, the popup and Trace's notes on the page read **Connect Trace**, not **Reconnect Trace**. Reconnect is only for a browser that was connected before.
- The Free count comes from your account. The Library size in **64 of 100 stories kept** is read from your Trace account instead of being fixed in the extension. Until the account has reported it, the line stays hidden.
- The popup and the notices on AO3 and FanFiction.net now use the same words as the Trace app. Under **Your Library is full**, the popup reads **100 stories on Free. Everything saved stays. See Trace Unlimited, or remove a story to make room.** The page notices say the same without the number. They still appear at most once a day, and **Not now** still quiets them for a week.
- **Improve story metadata** is now **Improve story details**, and the extension's description says what it does: save stories, keep your place as you read, and see your Library while you browse.

### iPhone and iPad

- The popup checks the Trace app before asking you to sign in. While it reads your account from the app it says **Connecting to your account…**. It asks you to create an account or sign in only when the app has none. If it still can't connect after about ten seconds it says so, with **Open Trace** and **Try again**. Whichever of these it's showing, it carries on by itself as soon as your account connects.
- A story that's slow to save says what to do. **Still confirming your story** now reads **Keep reading; it’ll appear in Trace. If it hasn’t after a minute, reload this page.**
- On a page with no story open, including a site's home page, the popup reads **Open any story. Trace saves it when it opens.** and no longer points at titles that may not be there. It also stays on that message instead of changing to **Still confirming your story** after a while.
- A first save is confirmed on FanFiction.net too. When the popup that finishes setup finds your story already saved, it shows **Saved to your Library** with the story, on AO3 and FanFiction.net alike, instead of opening on the everyday view.
- If the page hasn't named your story yet, the popup says **Saved to your Library** on its own and adds the title when it has it.
- Trace tells its app when Safari stops allowing it. If an **Allow for One Day** grant runs out, the extension lets the Trace app know when its popup next opens, when Safari reports the change, and about once a day, so the app can say so. Nothing leaves your iPhone for this.
- A tab left open across an app update picks Trace back up. The next scroll or tap brings Trace back on that page, without a reload.
- On an AO3 or FanFiction.net list, your History or Bookmarks, or a saved story, the popup shows **Import from this page** above **Settings**. Tap it, then **Open in Trace** to choose what to import. It also works in a tab that was open during an app update.

## 0.7.3

- The extension now keeps its own sign-in instead of borrowing a short-lived one from an open Trace tab. You no longer need a Trace tab open, and Firefox on Android no longer asks you to reconnect several times a day. After updating, you may need to connect once more. After that the connection lasts until you choose **Disconnect** or stop using Trace for 90 days.
- Connecting takes you back to your story. When you connect from Trace's notice on AO3 or FanFiction.net, Trace returns you to the tab you were reading, at the same place on the page, once you've signed in.
- The end-of-story note now sits right after the last line of the last posted chapter, before end notes and comments, once the last lines have been on screen for about two seconds. It reads **You’ve reached the end · Marked Finished** with **Undo**, or **You’re caught up** for an ongoing story, and the corner toast is gone.
- The popup shows how full a Free Library is. It reads, for example, **64 of 100 stories kept**. At 80% it says **You’re at 80 of 100 stories. Unlimited keeps every story.** for a day, then goes back to the count. Nothing is shown for Unlimited.
- The Library full notice no longer follows every new story. After an automatic save is refused, the notice appears at most once a day, and **Not now** quiets it for a week. Adding a story yourself still explains why it wasn't added.

## 0.7.2

- A **!** badge and the tooltip **Site access is off — click to allow** show when Trace is missing site access, and **Allow Trace on AO3 and FanFiction.net** in the popup asks for every site at once. The badge clears once all of them are allowed.
- When clicking the toolbar icon turns Trace on for just the current page, a line says **Trace is only on for this page. Allow it on AO3 to keep it on — click the Trace icon.** It goes as soon as full access is allowed.
- Trace checks its site access when it installs, updates or starts, when you open its popup, and after permissions change. Firefox, Chrome and Edge only show the way to restore access when it's missing. Safari setup is unchanged.

## 0.7.1

### Connecting

- **Connect** in Trace's notice, on a story and on listing rows, works like **Connect** in the toolbar popup. If you're signed in to Trace in an open tab, Trace connects straight away. If not, Trace opens so you can sign in, and the extension connects as soon as you do.
- Open AO3 and FanFiction.net tabs update as soon as the extension connects or disconnects.
- Signing in after installing always connects. Before, the extension only connected if you signed in on the exact setup page it opened. Now signing in anywhere on Trace within 30 minutes of installing connects it.

### On the page

- The note that confirms a save stays for at least three seconds. After that it leaves about a second after you start scrolling, or at five seconds if you don't scroll. Scrolling that was already under way when it appeared doesn't count. It waits while you point at it or use its buttons, and it still has its close button. With Reduce Motion on, it disappears without fading.
- Moving to the next chapter in Chrome updates your progress straight away. AO3 asks Chrome to load the next chapter ahead of time, and Trace missed that chapter until you switched tabs and came back. It now records it as soon as you open it.
- The page keeps scrolling with a story's Trace panel open. The panel opens next to the story and scrolls with the page. It closes when you click elsewhere, press Escape, or scroll the story out of view. On phones, the bottom sheet is unchanged.

## 0.7.0

This is the first Chrome Web Store and Firefox Add-ons release since 0.5.14, published in July 2026. Versions 0.5.15 to 0.6.6 only came out as the Safari extension inside the Trace iPhone app, and some 0.6.x versions were never published at all, so everything below is new for Chrome, Edge and Firefox.

### New look

- The popup and story sheet have a new, quieter design. Actions are plain text, there's one type scale, and your private rating, note and tags sit together under "Your record".
- The popup only says what it knows. For example, it doesn't show "Saving" for a story that's already in your library.
- A new icon, matching the Trace app's fingerprint icon.
- Dark mode now uses the same palette as the Trace app. On a dark archive skin, such as AO3 Reversi, every piece of text meets WCAG AA contrast. Light mode is unchanged.

### Connecting and staying signed in

- After a first install, Trace opens its setup page and connects to your Trace account straight away.
- The extension stays matched to the Trace account you're signed in to, including after you reconnect or switch accounts.
- A save is only reported after Trace confirms it in your library.
- Your library status, reading progress, the story details Trace adds to its records, and AO3 saved filters all behave the same way when your account or network changes.

### More reliable

- Trace no longer re-reads your whole library before it records your place.
- Trace's buttons come back by themselves on pages restored with the browser's Back button, and in tabs that were already open when the extension updated. You no longer need to reload them.
- When your library reaches the Free limit, the message is clearer and gives you a direct way to make room or upgrade.

### Reading updates

- Each reading update now carries a one-time ID, plus the local date and time zone it happened in. A retried update is never counted twice, and each read is recorded on the right day.

### Diagnostics (Chrome and Edge only)

- Signed-in requests to Trace now include three rough fields: the browser family, whether it's mobile or desktop, and the extension version. Trace uses them only to see which releases are in use and whether they're working. They include no browsing history, page content or device identifier. Firefox sends none of these fields.

### Permissions

- Chrome, Edge and Firefox now request the `scripting` permission. When the extension starts, installs or updates, Trace uses it only to restore its own scripts in AO3 and FanFiction.net tabs that are already open, on sites Trace already has access to. Website access is unchanged. Neither Chrome nor Firefox shows a new install or update prompt for this permission.
