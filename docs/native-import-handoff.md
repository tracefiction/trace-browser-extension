# Handing a Library import to the Trace app

On iPhone and iPad, the popup's Import can hand what it read to the Trace app instead of Trace's website. This needs a paired build: the background built with `TRACE_NATIVE_IMPORT_CONTRACT=trace-native-library-import-v1` and an exact HTTPS `TRACE_API_BASE`, and the iOS extension compiled with `TRACE_NATIVE_IMPORT_HANDOFF`, with `TraceNativeImportContract` and `TraceNativeImportAPIOrigin` in its Info.plist matching those values. Without it the handler answers `unsupported`. On a computer, Import uses Trace's website as before.

## Messages

Only the popup's Import starts this, and it sends PREPARE before it reads anything from the page. All messages use `protocolVersion: 1` and canonical lowercase UUID identifiers.

| Message type | Exact additional fields | Success state |
| --- | --- | --- |
| `TRACE_IOS_IMPORT_PREPARE` | `requestID`, `requestIssuedAtMs`, `accountID`, `accountEpoch`, `apiOrigin` | `prepared`, `handoffID`, `expiresAtMs`, `maximumPayloadBytes:524288`, `maximumItems:250` |
| `TRACE_IOS_IMPORT_STAGE` | `requestID`, `handoffID`, `payloadBase64` | `ready_to_open`, same `handoffID` and `expiresAtMs` |
| `TRACE_IOS_IMPORT_CANCEL` | `requestID`, `handoffID` | `cancelled` |

STAGE carries standard Base64 of UTF-8 JSON `{s,at,items}`: at most 512 KiB and 1 to 250 items, each an HTTPS AO3 or FFN work URL that matches the source. The whole message can be at most 704 KiB. PREPARE and STAGE are each tried at most twice, for at most 2.5 seconds each, with the same IDs and bytes. If reading the page fails or the sign-in changes, the extension cancels its reservation.

After a valid STAGE answer, the popup shows an `Open in Trace` link. A fresh tap opens:

```
traceauth://open?destination=library-import&handoff=<canonical-lowercase-UUID>
```

`ready_to_open` means the import is waiting for the app. The reader reviews it there and confirms before anything is added to the Library.

## Where it's kept

The handler keeps one prepared or staged import in `TraceNativeImportInboxV1.json`, in the `group.com.tracefiction.trace` app group container, with complete file protection. It expires after ten minutes, and the app can take it only once. A retry with different bytes conflicts. The app refuses an import for another account or sign-in.

## Open story tabs

`TRACE_IMPORT_OPEN_TABS` is a popup command that hands over the story tabs open in Safari, using the same messages and checks. It reads at most 250 non-private story tabs, the active tab first, with at most four reads at once, two seconds for each tab and fifteen seconds in all. Each tab gives only its rendered title, author and counts.

The payload is `{s:"tabs",at,items,scan,unreadableTabs}`. Each item has `src` (`ao3` or `ffn`), canonical `u`, `ctx:"tab"`, rendered `t` and optional details, with `chu` as the open chapter reference for review. `scan` holds integer `considered`, `unreadable`, `duplicates` and `limited` counts. Considered equals items plus unreadable plus duplicates, and is at most 250. `unreadableTabs` holds one `{u,t}` per unreadable tab, in scan order: the tab title (up to 512 UTF-16 units) and the story URL (up to 2048 units) without its query string or fragment. When it's sent, its length must equal `unreadable`.
