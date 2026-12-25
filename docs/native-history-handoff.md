# Handing an AO3 History import to the Trace app

The History import reads every page of the reader's AO3 History and keeps the works in the browser (`src/extension-runtime/ao3-history-import.mts`). "Review in Trace" hands them to the Trace app on iPhone, or to Trace's review page on a computer. The reader picks what to add there.

## On iPhone

This needs the same paired build as the Library import ([native-import-handoff.md](native-import-handoff.md)), and the handler answers `unsupported` without it. A History can hold thousands of works, so it goes in parts. All messages use `protocolVersion: 1` and canonical lowercase UUIDs.

| Message type | Exact additional fields | Success state |
| --- | --- | --- |
| `TRACE_IOS_HISTORY_PREPARE` | `requestID`, `requestIssuedAtMs`, `accountID`, `accountEpoch`, `apiOrigin`, `partCount`, `byteCount`, `itemCount`, `sha256` | `prepared`, `handoffID`, `expiresAtMs`, `receivedParts:0`, `maximumPartBytes:393216`, `maximumParts:128`, `maximumItems:25000` |
| `TRACE_IOS_HISTORY_STAGE` | `requestID`, `handoffID`, `partIndex`, `partBase64` | `staging`, then `ready_to_open` once every part is in, with `receivedParts` |
| `TRACE_IOS_HISTORY_CANCEL` | `requestID`, `handoffID` | `cancelled` |

PREPARE declares the part count, total bytes, works and the SHA-256 of the parts joined in order. Each part is standard Base64 of one UTF-8 JSON document `{s:"ao3-history", at, items}`, at most 393,216 bytes and 1,000 items. Parts can arrive in any order, and the same part twice is accepted. Different bytes for a part conflict. When the last part is in, the totals and digest must match the declaration, or the History is ended and its parts removed. Each message is sent at most twice, and the extension cancels its reservation if anything fails or the account changes.

Each item is an AO3 listing item with `src`, `ctx`, `u`, `t`, and either `lv` and `vc` or `ml`. The other fields are sent only when the History row showed them.

| Field | Meaning |
| --- | --- |
| `src` | `"ao3"` |
| `ctx` | `"listing"` |
| `u` | An `https://archiveofourown.org/works/<id>` address |
| `t` | Title |
| `lv` | Last visited (day) |
| `vc` | Visits |
| `ml` | `true` when marked for later. Not sent with `lv` |
| `tk` | The kind of each of `tags`, one letter a tag: `w` Archive Warning, `r` relationship, `c` character, `f` additional tag |
| `r` | Rating |
| `cat` | Categories |
| `s` | `complete` or `wip` |
| `l` | Language |
| `k` | Kudos |
| `h` | Hits |
| `upd` | The day it was last updated |
| `ver` | AO3's note beside the visit: `latest`, `edits` or `update` |
| `rs` | When reading the History began, as an ISO time. Only on the first item of the first part |
| `rc` | On the same item, `true` if it was read to the last page and `false` if it was paused before then |

`at` is when the History was handed over, and reading can have begun days before. Apps from before `rs` and `rc` ignore them. On a computer the declaration below says the same, so they're left out.

The handler keeps `TraceNativeHistoryInboxV1/state.json` and the part files beside it in the `group.com.tracefiction.trace` app group container. A History lasts 30 minutes from PREPARE. When it expires, is cancelled or is taken by the app, its parts are removed.

The popup shows "Open in Trace" only after `ready_to_open`, and a fresh tap opens:

```
traceauth://open?destination=history-import&handoff=<canonical-lowercase-UUID>
```

The reading bar on the AO3 page offers **Review** (on a computer, **Continue in Trace**) once the History is ready. A page can't open the app, so it sends `tab_review` to the background, which makes the same handoff and opens that link in the AO3 tab with `tabs.update`, the way the popup does. On a computer it opens the review page in a new tab. If either fails, the bar points the reader at the Trace button in the toolbar.

When a finished History has been handed over, the run keeps `handedOffAt`. The popup then shows one line, "History sent to Trace", with **Review again** and **Clear** (on a computer, "Ready in Trace", with **Continue in Trace** and **Remove from the extension**), and the background clears the History from the device 7 days after the last handoff. On a computer the run also keeps `sentToWebAt` after any handoff, finished or paused, because Trace's import page may keep its own copy for up to 7 days; removing the run then says a copy may stay.

## On a computer

There is no app, so the sheet opens `<web origin>/import/history#handoff=<uuid>` and Trace's page asks for the History through `sync.js` (`src/extension-runtime/web-history-handoff.mts`).

| Message | From | Fields |
| --- | --- | --- |
| `TRACE_WEB_HISTORY_REQUEST` | page | `requestId`, `handoffID`, `part` (`"declaration"` or a part index) |
| `TRACE_WEB_HISTORY_RESPONSE` | `sync.js` | `requestId`, `answer` |
| `TRACE_WEB_HISTORY_RECEIVED` | page | `requestId`, `handoffID`, once every part is kept |

The declaration carries the account id, part count, bytes, items, the SHA-256 of the whole and the expiry. It also says how much of the History the parts hold: `complete` (the read reached the last page), `since` (always null: the parts hold every story read so far), `through` (the oldest last-visited day on any row read so far), `deleted` and `unreadable` (row counts) and `started` (when the read began). A part is the same JSON text as on iPhone, without `rs` and `rc`.

The background answers only a content script on Trace's own site, only for the account that started the handoff, for 30 minutes, and not after `RECEIVED`. While the extension isn't connected it answers `history_handoff_not_connected`, and for another account `history_handoff_account_changed`. Nothing goes to Trace's server until the reader imports.
