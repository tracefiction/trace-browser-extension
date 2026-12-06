# Trace copy style

Status: **owner-approved house rules for every user-facing string** in the
iPhone app, the widget, notifications and Trace in Safari (the extension).
Agreed by the owner on 4 December 2026, from the microcopy review in the iOS
polish project. This is a mirror of `docs/copy-style.md` in the private
`trace-apple-client` repository, which is canonical. Change both together.

Any change that adds or edits text a reader can see or hear (labels, buttons,
titles, alerts, empty states, errors, notifications, VoiceOver labels and
hints, Info.plist purpose strings, extension UI) must follow this file. Before
you finish, run the checklist at the end.

## Voice

Plain, calm and specific. Say what happened, what didn't change, and what to
do next. Short sentences, contractions, no exclamation marks outside
celebrations. British spelling (colour, favourites, cancelled), used
consistently.

## House rules

| # | Rule | Do | Don't |
| --- | --- | --- | --- |
| R1 | One name for whether the story is finished being written | **Story status**. Values: Complete, Ongoing, On hiatus, Abandoned, Unknown. In sentences: "an ongoing story" | "Work status", "Completion", "Source status"; "In progress" (next to Reading it sounds like the reader's own progress), "Hiatus", "Still ongoing" as values; "work in progress" in body text. Exception: the Stats Year cards (see below) |
| R2 | Name the site | **AO3**, **FanFiction.net**, or "the site" when it isn't known | "the source", "source rating", "source host", "open source" |
| R3 | Stories and collections | **story / stories** for a single piece of fiction; **collection** for a group of stories a reader makes | "fic", "fics" (anywhere, including share cards and marketing; the one exception is the Tumblr tag "fic recs", because it's what people search for); "work" except when quoting AO3's own UI or on the Stats Year cards (see below); "list" or "lists" for collections |
| R4 | Spell the site out | **FanFiction.net** | "FFN", "FF.net" (only if space truly fails, and never in sentences) |
| R5 | Capitalise feature names only | **Library, Check-in, Story updates, Keep a Copy, Library Views, Stats, Recent, Browse, Trace Unlimited, Free** | Capitals on generic nouns: "Collections" mid-sentence, "Rec page" mid-sentence, "Weekly digest" mid-sentence. Lowercase "library" for the reader's Library |
| R6 | Sentence case | Every button, title, menu item, tab and setting | Title Case ("Hide for Now", "Refresh Collections"). Exceptions: Apple's and AO3's own words ("Always Allow", "Allow for One Day", "Marked for Later", "Teen And Up Audiences" when quoting AO3) and legal document names |
| R7 | One reassurance line per outcome | After a failed save: **"Nothing changed."** After a failed load: **"Your Library hasn't changed."** Where a draft exists: **"Your draft is still here."** | "Nothing was changed", "Nothing in your Library changed", "Your Library is unchanged", "remains available" |
| R8 | Who is speaking | **Trace** in setup, settings, errors, status and help | First-person "I" / "me" / "my app" outside About, What's New, feedback and support. Those four may keep the founder's voice |

## Conventions

- **Contractions always:** couldn't, can't, didn't, hasn't, isn't, won't. Not "could not", "cannot", "do not".
- **Titles have no full stop.** Alerts, panels, sheets and section headers. Body text ends with one.
- **Errors:** title says what failed ("Couldn't save your note"), body says what didn't change (R7) and the next step ("Try again.", "Try again when you're connected."). No engineering words: service, destination, endpoint, session, request, sync, URL, http, field, value, window, sample, payload.
- **Uppercase is styling.** Write eyebrows in sentence case and apply `.textCase(.uppercase)`; never hard-code "TO STOP" or "NO. 1".
- **Name buttons as they appear,** in quotes when inside a sentence: Tap "Save this story".
- **iPhone, not device,** in the app. "This device" only in the extension, which can run elsewhere.
- **Tap, not press or click,** on iPhone. "Click" only in steps done on a computer (Gmail settings).
- **Safari words are Apple's:** Page Menu (capitalised), aA menu, Manage Extensions, Allow Extension.
- **Numbers:** digits for counts ("3 stories"), "1 story" not "one story" in UI. Ranges with an en dash (50K–150K).
- **No idioms that travel badly:** "just now" for present tense, "on the go", "carry on", "sort it out".

## Glossary

| Use | Meaning | Not |
| --- | --- | --- |
| Library | The reader's saved stories in Trace | library, your Trace library |
| story | One piece of fiction | fic, work, title |
| collection | A group of stories the reader makes; types **Simple**, **Ranked**, **Grouped** | list |
| rec page | One link to the reader's shared collections (Rec page only as a title) | 'Rec page', lists page |
| Reading status | **Saved, Reading, Caught up, Paused, Finished, Dropped** (capitalised as values) | Reader status |
| Story status | Complete, Ongoing, On hiatus, Abandoned, Unknown | Work status, In progress, Hiatus |
| finish / finish date | A dated completed read | completion, completed read, read-through |
| reread | Reading a finished story again | |
| Story updates | AO3 subscription emails turned into new-chapter alerts. Readers **subscribe** to stories on AO3 | follow |
| weekly digest | The weekly notification of stories to go back to | Check-in reminders |
| Check-in | The weekly questions screen | |
| Keep a Copy | Saved AO3 files in iCloud Drive, Google Drive or a folder | |
| Trace in Safari | The extension, as readers meet it | the extension, this extension |
| Trace Unlimited / Free | The plans. Call to action: **See Trace Unlimited** | Upgrade for unlimited, get Unlimited |
| Apple Account | Apple's account | Apple ID |
| Terms of Use | The EULA link | Terms, Terms of Service |
| Playback | Stats' reading-over-time feature; **Reading path** for one story | Reading Playback, rolling window |

## Exceptions

- **Arrows in labels are fine.** "Read on AO3 ↗" and similar stay as they are; don't move arrows out of strings (owner's call, 5 December 2026).
- **Stats Year cards** (inventory S107) parody an AO3 work on purpose, so they're exempt from R1's Ongoing rule and R3's no-"works" rule: "Work in progress", "WIP chaser" and "finishes a lot of works in progress" stay. Every other rule still applies to them.
- **Tumblr tag "fic recs"** on the rec page's Tumblr post is the only allowed "fic".

## Library full

Use one message everywhere, app and extension:

- Title: **Your Library is full**
- Body: **Free keeps {limit} stories, and everything you've saved stays. See Trace Unlimited, or remove a story to make room.** (`{limit}` is the server's Free limit; never hard-code it.)

## Checklist before you finish

1. Search your diff's strings for: `fic`, `FFN`, `source`, `Work status`, `In progress`, `Hiatus`, `work in progress`, ` library` (lowercase), `could not`, `cannot`, `Apple ID`, and any run of capital letters.
2. Every new button and title is sentence case with no full stop.
3. Every error says what didn't change and what to do, in R7's words.
4. The same thing has the same name as on the screen before and after it.
5. If you add a term, add it to the glossary here and in the app repository's copy.
