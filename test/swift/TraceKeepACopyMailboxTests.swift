import CryptoKit
import Foundation

private func require(_ condition: @autoclosure () -> Bool, _ message: String, line: Int = #line) {
    guard condition() else { fatalError("line \(line): \(message)") }
}

private func epub(_ size: Int = 4_096) -> Data {
    var data = Data([0x50, 0x4B, 0x03, 0x04]) + Data(count: 26)
    data += Data("mimetype".utf8) + Data("application/epub+zip".utf8)
    return data + Data(count: max(0, size - data.count))
}

@main struct TraceKeepACopyMailboxTests {
    static func main() {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("keep-a-copy-mailbox-\(UUID().uuidString)")
        try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        mailbox(folder)
        print("Keep a Copy mailbox tests passed")
    }

    static func mailbox(_ folder: URL) {
        let box = TraceKeepACopyMailbox(folder: folder.appendingPathComponent("mailbox-\(UUID().uuidString)"))
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        func send(_ type: String, _ fields: [String: Any]) -> [String: Any] {
            box.handle(fields.merging(["type": type, "protocolVersion": 2]) { $1 }, now: now)
        }
        let none = send("KEEP_COPY_QUEUE_GET", ["waiting": 0, "stopped": NSNull()])
        require(none["ok"] as? Bool == true && none["enabled"] as? Bool == false && (none["works"] as? [Any])?.isEmpty == true,
                "before the app writes a list: off, with ok")
        box.publish(.init(enabled: true, works: [.init(workId: "99800005", reason: "locked", have: nil, pace: "reader")],
                          stoppedUntil: TraceKeepACopyMailbox.ms(now) + 60_000, stopReason: "challenge"))
        let queue = send("KEEP_COPY_QUEUE_GET", ["waiting": 1, "stopped": ["code": "forbidden", "until": TraceKeepACopyMailbox.ms(now) + 120_000]])
        require(((queue["works"] as? [[String: Any]])?.first?["workId"] as? String) == "99800005" && queue["ok"] as? Bool == true, "the list")
        require(queue["stoppedUntil"] as? Int64 == TraceKeepACopyMailbox.ms(now) + 120_000 && queue["stopReason"] as? String == "forbidden",
                "the later of the two stops is the one both keep")
        require(box.sharedStop(now: now)?.reason == "forbidden", "the extension's stop is shared with the app")
        require(queue["locked"] as? Bool == false && queue["offered"] == nil, "locked off, offer unknown")
        box.publish(.init(enabled: true, works: [.init(workId: "99800005", reason: "locked", have: nil, pace: "reader")], locked: true, offered: ["html"]))
        let told = send("KEEP_COPY_QUEUE_GET", ["waiting": 1])
        require(told["locked"] as? Bool == true && told["offered"] as? [String] == ["html"], "the app's setting and AO3's offer")
        box.publish(.init(enabled: true, works: [], offered: ["html", "exe", "html", "pdf"]))
        require(send("KEEP_COPY_QUEUE_GET", ["waiting": 0])["offered"] as? [String] == ["html", "pdf"], "only AO3's formats, each once")
        box.publish(.init(enabled: true, works: [.init(workId: "99800005", reason: "locked", have: nil, pace: "reader")]))
        var bytes = epub(TraceKeepACopyMailbox.partBytes + 1_000)
        let sha = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let id = UUID().uuidString.lowercased()
        let begin: [String: Any] = ["transferId": id, "workId": "99800005", "updatedAt": "12", "format": "epub", "byteLength": bytes.count,
                                    "sha256": sha, "fileName": "AO3/F/T – A (99800005).epub", "partBytes": TraceKeepACopyMailbox.partBytes, "partCount": 2]
        var unlisted = begin; unlisted["workId"] = "99800006"; unlisted["transferId"] = UUID().uuidString.lowercased()
        require(send("KEEP_COPY_BEGIN", unlisted)["error"] as? String == "not_listed", "only a listed work")
        require(send("KEEP_COPY_BEGIN", begin)["nextIndex"] as? Int == 0, "a new transfer")
        let first = bytes.prefix(TraceKeepACopyMailbox.partBytes).base64EncodedString()
        let second = bytes.suffix(1_000).base64EncodedString()
        require(send("KEEP_COPY_PART", ["transferId": id, "index": 1, "base64": second])["nextIndex"] as? Int == 0, "a gap asks again")
        require(send("KEEP_COPY_PART", ["transferId": id, "index": 0, "base64": first])["nextIndex"] as? Int == 1, "part 0")
        require(send("KEEP_COPY_PART", ["transferId": id, "index": 0, "base64": first])["nextIndex"] as? Int == 1, "a repeat isn't stored twice")
        require(send("KEEP_COPY_BEGIN", begin)["nextIndex"] as? Int == 1, "a repeated BEGIN resumes")
        require(send("KEEP_COPY_END", ["transferId": id])["error"] as? String == "incomplete", "not yet whole")
        require(send("KEEP_COPY_PART", ["transferId": id, "index": 1, "base64": second])["nextIndex"] as? Int == 2, "part 1")
        require(send("KEEP_COPY_END", ["transferId": id])["saved"] as? Bool == true, "saved")
        for (type, fields) in [("KEEP_COPY_END", ["transferId": id]), ("KEEP_COPY_BEGIN", begin),
                               ("KEEP_COPY_PART", ["transferId": id, "index": 0, "base64": first] as [String: Any])] {
            require(send(type, fields)["saved"] as? Bool == true, "any repeat of a completed transfer: saved (\(type))")
        }
        let delivered = box.received()
        require(delivered.map { "\($0.workID)-\($0.updatedAt)" } == ["99800005-12"] && (try? Data(contentsOf: delivered[0].file)) == bytes,
                "the whole file, byte for byte")
        let page = Data("<html><body><div id=\"preface\"></div><div id=\"chapters\"></div></body></html>\n".utf8)
        let html = UUID().uuidString.lowercased()
        var htmlBegin = begin; htmlBegin["transferId"] = html; htmlBegin["updatedAt"] = "13"; htmlBegin["format"] = "html"
        htmlBegin["byteLength"] = page.count; htmlBegin["partCount"] = 1; htmlBegin["fileName"] = "AO3/F/T – A (99800005).html"
        htmlBegin["sha256"] = SHA256.hash(data: page).map { String(format: "%02x", $0) }.joined()
        require(send("KEEP_COPY_BEGIN", htmlBegin)["nextIndex"] as? Int == 0, "an HTML transfer")
        var otherFormat = htmlBegin; otherFormat["format"] = "epub"
        require(send("KEEP_COPY_BEGIN", otherFormat)["error"] as? String == "conflict", "the same transfer in another format")
        require(send("KEEP_COPY_PART", ["transferId": html, "index": 0, "base64": page.base64EncodedString()])["nextIndex"] as? Int == 1, "its part")
        let held = (try? FileManager.default.contentsOfDirectory(atPath: box.folder.appendingPathComponent("Transfers/\(html)").path))?.sorted()
        require(held == ["file", "transfer.json"], "a file on its way is named by no format: \(held ?? [])")
        require(send("KEEP_COPY_END", ["transferId": html])["saved"] as? Bool == true, "saved")
        let both = box.received()
        require(both.map { "\($0.workID)-\($0.updatedAt).\($0.format)" } == ["99800005-12.epub", "99800005-13.html"]
                && both[1].file.lastPathComponent == "99800005-13.html" && (try? Data(contentsOf: both[1].file)) == page, "named by its format")
        try? FileManager.default.removeItem(at: both[1].file)
        for (format, length) in [("pdf", 4_096), ("", 4_096), ("html", 32 * 1_024 * 1_024 + 1)] {
            var refused = htmlBegin; refused["transferId"] = UUID().uuidString.lowercased(); refused["format"] = format
            refused["byteLength"] = length; refused["partCount"] = TraceKeepACopyMailbox.partCount(length)
            require(send("KEEP_COPY_BEGIN", refused)["error"] as? String == "invalid_request", "refused: \(format) \(length)")
        }
        var bigEpub = begin; bigEpub["transferId"] = UUID().uuidString.lowercased(); bigEpub["byteLength"] = 32 * 1_024 * 1_024 + 1
        bigEpub["partCount"] = TraceKeepACopyMailbox.partCount(32 * 1_024 * 1_024 + 1)
        require(send("KEEP_COPY_BEGIN", bigEpub)["nextIndex"] as? Int == 0, "an EPUB keeps its 50 MiB")
        _ = send("KEEP_COPY_ABORT", ["transferId": bigEpub["transferId"]!, "reason": "test"])
        try! Data().write(to: box.folder.appendingPathComponent("Received/99800005-14.pdf"))
        require(box.received().map(\.format) == ["epub"] && !FileManager.default.fileExists(atPath: box.folder.appendingPathComponent("Received/99800005-14.pdf").path),
                "only EPUB and HTML are delivered")
        let bad = UUID().uuidString.lowercased()
        var wrong = begin; wrong["transferId"] = bad; wrong["sha256"] = String(repeating: "0", count: 64)
        _ = send("KEEP_COPY_BEGIN", wrong)
        _ = send("KEEP_COPY_PART", ["transferId": bad, "index": 0, "base64": first])
        _ = send("KEEP_COPY_PART", ["transferId": bad, "index": 1, "base64": second])
        require(send("KEEP_COPY_END", ["transferId": bad])["error"] as? String == "checksum_mismatch", "a mismatch")
        require(send("KEEP_COPY_PART", ["transferId": bad, "index": 0, "base64": first])["error"] as? String == "unknown_transfer", "and gone")
        let aborted = UUID().uuidString.lowercased()
        var third = begin; third["transferId"] = aborted
        _ = send("KEEP_COPY_BEGIN", third)
        require(send("KEEP_COPY_ABORT", ["transferId": aborted, "reason": "tab_lost"])["ok"] as? Bool == true, "aborted")
        require(send("KEEP_COPY_PART", ["transferId": aborted, "index": 0, "base64": first])["error"] as? String == "unknown_transfer", "parts gone")
        bytes = Data(count: 600_000)
        require(send("KEEP_COPY_PART", ["transferId": aborted, "index": 0, "base64": bytes.base64EncodedString()])["error"] as? String == "too_large",
                "over the 512 KiB inbox")
        require(send("KEEP_COPY_END", ["transferId": id, "extra": 1])["error"] as? String == "invalid_request", "unknown fields")
        require(box.handle(["type": "KEEP_COPY_END", "protocolVersion": 1, "transferId": id], now: now)["error"] as? String == "unsupported", "v1")
        require(box.handle(["type": "KEEP_COPY_END", "protocolVersion": 3, "transferId": id], now: now)["error"] as? String == "unsupported", "v3")
        let stale = UUID().uuidString.lowercased()
        var fourth = begin; fourth["transferId"] = stale
        _ = send("KEEP_COPY_BEGIN", fourth)
        _ = box.handle(["type": "KEEP_COPY_QUEUE_GET", "protocolVersion": 2, "waiting": 0], now: now.addingTimeInterval(31 * 60))
        require(send("KEEP_COPY_PART", ["transferId": stale, "index": 0, "base64": first])["error"] as? String == "unknown_transfer", "stale")
        require(send("KEEP_COPY_SKIPPED", ["workId": "99800005", "code": "gone"])["ok"] as? Bool == true
                && box.takeSkipped() == [.init(workId: "99800005", code: "gone")] && box.takeSkipped().isEmpty, "skips, taken once")
        require(box.takeAO3(holder: "app", seconds: 30, now: now) == nil, "the app takes AO3")
        let denied = send("KEEP_COPY_AO3_LOCK", ["seconds": 60])
        require(denied["ok"] as? Bool == true && denied["granted"] as? Bool == false, "the extension waits for it")
        box.releaseAO3(holder: "app")
        require(send("KEEP_COPY_AO3_LOCK", ["seconds": 60])["granted"] as? Bool == true, "then has it")
        require(box.takeAO3(holder: "app", seconds: 30, now: now) != nil, "and the app waits")
        _ = send("KEEP_COPY_AO3_UNLOCK", [:])
        require(box.takeAO3(holder: "app", seconds: 30, now: now.addingTimeInterval(1)) == nil, "until it gives it back")
        box.releaseAO3(holder: "app")
        require(box.takeAO3(holder: "app", seconds: 30, now: now) == nil && box.takeAO3(holder: "app", seconds: 30, now: now) == nil, "the same side again")
        box.releaseAO3(holder: "app")
        require(box.handle(["type": "KEEP_COPY_AO3_LOCK", "protocolVersion": 2, "seconds": 60], now: now, holder: "extension:A")["granted"] as? Bool == true,
                "profile A has AO3")
        require(box.handle(["type": "KEEP_COPY_AO3_LOCK", "protocolVersion": 2, "seconds": 60], now: now, holder: "extension:B")["granted"] as? Bool == false,
                "profile B waits")
        _ = box.handle(["type": "KEEP_COPY_AO3_UNLOCK", "protocolVersion": 2], now: now, holder: "extension:B")
        require(box.takeAO3(holder: "app", seconds: 30, now: now) != nil, "B's unlock never frees A's lease")
        _ = box.handle(["type": "KEEP_COPY_AO3_UNLOCK", "protocolVersion": 2], now: now, holder: "extension:A")
        require(box.takeAO3(holder: "extension:C", seconds: 30, now: now.addingTimeInterval(3_600)) == nil, "AO3 access dated in the future")
        require(box.takeAO3(holder: "app", seconds: 30, now: now) == nil, "is not held at all")
        box.releaseAO3(holder: "app")
        box.shareStop(.init(until: TraceKeepACopyMailbox.ms(now) + 9_999_999, reason: "save_failed"))
        require(box.sharedStop(now: now)?.reason == "forbidden", "a full disk is never AO3's stop")
        let formats = TraceKeepACopyMailbox(folder: folder.appendingPathComponent("mailbox-\(UUID().uuidString)"))
        formats.shareStop(.init(until: TraceKeepACopyMailbox.ms(now) + 6 * 3_600_000, reason: "format_off"))
        require(formats.sharedStop(now: now)?.reason == "format_off", "a format AO3 does not offer stops both")
        _ = send("KEEP_COPY_SKIPPED", ["workId": "99800007", "code": "gone"])
        _ = send("KEEP_COPY_SKIPPED", ["workId": "99800008", "code": "too_large"])
        _ = send("KEEP_COPY_SKIPPED", ["workId": "99800007", "code": "failed"])
        require(box.takeSkipped() == [.init(workId: "99800007", code: "failed"), .init(workId: "99800008", code: "too_large")], "every report, the latest per work")
        let young = box.folder.appendingPathComponent("Transfers/\(UUID().uuidString.lowercased())")
        try! FileManager.default.createDirectory(at: young, withIntermediateDirectories: true)
        _ = box.handle(["type": "KEEP_COPY_QUEUE_GET", "protocolVersion": 2, "waiting": 0])
        require(FileManager.default.fileExists(atPath: young.path), "a minute's grace")
        let open = UUID().uuidString.lowercased()
        var fifth = begin; fifth["transferId"] = open
        _ = send("KEEP_COPY_BEGIN", fifth)
        _ = send("KEEP_COPY_PART", ["transferId": open, "index": 0, "base64": first])
        _ = send("KEEP_COPY_PART", ["transferId": open, "index": 1, "base64": second])
        box.publish(.init(enabled: false, works: []))
        var sixth = begin; sixth["transferId"] = UUID().uuidString.lowercased()
        require(send("KEEP_COPY_BEGIN", sixth)["error"] as? String == "disabled", "BEGIN while off")
        require(send("KEEP_COPY_PART", ["transferId": open, "index": 1, "base64": second])["error"] as? String == "disabled", "PART while off")
        require(send("KEEP_COPY_END", ["transferId": open])["error"] as? String == "disabled", "END while off")
        require(send("KEEP_COPY_AO3_LOCK", ["seconds": 5])["error"] as? String == "disabled", "no AO3 while off")
        require(box.takeAO3(holder: "app", seconds: 5, now: now) != nil, "not even for the app")
        _ = send("KEEP_COPY_SKIPPED", ["workId": "99800009", "code": "gone"])
        _ = send("KEEP_COPY_QUEUE_GET", ["waiting": 0, "stopped": ["code": "challenge", "until": TraceKeepACopyMailbox.ms(now) + 99_000_000]])
        require(box.takeSkipped().isEmpty && box.sharedStop(now: now)?.until != TraceKeepACopyMailbox.ms(now) + 99_000_000,
                "off: no skip and no stop is written")
        box.publish(.init(enabled: true, works: [.init(workId: "99800005", reason: "locked", have: nil, pace: "reader")]))
        require(send("KEEP_COPY_END", ["transferId": open])["error"] as? String == "unknown_transfer", "END while off discarded it")
        box.switchOff()
        let off = send("KEEP_COPY_QUEUE_GET", ["waiting": 0])
        require(off["enabled"] as? Bool == false && box.received().isEmpty && box.sharedStop(now: now) == nil, "off clears every hand-off")
    }

}
