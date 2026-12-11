# Keep a Copy in Safari

Safari has no downloads API, so in Safari the Trace app keeps the copies. The extension reads only the works the app lists: locked works (AO3 shows them to signed-in readers only), while the app's setting for them is on, and works AO3 refused the app (a 403, a check page, a sign-in page). It reads them in the reader's own AO3 tab and hands each file to the app in parts over `browser.runtime.sendNativeMessage`. The code is `src/extension-runtime/keep-a-copy-native.mts` and `keep-a-copy-tab.mts`, built in only with `TRACE_KEEP_A_COPY=1`.

## How it reads AO3

- One request to AO3 at a time, shared with the app: whoever asks AO3 first holds it until their request is done. In Safari, the AO3 History import and the summary lookup for **Improve story details** take the same turn, one request at a time with the same 6 s gap between them, and pass on AO3's busy answers (429, 445, a 5xx, or no answer in time) and refusals (a check page, a 403 or a 418, for 15 minutes or as long as AO3 asks) the same way. While Keep a Copy is off in the app, or there is no app to ask, they read AO3 as they always have. Requests for `pace: "reader"` are 6 to 7 s apart. Requests for `pace: "check"` are 30 s apart, at most 30 in six hours. When AO3 is busy, the next request is 20 s later, then every 60 s, or when AO3's `Retry-After` says, up to a day. A check page, 403 or 418 stops the queue for 15 minutes, or longer if AO3 says.
- A public work's page is read signed out (`credentials: "omit"`), and its file comes from the Download link on that page. The file is a request of its own: it waits its turn and the gap like any other, and a busy answer for it asks for the file again, not the page.
- A locked work is read from its Chapter Index (`/works/<id>/navigate`) with the tab's sign-in, following any redirect, so that AO3's refusal of a story it hides ("Sorry, you don't have permission…") is shown to this request and not left in the reader's session for their next page. A sign-in page, a landing anywhere else on AO3, or the index shown signed out is reported `needs_sign_in`; a landing off AO3 is retried later, as any answer from off AO3. Its file is asked for next, as a request of its own, signed out, like any other work's: AO3 gives a file it has already made to anyone. If AO3 hasn't made it, the request ends on AO3's sign-in page and the work is reported `no_download`.
- A locked work's `updatedAt` is its latest chapter's date (seconds since 1970) plus its chapter count, plus 100,000,000,000. That gives twelve digits, so it can't be mistaken for a Download link's `updated_at`.
- Only a real file is handed over: an EPUB of at most 50 MiB, or AO3's own HTML download of that very work, of at most 32 MiB. HTML is used only when the work offers HTML and not EPUB.
- It runs only in the tab the reader is on, while that tab is on AO3. The file stays in that tab, and the background sends it one part at a time.

## Messages

Every message carries `type` and `protocolVersion: 2`, and is answered by one JSON object. The extension waits 5 s for an answer and treats no answer as "not received".

| Message | Fields sent | Answer |
| --- | --- | --- |
| `KEEP_COPY_QUEUE_GET` | `waiting` (works queued here), `stopped` (`{code, until}` or null) | `{ok: true, enabled, format?, locked, offered?, works: [...], stoppedUntil?, stopReason?}` |
| `KEEP_COPY_BEGIN` | `transferId`, `workId`, `updatedAt`, `format`, `byteLength`, `sha256`, `fileName`, `partBytes`, `partCount` | `{ok: true, transferId, nextIndex}` |
| `KEEP_COPY_PART` | `transferId`, `index`, `base64` | `{ok: true, transferId, nextIndex}` |
| `KEEP_COPY_END` | `transferId` | `{ok: true, transferId, saved: true}` |
| `KEEP_COPY_ABORT` | `transferId`, `reason` | `{ok: true}` |
| `KEEP_COPY_SKIPPED` | `workId`, `code` | `{ok: true}` |
| `KEEP_COPY_AO3_LOCK` | `seconds` (the request's time limit, plus a little) | `{ok: true, granted: true, lease}` or `{ok: true, granted: false, until}` |
| `KEEP_COPY_AO3_UNLOCK` | `lease?`, and either `slowedUntil?` or `stoppedUntil?` with `stopReason?` | `{ok: true}` |
| `KEEP_COPY_AO3_SUBSCRIPTIONS` | nothing more | `{ok: true, read}` |
| `KEEP_COPY_AO3_SUBSCRIPTIONS_READ` | `readAt`, `part`, `parts`, `workIds` | `{ok: true, nextPart}`, or `{ok: true, saved: true}` for the last part |

Any message may be refused with `{ok: false, error: "<short code>"}`. The handler's codes are `invalid_request`, `unsupported`, `too_large`, `not_listed`, `disabled`, `conflict`, `unknown_transfer`, `invalid_part`, `incomplete`, `checksum_mismatch` and `storage_unavailable`.

The extension and its handler are built into the same app, so on a device they agree. The handler takes `protocolVersion: 2` only and answers anything else `{ok: false, error: "unsupported"}` without writing. The extension then treats Keep a Copy as off in Safari, says so once and stops asking. It does the same when the app answers LOCK with `unknown_message_type`. While Keep a Copy is off in the app, BEGIN, PART and LOCK are refused with `disabled`, and the extension drops its list.

LOCK takes the shared turn to ask AO3 (`AO3Lease.json`) for at most 330 s, held as `extension:<profile>`. A grant carries `lease`, the time in ms since 1970 when that turn ends. While the app holds the turn, or a shared stop for AO3 being busy or refusing is on (`slow_down`, `challenge`, `forbidden`, `wrong_host`), LOCK answers `granted: false` with `until`, and the extension waits. A `format_off` stop doesn't close AO3: each queue holds itself for it.

UNLOCK hands the turn back, and the other side may ask AO3 6 s later. With `lease`, it hands back only that turn: if the same profile has since been granted a newer one, the newer one is kept. It also carries what AO3's answer means for the app, once the extension has judged it:

| Field | Meaning |
| --- | --- |
| `lease` | The `lease` LOCK granted, a number |
| `slowedUntil` | AO3 was busy (429, 445, a 5xx, no answer in time, or a redirect off AO3): the time the extension asks again, in ms since 1970. Shared as `slow_down` |
| `stoppedUntil`, `stopReason` | AO3 refused (a check page, 403 or 418): the end of the extension's stop, with `challenge` or `forbidden` |

The stop is written before the turn is handed back, in the same step. Only AO3's own stops are shared (`challenge`, `forbidden`, `slow_down`, `wrong_host`, `format_off`), the later of two stops wins, and none is kept for more than a day. A field of the wrong type, `stoppedUntil` without `stopReason` or the other way round, or `slowedUntil` with `stoppedUntil` is `invalid_request`.

### Queue

`KEEP_COPY_QUEUE_GET` is sent when the reader opens an AO3 page, at most every five minutes. The list in the answer replaces the extension's queue. A malformed answer changes nothing. Before the app has written a list, and whenever Keep a Copy is off, the answer is `{ok: true, enabled: false, works: []}`.

| Field | Meaning |
| --- | --- |
| `enabled` | The app's Keep a Copy switch. `false` empties the extension's queue |
| `format` | `epub`, the default and the only value |
| `locked` | The app's setting for works limited to signed-in users. Absent is `false`. While it's `false`, a listed work found locked is reported `KEEP_COPY_SKIPPED` with code `locked` |
| `offered` | The formats in the last AO3 Download menu the app read, from `epub`, `azw3`, `mobi`, `pdf`, `html`, at most five and none twice. Used for locked works: EPUB when it lists EPUB, HTML when it lists HTML and not EPUB |
| `works` | At most 100 of `{workId, reason, have?, pace?}`. `workId` is the AO3 work id, decimal, no leading zero. `reason` is `"locked"` or `"refused"`. `have` is the `updated_at` of the copy the app holds, or null. `pace` is `"reader"` or `"check"` (the default) |
| `stoppedUntil`, `stopReason` | AO3's stop on this device, in ms since 1970, with one of `challenge`, `forbidden`, `slow_down`, `wrong_host`, `format_off`. The extension reads nothing from AO3 until it's over, at most a day |

### Transfer

`partBytes` is 262,144 (256 KiB), and `partCount` is `ceil(byteLength / partBytes)`, at least 1. A part's base64 is at most 349,528 characters, so every message stays under the handler's 512 KiB limit. `sha256` is the lowercase hex SHA-256 of the whole file. `format` is `epub` or `html`. `byteLength` is at most 50 MiB for EPUB and 32 MiB for HTML. `transferId` is a lowercase UUID. `fileName` is `Trace/<Fandom>/<Title> – <Author> (<work id>).<format>`.

BEGIN answers `nextIndex: 0` for a new transfer, or the count of parts already held, so the extension carries on from there. PART is sent in order from `nextIndex`, and the handler answers the next index it needs. END checks the byte count and SHA-256 and answers `saved: true`, or `checksum_mismatch` and discards the transfer. A repeated message is answered the same way, and a repeated BEGIN that differs is `conflict`. ABORT discards the parts.

The extension gives up a transfer when no new part is acknowledged for 15 minutes, and tries a file three times in all before reporting it skipped. The app keeps a received file only if its `updatedAt` is newer than the copy it holds, comparing locked versions only with locked versions.

### Skipped

| Code | Meaning |
| --- | --- |
| `locked` | Locked, and the app's `locked` is `false`: nothing more was asked. |
| `needs_sign_in` | Locked, and its Chapter Index did not show the reader signed in. |
| `gone` | AO3 answered 404 or 410. |
| `no_download` | The page has no Download link the extension can use, AO3 sent the download back to the work, or a locked work's file request ended on AO3's sign-in page. A Download menu that has links but neither EPUB nor HTML is not a skip: AO3 is not offering the format for any work, and the queue stops with `format_off` (six hours, then one public work's page is looked at). |
| `not_a_file` | AO3 answered with something that is not the file (for HTML, not AO3's download of that work). |
| `too_large` | Over 50 MiB (EPUB) or 32 MiB (HTML). |
| `http_error` | Any other answer from AO3. |
| `save_failed` | The file could not be handed to the app. |
| `failed` | The request failed three times. |

### AO3 subscriptions

"Also copy stories I subscribe to on AO3", under Which stories in Keep a Copy, is the reader's choice in the Trace app: it adds the Library stories they subscribe to on AO3 to what Keep a Copy copies. Safari reads the subscriptions only while the app says yes.

- **When.** With each queue the app sends with `enabled: true`, the extension sends `KEEP_COPY_AO3_SUBSCRIPTIONS`.
  - The answer's `read` is `true` only while the app's `AO3SubscriptionsReading.json` says `{"read": true}`.
  - With `read: false`, a read under way ends, and anything held from one goes.
  - While a read is under way, it is asked again before each page. A no, or no answer, ends the read there.
  - An app without this message answers `unknown_message_type`, and nothing is read.
- **What it reads.** A read is due a day after the last whole one, or an hour after one cut short. It reads `/users/<name>/subscriptions?type=works`, every page, signed in, in the reader's own AO3 tab.
  - `<name>` is the reader AO3 greets in that tab's header. A private tab is never used for it.
  - Each page takes a turn at AO3 (LOCK and UNLOCK) and keeps Keep a Copy's reader pace, the same as the History import's.
  - Only work ids are kept.
  - A read that doesn't reach the last page is never handed over: AO3 busy or refusing, signed out, a page that isn't the Subscriptions page three times, or more than 50,000 works.
- **Handing it over.** `KEEP_COPY_AO3_SUBSCRIPTIONS_READ` carries a whole read in parts of at most 20,000 ids, from `part` 0 to `parts - 1` (at most 3).
  - `readAt` is when the first page was asked, as an ISO 8601 instant. Every part carries the same `readAt` and `parts`.
  - The handler holds the parts in `AO3Subscriptions-parts.json`. With the last part, it writes `AO3Subscriptions.json`, `{"readAt", "workIds"}`, each id once, for the app to send to Trace.
  - A part out of turn is `out_of_order`, and the handler drops what it held; the extension sends the read again from part 0 with the next queue.
  - `off` means the reader said no meanwhile, or the read began before the app's latest yes (its `since`): the extension drops the read.
  - `invalid_request` drops the read. Any other answer, or none, keeps it for the next queue.

### Where files go

`Shared (Extension)/SafariWebExtensionHandler.swift` passes the eight queue and transfer messages to `TraceKeepACopyMailbox.swift`, and the two AO3 subscriptions messages to `TraceKeepACopySubscriptionsInbox.swift`. Everything is in the app group `group.com.tracefiction.trace`, folder `KeepACopy/`, and every mailbox change is made under one `flock` on `mailbox.lock`. The subscriptions files are each written whole, in one atomic write.

| Path | Written by | What |
| --- | --- | --- |
| `ExtensionQueue.json` | app | `enabled`, `locked`, `offered`, `works`, the app's stop |
| `Stop.json` | both | the one AO3 stop; the later one wins |
| `Transfers/<transferId>/` | handler | `transfer.json` and the file so far, appended part by part |
| `Completed.json` | handler | transfers answered `saved: true` (a week) |
| `Received/<workId>-<updatedAt>.<format>` | handler | whole files for the app, `.epub` or `.html`; both may be there for one work |
| `Skipped/` | handler | `KEEP_COPY_SKIPPED`, one file per report |
| `AO3Lease.json` | both | who may ask AO3 now, and until when; kept when Keep a Copy is switched off, until it ends |
| `AO3SubscriptionsReading.json` | app | `{"read": true, "since"}` while the reader has turned on Also copy stories I subscribe to on AO3; `since` (ISO 8601) is when they did |
| `AO3Subscriptions-parts.json` | handler | a read's parts until its last arrives |
| `AO3Subscriptions.json` | handler | the last whole read, for the app (`TraceKeepACopySubscriptionsInbox.swift`) |

A transfer with no message for 30 minutes is discarded.
