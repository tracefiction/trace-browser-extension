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
        signedIn(folder)
        subscriptions(folder)
        print("Keep a Copy mailbox tests passed")
    }

    static func signedIn(_ folder: URL) {
        let box = TraceKeepACopyMailbox(folder: folder.appendingPathComponent("mailbox-\(UUID().uuidString)"))
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let ms = TraceKeepACopyMailbox.ms(now)
        func send(_ fields: [String: Any], at date: Date = now) -> [String: Any] {
            box.handle(fields.merging(["type": "KEEP_COPY_SIGNED_IN", "protocolVersion": 2]) { $1 }, now: date)
        }
        require(box.signedIn() == nil, "nothing seen yet")
        for bad: [String: Any] in [["signedIn": true], ["at": ms], ["signedIn": true, "at": ms, "user": "x"], ["signedIn": 2, "at": ms],
                                   ["signedIn": "true", "at": ms], ["signedIn": true, "at": true], ["signedIn": true, "at": 1.5],
                                   ["signedIn": true, "at": 0], ["signedIn": true, "at": ms + 300_001]] {
            require(send(bad)["error"] as? String == "invalid_request", "refused: \(bad)")
        }
        require(box.signedIn() == nil, "nothing refused is kept")
        require(send(["signedIn": false, "at": ms - 9_000])["ok"] as? Bool == true, "signed out, with Keep a Copy off")
        require(box.signedIn() == .init(signedIn: false, at: ms - 9_000, firstSignedInAt: nil), "kept, never signed in")
        require(send(["signedIn": true, "at": ms - 5_000])["ok"] as? Bool == true, "signed in")
        require(box.signedIn() == .init(signedIn: true, at: ms - 5_000, firstSignedInAt: ms - 5_000), "first seen signed in")
        _ = send(["signedIn": false, "at": ms - 6_000])
        require(box.signedIn()?.at == ms - 5_000, "an older sighting is ignored")
        _ = send(["signedIn": false, "at": ms])
        require(box.signedIn() == .init(signedIn: false, at: ms, firstSignedInAt: ms - 5_000), "signing out keeps the first sighting")
        _ = send(["signedIn": true, "at": ms + 300_000])
        require(box.signedIn() == .init(signedIn: true, at: ms + 300_000, firstSignedInAt: ms - 5_000), "five minutes ahead is allowed")
        box.switchOff()
        require(box.signedIn()?.firstSignedInAt == ms - 5_000, "turning Keep a Copy off keeps it")
        box.forgetSignedIn()
        require(box.signedIn() == nil, "forgotten")
        _ = send(["signedIn": true, "at": ms + 1_000], at: now.addingTimeInterval(1))
        require(box.signedIn()?.firstSignedInAt == ms + 1_000, "seen again after forgetting")
        let ahead = now.addingTimeInterval(86_400)
        _ = send(["signedIn": true, "at": ms + 86_400_000], at: ahead)
        _ = send(["signedIn": false, "at": ms + 2_000], at: now.addingTimeInterval(2))
        require(box.signedIn() == .init(signedIn: false, at: ms + 2_000, firstSignedInAt: ms + 1_000), "a clock set back is believed")
        box.forgetSignedIn()
        _ = send(["signedIn": false, "at": ms + 5_000])
        _ = send(["signedIn": true, "at": ms + 4_000])
        require(box.signedIn() == .init(signedIn: false, at: ms + 5_000, firstSignedInAt: nil), "an older sign-in after a sign-out is dropped")
        box.forgetSignedIn()
        for json in [#"{"signedIn":true,"at":\#(ms)}"#, #"{"signedIn":true,"at":\#(ms).0}"#] {
            let fields = try! JSONSerialization.jsonObject(with: Data(json.utf8)) as! [String: Any]
            require(send(fields)["ok"] as? Bool == true, "from JSON: \(json)")
        }
        let numeric = try! JSONSerialization.jsonObject(with: Data(#"{"signedIn":1,"at":\#(ms)}"#.utf8)) as! [String: Any]
        require(send(numeric)["ok"] as? Bool == true, "a 1 from JSON reads as true")
        require(box.signedIn() == .init(signedIn: true, at: ms, firstSignedInAt: ms), "kept from JSON")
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
        let t = now.addingTimeInterval(121)
        func lock(_ at: Date, _ holder: String = "extension") -> [String: Any] {
            box.handle(["type": "KEEP_COPY_AO3_LOCK", "protocolVersion": 2, "seconds": 60], now: at, holder: holder)
        }
        func unlock(_ at: Date, _ holder: String = "extension", _ fields: [String: Any] = [:]) {
            _ = box.handle(fields.merging(["type": "KEEP_COPY_AO3_UNLOCK", "protocolVersion": 2]) { $1 }, now: at, holder: holder)
        }
        func granted(_ turn: TraceKeepACopyMailbox.AO3Turn) -> Bool { if case .granted = turn { return true } else { return false } }
        require(box.takeAO3(holder: "app", seconds: 30, now: t) == .granted(lease: TraceKeepACopyMailbox.ms(t) + 30_000), "the app takes AO3")
        let denied = lock(t)
        require(denied["ok"] as? Bool == true && denied["granted"] as? Bool == false, "the extension waits for it")
        box.releaseAO3(holder: "app", now: t)
        let gap = lock(t.addingTimeInterval(5.9))
        require(gap["granted"] as? Bool == false && gap["until"] as? Int64 == TraceKeepACopyMailbox.ms(t) + 6_000, "6 s gap after the app")
        let had = lock(t.addingTimeInterval(6))
        require(had["granted"] as? Bool == true && had["lease"] as? Int64 == TraceKeepACopyMailbox.ms(t) + 66_000, "then has it, until its lease ends")
        require(!granted(box.takeAO3(holder: "app", seconds: 30, now: t.addingTimeInterval(7))), "and the app waits")
        let ended = t.addingTimeInterval(20)
        unlock(ended)
        require(box.takeAO3(holder: "app", seconds: 30, now: ended.addingTimeInterval(5.9)) == .refused(until: TraceKeepACopyMailbox.ms(ended) + 6_000),
                "6 s gap after the extension")
        require(granted(box.takeAO3(holder: "app", seconds: 30, now: ended.addingTimeInterval(6))), "gap over")
        box.releaseAO3(holder: "app", now: ended.addingTimeInterval(7))
        require(granted(box.takeAO3(holder: "app", seconds: 30, now: ended.addingTimeInterval(7))), "the same side again")
        box.releaseAO3(holder: "app", now: ended.addingTimeInterval(7))
        let p = ended.addingTimeInterval(20)
        require(lock(p, "extension:A")["granted"] as? Bool == true, "profile A has AO3")
        require(lock(p, "extension:B")["granted"] as? Bool == false, "profile B waits")
        unlock(p, "extension:B")
        require(!granted(box.takeAO3(holder: "app", seconds: 30, now: p)), "B's unlock never frees A's lease")
        unlock(p, "extension:A")
        require(granted(box.takeAO3(holder: "extension:C", seconds: 30, now: p.addingTimeInterval(3_600))), "AO3 access dated in the future")
        require(granted(box.takeAO3(holder: "app", seconds: 30, now: p)), "is not held at all")
        box.releaseAO3(holder: "app", now: p)
        let l1 = p.addingTimeInterval(10)
        let older = (lock(l1)["lease"] as? NSNumber)?.int64Value
        unlock(l1.addingTimeInterval(1), "extension", ["lease": older ?? 0])
        let newer = lock(l1.addingTimeInterval(7))
        require(newer["granted"] as? Bool == true, "the next request has its own lease")
        unlock(l1.addingTimeInterval(8), "extension", ["lease": older ?? 0])
        require(!granted(box.takeAO3(holder: "app", seconds: 30, now: l1.addingTimeInterval(15))), "a late unlock of the first leaves the second alone")
        unlock(l1.addingTimeInterval(20), "extension", ["lease": newer["lease"] ?? 0])
        require(box.takeAO3(holder: "app", seconds: 30, now: l1.addingTimeInterval(25)) == .refused(until: TraceKeepACopyMailbox.ms(l1) + 26_000),
                "its own unlock frees it, with the gap")
        require(granted(box.takeAO3(holder: "app", seconds: 30, now: l1.addingTimeInterval(26))), "then the app")
        box.releaseAO3(holder: "app", lease: TraceKeepACopyMailbox.ms(l1) + 56_000, now: l1.addingTimeInterval(27))
        let s1 = l1.addingTimeInterval(60)
        require(lock(s1)["granted"] as? Bool == true, "extension takes AO3")
        unlock(s1, "extension", ["slowedUntil": TraceKeepACopyMailbox.ms(s1) + 90_000])
        require(box.sharedStop(now: s1)?.reason == "slow_down" && box.sharedStop(now: s1)?.until == TraceKeepACopyMailbox.ms(s1) + 90_000, "shared at once")
        require(box.takeAO3(holder: "app", seconds: 30, now: s1.addingTimeInterval(60)) == .refused(until: TraceKeepACopyMailbox.ms(s1) + 90_000), "app waits")
        let s2 = s1.addingTimeInterval(100)
        require(lock(s2)["granted"] as? Bool == true, "extension again")
        unlock(s2, "extension", ["slowedUntil": TraceKeepACopyMailbox.ms(s2) + 3_600_000])
        require(box.sharedStop(now: s2)?.until == TraceKeepACopyMailbox.ms(s2) + 3_600_000, "AO3's hour is shared whole")
        unlock(s2, "extension", ["slowedUntil": TraceKeepACopyMailbox.ms(s2) + 25 * 3_600_000])
        require(box.sharedStop(now: s2)?.until == TraceKeepACopyMailbox.ms(s2) + 24 * 3_600_000, "up to a day")
        try? FileManager.default.removeItem(at: box.folder.appendingPathComponent("Stop.json"))
        let r1 = s2.addingTimeInterval(10)
        require(lock(r1)["granted"] as? Bool == true, "extension again")
        unlock(r1, "extension", ["stoppedUntil": TraceKeepACopyMailbox.ms(r1) + 900_000, "stopReason": "forbidden"])
        require(box.sharedStop(now: r1) == .init(until: TraceKeepACopyMailbox.ms(r1) + 900_000, reason: "forbidden"), "a refusal is shared with its reason")
        require(box.takeAO3(holder: "app", seconds: 30, now: r1.addingTimeInterval(7)) == .refused(until: TraceKeepACopyMailbox.ms(r1) + 900_000),
                "and the app waits it out")
        unlock(r1, "extension", ["stoppedUntil": TraceKeepACopyMailbox.ms(r1) + 600_000, "stopReason": "challenge"])
        require(box.sharedStop(now: r1)?.reason == "forbidden", "the later stop wins")
        unlock(r1, "extension", ["stoppedUntil": TraceKeepACopyMailbox.ms(r1) + 1_200_000, "stopReason": "unreadable"])
        require(box.sharedStop(now: r1)?.reason == "forbidden", "only AO3's stops are shared")
        for bad in [["lease": "x"], ["slowedUntil": "soon"], ["stoppedUntil": TraceKeepACopyMailbox.ms(r1)], ["stopReason": "forbidden"],
                    ["stoppedUntil": "soon", "stopReason": "forbidden"], ["stoppedUntil": TraceKeepACopyMailbox.ms(r1), "stopReason": 1],
                    ["slowedUntil": TraceKeepACopyMailbox.ms(r1), "stoppedUntil": TraceKeepACopyMailbox.ms(r1), "stopReason": "forbidden"]] as [[String: Any]] {
            require(box.handle(bad.merging(["type": "KEEP_COPY_AO3_UNLOCK", "protocolVersion": 2]) { $1 }, now: r1)["error"] as? String == "invalid_request",
                    "UNLOCK refuses \(bad)")
        }
        try? FileManager.default.removeItem(at: box.folder.appendingPathComponent("Stop.json"))
        let s3 = r1.addingTimeInterval(16 * 60)
        require(granted(box.takeAO3(holder: "app", seconds: 30, now: s3)), "app takes AO3")
        box.releaseAO3(holder: "app", now: s3)
        box.shareStop(.init(until: TraceKeepACopyMailbox.ms(s3) + 60_000, reason: "slow_down"))
        let waits = lock(s3.addingTimeInterval(30))
        require(waits["granted"] as? Bool == false && waits["until"] as? Int64 == TraceKeepACopyMailbox.ms(s3) + 60_000, "extension waits for the app's slow_down")
        require(lock(s3.addingTimeInterval(60))["granted"] as? Bool == true, "then has AO3")
        unlock(s3.addingTimeInterval(61))
        box.shareStop(.init(until: TraceKeepACopyMailbox.ms(now) + 9_999_999, reason: "save_failed"))
        require(box.sharedStop(now: now).map { $0.reason != "save_failed" } == true, "save_failed is not shared")
        let back = s3.addingTimeInterval(120)
        box.shareStop(.init(until: TraceKeepACopyMailbox.ms(back) + 25 * 60 * 60 * 1_000, reason: "forbidden"))
        require(box.sharedStop(now: back) == nil && granted(box.takeAO3(holder: "app", seconds: 30, now: back)), "a stop over 24 h ahead is ignored")
        box.releaseAO3(holder: "app", now: back)
        box.shareStop(.init(until: TraceKeepACopyMailbox.ms(back) + 60_000, reason: "slow_down"), now: back)
        require(box.sharedStop(now: back)?.until == TraceKeepACopyMailbox.ms(back) + 60_000, "a new stop replaces one over 24 h ahead")
        let formats = TraceKeepACopyMailbox(folder: folder.appendingPathComponent("mailbox-\(UUID().uuidString)"))
        formats.shareStop(.init(until: TraceKeepACopyMailbox.ms(now) + 6 * 3_600_000, reason: "format_off"))
        require(formats.sharedStop(now: now)?.reason == "format_off", "a format AO3 does not offer stops both")
        formats.publish(.init(enabled: true, works: []))
        require(formats.takeAO3(holder: "extension", seconds: 30, now: now) == .granted(lease: TraceKeepACopyMailbox.ms(now) + 30_000),
                "but leaves AO3 open to other reads")
        let cut = TraceKeepACopyMailbox(folder: folder.appendingPathComponent("mailbox-\(UUID().uuidString)"))
        let soon = TraceKeepACopyMailbox.ms(now) + 15 * 60_000
        cut.shareStop(.init(until: TraceKeepACopyMailbox.ms(now) + 3_600_000, reason: "slow_down"), now: now)
        cut.shortenStop(to: soon, now: now)
        require(cut.sharedStop(now: now) == .init(until: soon, reason: "slow_down"), "an older slow-down is cut")
        cut.shareStop(.init(until: TraceKeepACopyMailbox.ms(now) + 3_600_000, reason: "forbidden"), now: now)
        cut.shortenStop(to: soon, now: now)
        require(cut.sharedStop(now: now)?.reason == "forbidden" && cut.sharedStop(now: now)?.until == TraceKeepACopyMailbox.ms(now) + 3_600_000, "a refusal is kept")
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
        require(!granted(box.takeAO3(holder: "app", seconds: 5, now: now)), "not even for the app")
        _ = send("KEEP_COPY_SKIPPED", ["workId": "99800009", "code": "gone"])
        _ = send("KEEP_COPY_QUEUE_GET", ["waiting": 0, "stopped": ["code": "challenge", "until": TraceKeepACopyMailbox.ms(now) + 99_000_000]])
        require(box.takeSkipped().isEmpty && box.sharedStop(now: now)?.until != TraceKeepACopyMailbox.ms(now) + 99_000_000,
                "off: no skip and no stop is written")
        box.publish(.init(enabled: true, works: [.init(workId: "99800005", reason: "locked", have: nil, pace: "reader")]))
        require(send("KEEP_COPY_END", ["transferId": open])["error"] as? String == "unknown_transfer", "END while off discarded it")
        let taken = now.addingTimeInterval(9_000)
        require(granted(box.takeAO3(holder: "extension", seconds: 60, now: taken)), "Safari has AO3")
        box.switchOff()
        let off = send("KEEP_COPY_QUEUE_GET", ["waiting": 0])
        require(off["enabled"] as? Bool == false && box.received().isEmpty && box.sharedStop(now: now) == nil, "off clears every hand-off")
        box.publish(.init(enabled: true, works: []))
        require(box.takeAO3(holder: "app", seconds: 30, now: taken.addingTimeInterval(10)) == .refused(until: TraceKeepACopyMailbox.ms(taken) + 60_000),
                "but not Safari's turn at AO3, which still ends when it was due")
    }


    /// "Read my AO3 subscriptions": a whole read is kept only while the app says yes.
    static func subscriptions(_ folder: URL) {
        typealias Inbox = TraceKeepACopySubscriptionsInbox
        let place = folder.appendingPathComponent("subscriptions-\(UUID().uuidString)")
        let inbox = Inbox(folder: place)
        let readAt = "2026-12-09T18:00:00.000Z"
        func send(_ fields: [String: Any]) -> [String: Any] {
            inbox.handle(fields.merging(["protocolVersion": 2]) { $1 })
        }
        func read(_ part: Int, of parts: Int, _ ids: [String], at: String = readAt) -> [String: Any] {
            send(["type": Inbox.readMessage, "readAt": at, "part": part, "parts": parts, "workIds": ids])
        }
        func appSays(_ yes: Bool?) {
            let file = place.appendingPathComponent(Inbox.readingName)
            try? FileManager.default.removeItem(at: file)
            guard let yes else { return }
            try! FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
            try! Data(#"{"read":\#(yes)}"#.utf8).write(to: file)
        }
        let status = ["type": Inbox.statusMessage]
        require(send(status)["read"] as? Bool == false, "no word from the app is a no")
        require(read(0, of: 1, ["5"])["error"] as? String == "off", "a read is refused until the app says yes")
        appSays(false)
        require(send(status)["read"] as? Bool == false, "the app said no")
        appSays(true)
        require(send(status)["ok"] as? Bool == true && send(status)["read"] as? Bool == true, "the app said yes")
        require(inbox.handle(["type": Inbox.statusMessage, "protocolVersion": 1])["error"] as? String == "unsupported", "another protocol is refused")
        for bad: [String: Any] in [
            ["readAt": "yesterday", "part": 0, "parts": 1, "workIds": ["5"]],
            ["readAt": readAt, "part": 0, "parts": 1, "workIds": ["0"]],
            ["readAt": readAt, "part": 0, "parts": 1, "workIds": [5]],
            ["readAt": readAt, "part": 1, "parts": 1, "workIds": ["5"]],
            ["readAt": readAt, "part": 0, "parts": 0, "workIds": []],
            ["readAt": readAt, "part": 0, "parts": Inbox.maxParts + 1, "workIds": ["5"]],
            ["readAt": readAt, "part": true, "parts": 1, "workIds": ["5"]],
            ["readAt": readAt, "part": 0, "parts": 1.5, "workIds": ["5"]],
            ["readAt": readAt, "part": 0, "parts": 1, "workIds": Array(repeating: "5", count: Inbox.maxPartWorks + 1)],
        ] {
            require(send(bad.merging(["type": Inbox.readMessage]) { $1 })["error"] as? String == "invalid_request", "refused: \(bad)")
        }
        require(inbox.waiting() == nil, "nothing refused is kept")
        require(read(0, of: 1, [])["saved"] as? Bool == true, "an empty read is whole too")
        require(inbox.waiting() == .init(readAt: readAt, workIds: []), "kept for the app")
        let first = read(0, of: 2, ["5", "1000"])
        require(first["ok"] as? Bool == true && first["nextPart"] as? Int == 1, "the first of two parts is held")
        require(inbox.waiting()?.workIds == [], "a read in parts isn't the app's until its last part")
        require(read(1, of: 2, ["1000", "7"], at: "2026-12-09T19:00:00Z")["error"] as? String == "out_of_order", "a part of another read")
        require(read(1, of: 2, ["7"])["error"] as? String == "out_of_order", "and the read is sent again from its first part")
        _ = read(0, of: 2, ["5", "1000"])
        require(read(1, of: 2, ["1000", "7"])["saved"] as? Bool == true, "the last part writes the read")
        require(inbox.waiting() == .init(readAt: readAt, workIds: ["5", "1000", "7"]), "each id once, in the order read")
        _ = read(0, of: 2, ["9"])
        appSays(nil)
        require(read(1, of: 2, ["8"])["error"] as? String == "off", "the reader said no meanwhile")
        appSays(true)
        require(read(1, of: 2, ["8"])["error"] as? String == "out_of_order", "and the held part went")
        // A yes given after a read began (a no between): the read is never handed over.
        try! Data(#"{"read":true,"since":"2026-12-09T18:30:00Z"}"#.utf8).write(to: place.appendingPathComponent(Inbox.readingName))
        require(send(status)["read"] as? Bool == true, "still a yes")
        require(read(0, of: 1, ["5"])["error"] as? String == "off", "read before the latest yes")
        require(read(0, of: 1, ["5"], at: "2026-12-09T18:30:00.001Z")["saved"] as? Bool == true, "read after it")
        let raw = try! JSONSerialization.jsonObject(with: Data(contentsOf: place.appendingPathComponent(Inbox.readName))) as! [String: Any]
        require(Set(raw.keys) == ["readAt", "workIds"], "the app's file holds the time and ids, nothing else")
    }
}
