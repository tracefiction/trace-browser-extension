import Foundation

private func require(_ condition: @autoclosure () -> Bool, _ message: String, line: Int = #line) {
    guard condition() else { fatalError("line \(line): \(message)") }
}

@main struct TraceKeepACopyHandlerTests {
    static func main() {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("keep-a-copy-handler-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let box = TraceKeepACopyMailbox(folder: folder)
        box.publish(.init(enabled: true, works: [.init(workId: "99800005", reason: "locked", have: nil, pace: "reader")]))
        let one = UUID(), two = UUID()
        func send(_ type: String, _ fields: [String: Any] = [:], profile: UUID? = one) -> [String: Any]? {
            SafariWebExtensionHandler.keepACopyResponse(fields.merging(["type": type, "protocolVersion": 2]) { $1 },
                                                        type: type, profileID: profile, mailbox: box)
        }
        let id = UUID().uuidString.lowercased()
        let fields: [String: [String: Any]] = [
            "KEEP_COPY_QUEUE_GET": ["waiting": 0],
            "KEEP_COPY_AO3_LOCK": ["seconds": 60],
            "KEEP_COPY_AO3_UNLOCK": [:],
            "KEEP_COPY_BEGIN": ["transferId": id, "workId": "99800005", "updatedAt": "1", "format": "epub", "byteLength": 10,
                                "sha256": String(repeating: "a", count: 64), "partBytes": 262_144, "partCount": 1],
            "KEEP_COPY_PART": ["transferId": id, "index": 0, "base64": Data(count: 10).base64EncodedString()],
            "KEEP_COPY_END": ["transferId": id],
            "KEEP_COPY_ABORT": ["transferId": id, "reason": "tab_lost"],
            "KEEP_COPY_SKIPPED": ["workId": "99800005", "code": "gone"],
            "KEEP_COPY_SIGNED_IN": ["signedIn": true, "at": TraceKeepACopyMailbox.ms(Date())],
        ]
        require(Set(fields.keys) == TraceKeepACopyMailbox.messageTypes, "every Keep a Copy type is covered here")
        for type in TraceKeepACopyMailbox.messageTypes {
            let answer = send(type, fields[type] ?? [:])
            require(answer != nil, "\(type) is routed")
            require(answer?["error"] as? String != "unknown_message_type" && answer?["error"] as? String != "unsupported"
                    && answer?["error"] as? String != "invalid_request", "\(type) is answered as itself: \(String(describing: answer))")
        }
        require(send("TRACE_IOS_IMPORT_PREPARE") == nil, "other types keep their own routes")
        let subscriptions = TraceKeepACopySubscriptionsInbox(folder: folder)
        for type in TraceKeepACopySubscriptionsInbox.messageTypes {
            require(SafariWebExtensionHandler.keepACopyResponse(["type": type, "protocolVersion": 2], type: type, profileID: one, mailbox: box) == nil,
                    "\(type) isn't the mailbox's")
            let answer = SafariWebExtensionHandler.subscriptionsResponse(["type": type, "protocolVersion": 2], type: type, inbox: subscriptions)
            require(answer?["error"] as? String != "unknown_message_type" && answer?["error"] as? String != "unsupported",
                    "\(type) is answered as itself: \(String(describing: answer))")
        }
        require(SafariWebExtensionHandler.subscriptionsResponse(["type": "KEEP_COPY_QUEUE_GET"], type: "KEEP_COPY_QUEUE_GET", inbox: subscriptions) == nil,
                "the mailbox's types stay its own")
        let first = send("KEEP_COPY_AO3_LOCK", ["seconds": 60], profile: one)
        require(first?["granted"] as? Bool == true && (first?["lease"] as? NSNumber).map { $0.int64Value > TraceKeepACopyMailbox.ms(Date()) } == true,
                "profile one has AO3, with its lease")
        _ = send("KEEP_COPY_AO3_UNLOCK", ["lease": 1], profile: one)
        require(send("KEEP_COPY_AO3_LOCK", ["seconds": 60], profile: two)?["granted"] as? Bool == false, "an unlock of another lease frees nothing")
        require(send("KEEP_COPY_AO3_LOCK", ["seconds": 60], profile: two)?["granted"] as? Bool == false, "profile two waits")
        _ = send("KEEP_COPY_AO3_UNLOCK", profile: two)
        require(send("KEEP_COPY_AO3_LOCK", ["seconds": 60], profile: two)?["granted"] as? Bool == false, "and can't free one's lease")
        _ = send("KEEP_COPY_AO3_UNLOCK", profile: one)
        let after = send("KEEP_COPY_AO3_LOCK", ["seconds": 60], profile: two)
        let gapEnds = (after?["until"] as? NSNumber)?.int64Value ?? 0
        require(after?["granted"] as? Bool == false && gapEnds > TraceKeepACopyMailbox.ms(Date())
                && gapEnds <= TraceKeepACopyMailbox.ms(Date()) + Int64(TraceKeepACopyMailbox.ao3GapSeconds * 1_000), "6 s gap after one")
        print("Keep a Copy handler tests passed")
    }
}
