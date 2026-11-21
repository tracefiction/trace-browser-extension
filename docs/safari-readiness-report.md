# Safari readiness report

On iPhone and iPad, the Safari extension tells the Trace app whether Trace in Safari is ready to save by itself. The report goes over native messaging and stays on the device. It isn't sent to a server, and it holds only the fields below.

## What it reports

Each of four things is `positive`, `blocker` (known to be in the way) or `unknown`, with a reason and the time it was read.

| Component | `positive` | `blocker` | `unknown` |
| --- | --- | --- | --- |
| `websiteAccess` | `allowed`: every story site read as allowed just now | `not_allowed`, `partly_allowed`: read as incomplete twice, two seconds apart, with Safari listing what is allowed both times. `not_allowed_since_update`: as `not_allowed`, for a reader whose setup record holds a grant made to an earlier version of Trace (an earlier generation of page scripts) and none made to this one since | `unreadable`: Safari did not answer. `unconfirmed`: read as incomplete without those two agreeing readings |
| `scriptRegistration` | `registered`: every page script present, registered by this build's generation. `declared`: a build that declares its page scripts in its manifest | `not_registered`: a registration that has finished found them not in, or two readings two seconds apart both found them absent with no registration under way. `registration_failed`: the story sites are allowed and a registration that has finished failed | `pending`: a registration is under way, or has not finished in six seconds. `unconfirmed`: read as absent without that confirmation. `unreadable` |
| `account` | `connected`: the extension is using the provider the app issued, and Trace's service accepted it when the extension took it up. It is not checked with the service again for each report | `no_account`, `reconnect_required` (the service has since refused it) | `pending`, `unreachable`, `changed` (the account changed while the report was read), `mismatch` (the account in use is not the one the app's cycle is for) |
| `automaticSaving` | `on`: read as on, or absent after a successful read | `off` | `unreadable` |

The result is `ready` when all four are positive, read in one cycle under one account session. It's `not_ready` when at least one is a blocker, and every blocker stays on the report. Anything else is `unknown`, and so is a report whose account is `changed`. `ready` says what held when it was read. It doesn't say the next save will work.

A reason is a short lowercase token. Act on `answer`, and treat a reason you don't recognise as detail.

## Messages

The app opens a cycle before it sends the reader to Safari. The extension asks for it with PREPARE, reads the four things, and sends REPORT.

`TRACE_IOS_SAFARI_READINESS_PREPARE`

```json
{ "type": "TRACE_IOS_SAFARI_READINESS_PREPARE", "apiOrigin": "https://api.tracefiction.com" }
```

Reply: `{ "ok": true, "provider": { "sessionID": "…", "recordDigest": "…" }, "cycle": { "id": "…", "accountID": "…" } }`.
`cycle` is absent when none is open. With no provider the reply is `{ "ok": false }`, and the extension sends nothing.

`TRACE_IOS_SAFARI_READINESS_REPORT`, version 1. A complete example is [`test/fixtures/safari-readiness-report-v1.json`](../test/fixtures/safari-readiness-report-v1.json).

| Field | Meaning |
| --- | --- |
| `version` | `1` |
| `apiOrigin` | The extension's API origin. Must be the handler's paired origin |
| `provider` | The binding from the prepare reply, unchanged |
| `cycleID` | The cycle from the prepare reply. Absent when none was open |
| `accountID` | Present only when `account` is `positive` |
| `observedAt` | When the report was made, in milliseconds since 1970 |
| `result` | `ready`, `not_ready` or `unknown` |
| `components` | `websiteAccess`, `scriptRegistration`, `account`, `automaticSaving`, each `{ answer, reason, observedAt }` |

The handler stores the report in the shared app group container under `traceSafariReadinessReportV1`. It keeps it only if the provider and API origin are still the paired ones, the result follows from the components, no time is in the future, and the cycle is the one open now. If the app has opened another cycle since, it replies `{ "ok": false, "error": "stale_cycle" }` and the extension reads again.

The extension sends a report when Trace's popup opens, when Safari reports website access added or removed, after an update for a reader whose grant was to an earlier version, when the page scripts are registered, removed or fail to register, when the automatic-saving setting or the account session changes, and about once a day.

## The save confirmation's `mode`

`TRACE_IOS_SAVE_CONFIRMED` may carry `mode`: `bounded_manual` (the reader opened Trace on the story before the story sites were allowed) or `normal_automatic` (the sites were allowed and the page scripts registered). It's absent when the background established neither.
