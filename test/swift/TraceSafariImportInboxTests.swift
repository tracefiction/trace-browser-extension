import Foundation

@main
struct TraceSafariImportInboxTests {
    static let now = Date(timeIntervalSince1970: 1_800_000_000)
    static let origin = "https://development.example.test"
    static let profile = UUID(uuidString: "00000000-0000-4000-8000-000000000011")!
    static let session = TraceSafariProviderCodec.deviceSession(
        sessionId: "00000000-0000-4000-8000-000000000022",
        credential: "trd_v1_" + String(repeating: "A", count: 43), expiresAt: "2030-01-01T00:00:00Z")!
    static let binding = TraceSafariProviderCodec.importBinding(session: session, now: now)!
    static let expected = TraceSafariImportInbox.Expectation(accountID: "sample-account", accountEpoch: 4,
        apiOrigin: origin, profileID: profile, providerBinding: binding)
    static var assertions = 0
    static func check(_ value: Bool, _ message: String) {
        assertions += 1
        if !value { fatalError("Import inbox test failed: " + message) }
    }
    static func prepare(_ id: String = UUID().uuidString.lowercased()) -> [String: Any] {
        ["type": "TRACE_IOS_IMPORT_PREPARE", "protocolVersion": 1, "requestID": id,
         "requestIssuedAtMs": Int64(now.timeIntervalSince1970 * 1_000),
         "accountID": "sample-account", "accountEpoch": 4, "apiOrigin": origin]
    }
    static func payload(_ note: String = "Sample café 📚") -> Data {
        try! JSONSerialization.data(withJSONObject: ["s": "ao3", "at": "sample",
            "items": [["src": "ao3", "u": "https://archiveofourown.org/works/99800123", "notes": note]]],
            options: [.sortedKeys])
    }
    static func main() throws {
        if CommandLine.arguments.count == 4, CommandLine.arguments[1] == "claim" {
            let inbox = TraceSafariImportInbox(containerURL: URL(fileURLWithPath: CommandLine.arguments[2]))
            do {
                _ = try inbox.claim(handoffID: CommandLine.arguments[3], expecting: expected, now: now, currentProviderBinding: { _ in binding })
                print("claimed")
            } catch TraceSafariImportInbox.Failure.replayed { print("replayed") }
              catch { print("failed") }
            return
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("trace-inbox-tests-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let inbox = TraceSafariImportInbox(containerURL: directory)
        func handle(_ message: [String: Any], _ supplied: TraceSafariProviderCodec.ImportBinding? = binding,
                    _ suppliedProfile: UUID? = profile, _ time: Date = now) -> [String: Any] {
            inbox.handle(message: message, profileID: suppliedProfile, currentProviderBinding: { _ in supplied },
                configuredAPIOrigin: origin, now: time)
        }
        func stage(_ request: [String: Any], _ ready: [String: Any], _ bytes: Data = payload()) -> [String: Any] {
            ["type": "TRACE_IOS_IMPORT_STAGE", "protocolVersion": 1, "requestID": request["requestID"]!,
                "handoffID": ready["handoffID"]!, "payloadBase64": bytes.base64EncodedString()]
        }
        func expectFailure(_ error: TraceSafariImportInbox.Failure, _ operation: () throws -> Void) {
            do { try operation(); check(false, "operation unexpectedly succeeded") }
            catch let observed as TraceSafariImportInbox.Failure { check(observed == error, "expected typed failure") }
            catch { check(false, "unexpected error") }
        }
        var request = prepare()
        let missing = handle(request, nil)["error"] as? String
        check(missing == "provider_unavailable", "missing provider: " + (missing ?? "none"))
        for (key, value) in [("protocolVersion", true as Any), ("accountEpoch", 1.5),
            ("accountEpoch", -1), ("requestID", UUID().uuidString.uppercased()),
            ("accountID", String(repeating: "a", count: 257)), ("apiOrigin", "https://other.example.test")] {
            var invalid = request; invalid[key] = value
            check(handle(invalid)["error"] as? String == "invalid_request", "invalid field " + key)
        }
        var extra = request; extra["credential"] = "not-accepted"
        check(handle(extra)["error"] as? String == "invalid_request", "an extra credential is refused")
        var old = request; old["requestIssuedAtMs"] = Int64(now.addingTimeInterval(-601).timeIntervalSince1970 * 1000)
        check(handle(old)["error"] as? String == "expired", "an old request is refused")
        let ready = handle(request)
        check(ready["state"] as? String == "prepared", "a slot is reserved")
        let handoff = ready["handoffID"] as! String
        check(handle(request)["handoffID"] as? String == handoff, "preparing twice gives the same slot")
        check(handle(prepare())["error"] as? String == "busy", "one slot only")
        check(try inbox.peek(handoffID: handoff, now: now) == nil, "prepared bytes can't be read")
        let body = stage(request, ready)
        check(handle(body, binding, nil)["error"] as? String == "provider_changed", "a missing profile is not a match")
        var crossSource = try JSONSerialization.jsonObject(with: payload()) as! [String: Any]
        crossSource["items"] = [["src": "ao3", "u": "https://www.fanfiction.net/s/99800123/1"]]
        check(handle(stage(request, ready, try JSONSerialization.data(withJSONObject: crossSource)))["error"] as? String == "invalid_request", "a URL from another site is refused")
        check(handle(stage(request, ready, payload(String(repeating: "a", count: 524_288))))["error"] as? String == "invalid_request", "an oversized payload is refused")
        var malformed = body; malformed["payloadBase64"] = payload().base64EncodedString() + "\n"
        check(handle(malformed)["error"] as? String == "invalid_request", "badly padded base64 is refused")
        check(handle(body)["state"] as? String == "ready_to_open", "the request is staged")
        check(handle(body)["state"] as? String == "ready_to_open", "the same bytes twice give the same result")
        check(handle(stage(request, ready, payload("changed")))["error"] as? String == "conflict", "a changed retry is refused")
        let pending = try inbox.peek(handoffID: handoff, now: now)
        check(pending?.providerBinding == binding && pending?.profileID == profile, "the app's bindings are kept")
        let wrongAccount = TraceSafariImportInbox.Expectation(accountID: "another-sample", accountEpoch: 4,
            apiOrigin: origin, profileID: profile, providerBinding: binding)
        expectFailure(.account_changed) { _ = try inbox.claim(handoffID: handoff, expecting: wrongAccount, now: now, currentProviderBinding: { _ in binding }) }
        check(try inbox.claim(handoffID: handoff, expecting: expected, now: now, currentProviderBinding: { _ in binding }) == payload(), "the same bytes come back once")
        expectFailure(.replayed) { _ = try inbox.claim(handoffID: handoff, expecting: expected, now: now, currentProviderBinding: { _ in binding }) }
        check(handle(body)["error"] as? String == "replayed", "a claimed stage can't be reused")
        check(handle(request)["error"] as? String == "replayed", "a claimed preparation can't be reused")
        let stored = try String(contentsOf: directory.appendingPathComponent("TraceNativeImportInboxV1.json"), encoding: .utf8)
        check(!stored.contains("payloadBase64") && !stored.contains("payloadSHA256") && !stored.contains("sample-account"), "claiming deletes the payload and account details")
        check(!stored.contains(session.credential), "the credential is not stored")
        check(try inbox.purge(handoffID: handoff, now: now) == false, "a cleared slot stays finished")
        request = prepare(); let rotationReady = handle(request)
        let other = TraceSafariProviderCodec.importBinding(session: .init(sessionId: session.sessionId,
            credential: "trd_v1_" + String(repeating: "B", count: 43), expiresAt: session.expiresAt), now: now)!
        check(other != binding, "a new credential in the same session changes the fingerprint")
        check(handle(stage(request, rotationReady), other)["error"] as? String == "provider_changed", "a rotated credential can't stage")
        check(handle(stage(request, rotationReady))["error"] as? String == "replayed", "a different provider ends the request")
        request = prepare(); let cancelReady = handle(request)
        let cancel: [String: Any] = ["type": "TRACE_IOS_IMPORT_CANCEL", "protocolVersion": 1,
            "requestID": request["requestID"]!, "handoffID": cancelReady["handoffID"]!]
        check(handle(cancel, nil)["state"] as? String == "cancelled", "cancel works after the provider is gone")
        check(handle(stage(request, cancelReady))["error"] as? String == "replayed", "cancel works once")
        request = prepare(); let expireReady = handle(request)
        check(handle(stage(request, expireReady), binding, profile, now.addingTimeInterval(601))["error"] as? String == "expired", "a reserved slot expires")
        check(handle(request, binding, profile, now.addingTimeInterval(601))["error"] as? String == "expired", "an expired request can't reserve again")
        request = prepare(); let raceReady = handle(request)
        check(handle(stage(request, raceReady))["ok"] as? Bool == true, "a request from two processes is staged")
        let children: [(Process, Pipe)] = (0..<2).map { _ in
            let process = Process(); let output = Pipe()
            process.executableURL = URL(fileURLWithPath: CommandLine.arguments[0])
            process.arguments = ["claim", directory.path, raceReady["handoffID"] as! String]
            process.standardOutput = output
            return (process, output)
        }
        for (process, _) in children { try process.run() }
        let outcomes = children.map { process, output in
            process.waitUntilExit()
            return String(data: output.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)!.trimmingCharacters(in: .whitespacesAndNewlines)
        }.sorted()
        check(outcomes == ["claimed", "replayed"], "two processes deliver the bytes once")
        var future = prepare()
        future["requestIssuedAtMs"] = Int64(now.addingTimeInterval(29).timeIntervalSince1970 * 1_000)
        let futureReady = handle(future)
        check(futureReady["ok"] as? Bool == true, "a small clock difference is fine")
        _ = try inbox.purge(handoffID: futureReady["handoffID"] as! String, now: now)
        check(handle(future, binding, profile, now.addingTimeInterval(601))["error"] as? String == "replayed", "a request dated ahead can't be reused after its slot expires")
        check(handle(future, binding, profile, now.addingTimeInterval(631))["error"] as? String == "expired", "an old request stays expired after cleanup")
        let maximum = payload(String(repeating: "a", count: 524_288 - payload("").count))
        check(maximum.count == 524_288, "largest payload fixture matches")
        request = prepare(); let maximumReady = handle(request)
        check(handle(stage(request, maximumReady, maximum))["state"] as? String == "ready_to_open", "a 512 KiB payload is staged locally")
        let maximumID = maximumReady["handoffID"] as! String
        expectFailure(.provider_changed) {
            _ = try inbox.claim(handoffID: maximumID, expecting: expected, now: now, currentProviderBinding: { _ in other })
        }
        expectFailure(.provider_unavailable) {
            _ = try inbox.claim(handoffID: maximumID, expecting: expected, now: now, currentProviderBinding: { _ in nil })
        }
        check(try inbox.claim(handoffID: maximumID, expecting: expected, now: now, currentProviderBinding: { _ in binding }) == maximum,
            "largest payload claimed after the provider check")
        request = prepare(); let purgedReady = handle(request)
        _ = handle(stage(request, purgedReady))
        let cleanupCutoff = now.addingTimeInterval(10)
        let invalidation = try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin, createdNoLaterThan: cleanupCutoff, now: now)
        _ = try inbox.purge(handoffID: invalidation!.handoffID, now: now)
        check(handle(request)["error"] as? String == "replayed", "a signed-out account is cleared and can't be reused")
        request = prepare(); let cleanupReady = handle(request)
        let captured = try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin, createdNoLaterThan: cleanupCutoff, now: now)
        check(captured?.handoffID == cleanupReady["handoffID"] as? String, "cleanup includes a prepared slot not yet opened")
        check(try inbox.captureCleanup(accountID: "another-sample", apiOrigin: origin, createdNoLaterThan: cleanupCutoff, now: now) == nil, "cleanup can't reach another account")
        check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: "https://other.example.test", createdNoLaterThan: cleanupCutoff, now: now) == nil, "cleanup needs the configured API origin")
        _ = handle(stage(request, cleanupReady))
        check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin, createdNoLaterThan: cleanupCutoff, now: now) == captured, "staging doesn't change what cleanup finds")
        let beforeRead = try Data(contentsOf: directory.appendingPathComponent("TraceNativeImportInboxV1.json"))
        check(try inbox.peek(handoffID: captured!.handoffID, now: now.addingTimeInterval(601)) == nil, "an expired payload can't be read")
        check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin, createdNoLaterThan: cleanupCutoff, now: now.addingTimeInterval(601)) == captured, "signing out can clear expired bytes")
        check(try Data(contentsOf: directory.appendingPathComponent("TraceNativeImportInboxV1.json")) == beforeRead, "peeking and cleanup leave the file alone")
        try Data("sample unreadable inbox".utf8).write(to: directory.appendingPathComponent("TraceNativeImportInboxV1.json"), options: .atomic)
        expectFailure(.storage_unavailable) {
            _ = try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin,
                createdNoLaterThan: cleanupCutoff, now: now.addingTimeInterval(20))
        }
        try beforeRead.write(to: directory.appendingPathComponent("TraceNativeImportInboxV1.json"), options: .atomic)
        check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin,
            createdNoLaterThan: cleanupCutoff, now: now.addingTimeInterval(20)) == captured,
            "cleanup still finds the first entry after storage recovers")
        check(try inbox.purge(handoffID: captured!.handoffID, now: now), "a captured cleanup clears once")
        let replacementRequest = prepare(); let replacementReady = handle(replacementRequest)
        check(replacementReady["ok"] as? Bool == true, "a replacement can reserve a slot")
        check(try inbox.purge(handoffID: captured!.handoffID, now: now) == false, "running the old cleanup again leaves the replacement")
        check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin, createdNoLaterThan: cleanupCutoff, now: now)?.handoffID == replacementReady["handoffID"] as? String, "a replacement for the same account is kept")
        _ = try inbox.purge(handoffID: replacementReady["handoffID"] as! String, now: now)
        for replacementBinding in [binding, other] {
            let laterRequest = prepare()
            let laterTime = now.addingTimeInterval(20)
            let laterReady = handle(laterRequest, replacementBinding, profile, laterTime)
            check(laterReady["state"] as? String == "prepared", "a later replacement for the account is prepared")
            check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin,
                createdNoLaterThan: cleanupCutoff, now: laterTime) == nil,
                "signing out leaves later preparations alone")
            check(handle(stage(laterRequest, laterReady), replacementBinding, profile, laterTime)["ok"] as? Bool == true,
                "a replacement left out of cleanup can still be staged")
            let laterBytes = try Data(contentsOf: directory.appendingPathComponent("TraceNativeImportInboxV1.json"))
            check(try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin,
                createdNoLaterThan: cleanupCutoff, now: now.addingTimeInterval(30)) == nil,
                "a replacement staged later stays out of the earlier cleanup")
            check(try Data(contentsOf: directory.appendingPathComponent("TraceNativeImportInboxV1.json")) == laterBytes,
                "a different cutoff keeps the replacement's bytes")
            let freshCapture = try inbox.captureCleanup(accountID: "sample-account", apiOrigin: origin,
                createdNoLaterThan: now.addingTimeInterval(30), now: now.addingTimeInterval(30))
            check(freshCapture?.handoffID == laterReady["handoffID"] as? String,
                "a later sign-out can clear its own replacement")
            _ = try inbox.purge(handoffID: freshCapture!.handoffID, now: now.addingTimeInterval(30))
        }
        let tabsRequest = prepare(); let tabsReady = handle(tabsRequest)
        let tabItems: [[String: Any]] = [
            ["src": "ao3", "u": "https://archiveofourown.org/works/99800123", "ctx": "tab", "t": "Sample AO3"],
            ["src": "ffn", "u": "https://www.fanfiction.net/s/99800456/", "ctx": "tab", "t": "Sample FFN"]]
        let tabs: [String: Any] = ["s": "tabs", "at": "sample", "items": tabItems,
            "scan": ["considered": 4, "unreadable": 1, "duplicates": 1, "limited": 0]]
        var badTabs = tabs; badTabs["scan"] = ["considered": true, "unreadable": 1, "duplicates": 1, "limited": 0]
        check(handle(stage(tabsRequest, tabsReady, try JSONSerialization.data(withJSONObject: badTabs)))["error"] as? String == "invalid_request", "tab counts can't be true or false")
        badTabs = tabs; badTabs["scan"] = ["considered": 2, "unreadable": 1, "duplicates": 1, "limited": 0]
        check(handle(stage(tabsRequest, tabsReady, try JSONSerialization.data(withJSONObject: badTabs)))["error"] as? String == "invalid_request", "tab counts add up to every tab")
        badTabs = tabs; badTabs["items"] = [["src": "ffn", "u": "https://archiveofourown.org/works/99800123", "ctx": "tab", "t": "Wrong archive"]]
        check(handle(stage(tabsRequest, tabsReady, try JSONSerialization.data(withJSONObject: badTabs)))["error"] as? String == "invalid_request", "mixed import still checks each item's source")
        let tabBytes = try JSONSerialization.data(withJSONObject: tabs)
        check(handle(stage(tabsRequest, tabsReady, tabBytes))["state"] as? String == "ready_to_open", "tabs from both sites can be staged")
        check(try inbox.claim(handoffID: tabsReady["handoffID"] as! String, expecting: expected, now: now, currentProviderBinding: { _ in binding }) == tabBytes,
              "a mixed import is used with its own binding")
        let failedRequest = prepare(); let failedReady = handle(failedRequest)
        let failed: [String: Any] = ["s": "tabs", "at": "sample", "items": [],
            "scan": ["considered": 1, "unreadable": 1, "duplicates": 0, "limited": 0],
            "unreadableTabs": [["u": "https://archiveofourown.org/collections/example/works/99800123/chapters/998000456", "t": "Sleeping story"]]]
        for reference in ["https://evil.test/works/99800123", "https://archiveofourown.org/works/99800123?token=secret", "javascript:alert(1)"] {
            var unsafe = failed; unsafe["unreadableTabs"] = [["u": reference, "t": "Unsafe"]]
            check(handle(stage(failedRequest, failedReady, try JSONSerialization.data(withJSONObject: unsafe)))["error"] as? String == "invalid_request", "unsafe failed-tab references are refused")
        }
        var mismatch = failed; mismatch["unreadableTabs"] = []
        check(handle(stage(failedRequest, failedReady, try JSONSerialization.data(withJSONObject: mismatch)))["error"] as? String == "invalid_request", "failed references match the failed tabs")
        let failedBytes = try JSONSerialization.data(withJSONObject: failed)
        check(handle(stage(failedRequest, failedReady, failedBytes))["state"] as? String == "ready_to_open", "recovery works with no readable stories")
        check(try inbox.claim(handoffID: failedReady["handoffID"] as! String, expecting: expected, now: now, currentProviderBinding: { _ in binding }) == failedBytes, "recovering only failures keeps the one-use binding")
        try? FileManager.default.removeItem(at: directory.appendingPathComponent("TraceNativeImportInboxV1.json"))
        for _ in 0..<64 {
            let next = prepare(); let accepted = handle(next)
            check(accepted["ok"] as? Bool == true, "the ledger takes a slot")
            _ = try inbox.purge(handoffID: accepted["handoffID"] as! String, now: now)
        }
        check(handle(prepare())["error"] as? String == "busy", "a full ledger refuses more")
        print("Import inbox tests: \(assertions) checks passed")
    }
}
