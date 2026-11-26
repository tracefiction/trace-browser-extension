import CryptoKit
import Foundation

nonisolated struct TraceKeepACopyMailbox: Sendable {
    static let suiteName = "group.com.tracefiction.trace"
    static let protocolVersion = 2
    static let formatLimits: [String: Int] = ["epub": maxFileBytes, "html": 32 * 1_024 * 1_024]
    static let ao3Formats: Set<String> = ["azw3", "epub", "mobi", "pdf", "html"]
    static let maxWorks = 100
    static let maxFileBytes = 50 * 1_024 * 1_024
    static let partBytes = 262_144
    static let maxPartBase64 = 349_528
    static let maxMessageBytes = 524_288
    static let transferLifetime: TimeInterval = 30 * 60
    static let completedLifetime: TimeInterval = 7 * 24 * 60 * 60
    static let maxLeaseSeconds: TimeInterval = 330
    static let ao3StopReasons: Set<String> = ["challenge", "forbidden", "slow_down", "wrong_host", "format_off"]
    static let leaseStopReasons: Set<String> = ["challenge", "forbidden", "slow_down", "wrong_host"]
    static let ao3GapSeconds: TimeInterval = 6
    static let maxStopSeconds: TimeInterval = 24 * 60 * 60

    struct Work: Codable, Equatable, Sendable {
        let workId: String
        let reason: String
        let have: String?
        let pace: String
    }

    struct Queue: Codable, Equatable, Sendable {
        var v = 1
        let enabled: Bool
        var format = "epub"
        let works: [Work]
        var stoppedUntil: Int64? = nil
        var stopReason: String? = nil
        var locked: Bool? = nil
        var offered: [String]? = nil
    }

    struct Stop: Codable, Equatable, Sendable {
        let until: Int64
        let reason: String
    }

    struct Delivery: Equatable, Sendable {
        let file: URL
        let workID: String
        let updatedAt: String
        let format: String
    }

    struct Skip: Codable, Equatable, Sendable {
        let workId: String
        let code: String
    }

    struct SignedIn: Codable, Equatable, Sendable {
        let signedIn: Bool
        let at: Int64
        let firstSignedInAt: Int64?
    }

    let folder: URL

    init(folder: URL) { self.folder = folder }

    init?(container: URL? = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: suiteName)) {
        guard let container else { return nil }
        folder = container.appendingPathComponent("KeepACopy", isDirectory: true)
    }

    private var queueFile: URL { folder.appendingPathComponent("ExtensionQueue.json") }
    private var stopFile: URL { folder.appendingPathComponent("Stop.json") }
    private var receivedFolder: URL { folder.appendingPathComponent("Received", isDirectory: true) }
    private var transfersFolder: URL { folder.appendingPathComponent("Transfers", isDirectory: true) }
    private var completedFile: URL { folder.appendingPathComponent("Completed.json") }
    private var skippedFolder: URL { folder.appendingPathComponent("Skipped", isDirectory: true) }
    private var leaseFile: URL { folder.appendingPathComponent("AO3Lease.json") }
    private var signedInFile: URL { folder.appendingPathComponent("SignedIn.json") }

    private func exclusively<T>(_ body: () -> T) -> T {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let fd = open(folder.appendingPathComponent("mailbox.lock").path, O_CREAT | O_RDWR, 0o600)
        guard fd >= 0 else { return body() }
        defer { close(fd) }
        flock(fd, LOCK_EX)
        defer { flock(fd, LOCK_UN) }
        return body()
    }

    static func validWork(_ workID: String) -> Bool { workID.range(of: #"^[1-9][0-9]{0,19}$"#, options: .regularExpression) != nil }
    static func validUpdatedAt(_ value: String) -> Bool { value.range(of: #"^[0-9]{1,12}$"#, options: .regularExpression) != nil }

    private func read<T: Decodable>(_ type: T.Type, _ file: URL) -> T? {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }

    private func write<T: Encodable>(_ value: T, _ file: URL) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func publish(_ queue: Queue) { exclusively { publishUnlocked(queue) } }

    private func publishUnlocked(_ queue: Queue) {
        let bounded = Queue(enabled: queue.enabled, works: queue.enabled ? Array(queue.works.prefix(Self.maxWorks)) : [],
                        stoppedUntil: queue.enabled ? queue.stoppedUntil : nil, stopReason: queue.enabled ? queue.stopReason : nil,
                        locked: queue.enabled ? queue.locked : nil,
                        offered: queue.enabled ? queue.offered.map { Array(NSOrderedSet(array: $0.filter(Self.ao3Formats.contains)).array as? [String] ?? []) } : nil)
        guard read(Queue.self, queueFile) != bounded else { return }
        try? write(bounded, queueFile)
    }

    func switchOff() {
        exclusively {
            publishUnlocked(Queue(enabled: false, works: []))
            for item in [receivedFolder, transfersFolder, skippedFolder, completedFile, stopFile] {
                try? FileManager.default.removeItem(at: item)
            }
        }
    }

    func received() -> [Delivery] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: receivedFolder.path)) ?? []
        return names.sorted().compactMap { name -> Delivery? in
            let file = receivedFolder.appendingPathComponent(name)
            let format = Self.formatLimits.keys.first { name.hasSuffix(".\($0)") }
            let parts = format.map { name.dropLast($0.count + 1).split(separator: "-").map(String.init) } ?? []
            guard let format, parts.count == 2, Self.validWork(parts[0]), Self.validUpdatedAt(parts[1]) else {
                if !name.hasPrefix(".") { try? FileManager.default.removeItem(at: file) }
                return nil
            }
            return .init(file: file, workID: parts[0], updatedAt: parts[1], format: format)
        }
    }

    func signedIn() -> SignedIn? { exclusively { read(SignedIn.self, signedInFile) } }

    func forgetSignedIn() { exclusively { try? FileManager.default.removeItem(at: signedInFile) } }

    func takeSkipped() -> [Skip] {
        exclusively {
            var latest: [String: Skip] = [:]
            for name in ((try? FileManager.default.contentsOfDirectory(atPath: skippedFolder.path)) ?? []).sorted() where name.hasSuffix(".json") {
                let file = skippedFolder.appendingPathComponent(name)
                if let skip = read(Skip.self, file) { latest[skip.workId] = skip }
                try? FileManager.default.removeItem(at: file)
            }
            return latest.values.sorted { $0.workId < $1.workId }
        }
    }

    func sharedStop(now: Date) -> Stop? {
        guard let stop = read(Stop.self, stopFile), stop.until > Self.ms(now),
              stop.until <= Self.ms(now) + Int64(Self.maxStopSeconds * 1_000) else { return nil }
        return stop
    }

    func shareStop(_ stop: Stop, now: Date = Date()) { exclusively { shareStopUnlocked(stop, now: now) } }

    private func shareStopUnlocked(_ stop: Stop, now: Date) {
        guard Self.ao3StopReasons.contains(stop.reason) else { return }
        if let current = sharedStop(now: now), current.until >= stop.until { return }
        try? write(stop, stopFile)
    }

    func shortenStop(to until: Int64, now: Date = Date()) {
        exclusively {
            guard let stop = sharedStop(now: now), ["slow_down", "wrong_host"].contains(stop.reason), stop.until > until else { return }
            try? write(Stop(until: until, reason: stop.reason), stopFile)
        }
    }

    private struct Lease: Codable { let holder: String; let until: Int64 }

    enum AO3Turn: Equatable, Sendable {
        case granted(lease: Int64)
        case refused(until: Int64)
    }

    func takeAO3(holder: String, seconds: TimeInterval, now: Date = Date()) -> AO3Turn {
        exclusively { takeAO3Unlocked(holder: holder, seconds: seconds, now: now) }
    }

    private func takeAO3Unlocked(holder: String, seconds: TimeInterval, now: Date) -> AO3Turn {
        guard read(Queue.self, queueFile)?.enabled == true else { return .refused(until: Self.ms(now) + Int64(Self.maxLeaseSeconds * 1_000)) }
        if let stop = sharedStop(now: now), Self.leaseStopReasons.contains(stop.reason) { return .refused(until: stop.until) }
        if let lease = read(Lease.self, leaseFile), lease.holder != holder, lease.until > Self.ms(now),
           lease.until <= Self.ms(now) + Int64(Self.maxLeaseSeconds * 1_000) { return .refused(until: lease.until) }
        let until = Self.ms(now) + Int64(min(Self.maxLeaseSeconds, max(1, seconds)) * 1_000)
        guard (try? write(Lease(holder: holder, until: until), leaseFile)) != nil else { return .refused(until: Self.ms(now) + 1_000) }
        return .granted(lease: until)
    }

    func releaseAO3(holder: String, lease: Int64? = nil, now: Date = Date(), stop: Stop? = nil) {
        exclusively { releaseAO3Unlocked(holder: holder, lease: lease, now: now, stop: stop) }
    }

    private func releaseAO3Unlocked(holder: String, lease: Int64?, now: Date, stop: Stop?) {
        if let stop, stop.until > Self.ms(now), read(Queue.self, queueFile)?.enabled == true {
            shareStopUnlocked(.init(until: min(stop.until, Self.ms(now) + Int64(Self.maxStopSeconds * 1_000)), reason: stop.reason), now: now)
        }
        if let held = read(Lease.self, leaseFile), held.holder == holder, lease == nil || held.until == lease {
            try? write(Lease(holder: holder, until: Self.ms(now) + Int64(Self.ao3GapSeconds * 1_000)), leaseFile)
        }
    }

    static func ms(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1_000).rounded()) }

    static let messageTypes: Set<String> = ["KEEP_COPY_QUEUE_GET", "KEEP_COPY_AO3_LOCK", "KEEP_COPY_AO3_UNLOCK", "KEEP_COPY_BEGIN",
                                            "KEEP_COPY_PART", "KEEP_COPY_END", "KEEP_COPY_ABORT", "KEEP_COPY_SKIPPED",
                                            "KEEP_COPY_SIGNED_IN"]
    private static let pendingEnd = "__keepCopyPendingEnd"

    func handle(_ message: [String: Any], now: Date = Date(), holder: String = "extension") -> [String: Any] {
        let first = exclusively { handleUnlocked(message, now: now, holder: holder) }
        guard let id = first[Self.pendingEnd] as? String else { return first }
        let matched = transfer(id).map { Self.sha256(of: dataFile(id)) == $0.sha256 } ?? false
        return exclusively { finishEnd(id, digestMatched: matched, now: now) }
    }

    private func finishEnd(_ id: String, digestMatched: Bool, now: Date) -> [String: Any] {
        func refuse(_ error: String) -> [String: Any] { ["ok": false, "error": error] }
        if isCompleted(id) { return saved(id) }
        guard read(Queue.self, queueFile)?.enabled == true else { discard(id); return refuse("disabled") }
        guard let held = transfer(id), held.nextIndex == held.partCount else { return refuse("unknown_transfer") }
        guard digestMatched else { discard(id); return refuse("checksum_mismatch") }
        guard listed(held.workId) else { discard(id); return refuse("not_listed") }
        do {
            try FileManager.default.createDirectory(at: receivedFolder, withIntermediateDirectories: true)
            let target = receivedFolder.appendingPathComponent("\(held.workId)-\(held.updatedAt).\(held.format ?? "epub")")
            let file = dataFile(id)
            if FileManager.default.fileExists(atPath: target.path) { _ = try FileManager.default.replaceItemAt(target, withItemAt: file) }
            else { try FileManager.default.moveItem(at: file, to: target) }
        } catch { return refuse("storage_unavailable") }
        complete(id, now: now)
        discard(id)
        return saved(id)
    }

    private func handleUnlocked(_ message: [String: Any], now: Date, holder: String) -> [String: Any] {
        func refuse(_ error: String) -> [String: Any] { ["ok": false, "error": error] }
        guard (try? JSONSerialization.data(withJSONObject: message).count).map({ $0 <= Self.maxMessageBytes }) == true else {
            return refuse("too_large")
        }
        guard (message["protocolVersion"] as? NSNumber)?.intValue == Self.protocolVersion,
              let type = message["type"] as? String else { return refuse("unsupported") }
        func keys(_ allowed: Set<String>) -> Bool { Set(message.keys).isSubset(of: allowed.union(["type", "protocolVersion"])) }
        clearStale(now: now)
        let enabled = read(Queue.self, queueFile)?.enabled == true
        switch type {
        case "KEEP_COPY_QUEUE_GET":
            guard keys(["waiting", "stopped"]) else { return refuse("invalid_request") }
            if enabled, let stopped = message["stopped"] as? [String: Any], let until = (stopped["until"] as? NSNumber)?.int64Value,
               until > Self.ms(now), let code = stopped["code"] as? String, code.count <= 40 {
                shareStopUnlocked(.init(until: min(until, Self.ms(now) + 24 * 60 * 60 * 1_000), reason: code), now: now)
            }
            return queueAnswer(now: now)
        case "KEEP_COPY_AO3_LOCK":
            guard keys(["seconds"]), let seconds = (message["seconds"] as? NSNumber)?.doubleValue, seconds > 0 else { return refuse("invalid_request") }
            guard enabled else { return refuse("disabled") }
            switch takeAO3Unlocked(holder: holder, seconds: seconds, now: now) {
            case .granted(let lease): return ["ok": true, "granted": true, "lease": lease]
            case .refused(let until): return ["ok": true, "granted": false, "until": until]
            }
        case "KEEP_COPY_AO3_UNLOCK":
            guard keys(["lease", "slowedUntil", "stoppedUntil", "stopReason"]) else { return refuse("invalid_request") }
            func number(_ key: String) -> Int64?? { message[key].map { ($0 as? NSNumber)?.int64Value } }
            let lease = number("lease"), slowed = number("slowedUntil"), stopped = number("stoppedUntil")
            let reason = message["stopReason"].map { ($0 as? String).flatMap { $0.count <= 40 ? $0 : nil } }
            guard lease != .some(nil), slowed != .some(nil), stopped != .some(nil), reason != .some(nil),
                  (stopped == nil) == (reason == nil), slowed == nil || stopped == nil else { return refuse("invalid_request") }
            let stop: Stop? = if let until = slowed ?? nil { Stop(until: until, reason: "slow_down") }
                else if let until = stopped ?? nil, let reason = reason ?? nil { Stop(until: until, reason: reason) }
                else { nil }
            releaseAO3Unlocked(holder: holder, lease: lease ?? nil, now: now, stop: stop)
            return ["ok": true]
        case "KEEP_COPY_BEGIN":
            guard keys(["transferId", "workId", "updatedAt", "format", "byteLength", "sha256", "fileName", "partBytes", "partCount"]),
                  let id = transferID(message), let workID = message["workId"] as? String, Self.validWork(workID),
                  let updatedAt = message["updatedAt"] as? String, Self.validUpdatedAt(updatedAt),
                  let format = message["format"] as? String, let limit = Self.formatLimits[format],
                  let length = (message["byteLength"] as? NSNumber)?.intValue, (1...limit).contains(length),
                  let sha = message["sha256"] as? String, sha.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil,
                  (message["fileName"] as? String).map({ $0.utf8.count <= 1_024 }) ?? true,
                  (message["partBytes"] as? NSNumber)?.intValue == Self.partBytes,
                  (message["partCount"] as? NSNumber)?.intValue == Self.partCount(length) else { return refuse("invalid_request") }
            if isCompleted(id) { return saved(id) }
            guard enabled else { return refuse("disabled") }
            let meta = Transfer(transferId: id, workId: workID, updatedAt: updatedAt, byteLength: length, sha256: sha,
                                partCount: Self.partCount(length), nextIndex: 0, touchedAt: Self.ms(now), format: format)
            if var held = transfer(id) {
                guard held.sameFile(as: meta) else { return refuse("conflict") }
                held.touchedAt = Self.ms(now)
                try? write(held, metaFile(id))
                return acked(id, held.nextIndex)
            }
            guard listed(workID) else { return refuse("not_listed") }
            for other in openTransfers() where other.workId == workID { discard(other.transferId) }
            do {
                try write(meta, metaFile(id))
                guard FileManager.default.createFile(atPath: dataFile(id).path, contents: nil,
                                                     attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
                else { throw CocoaError(.fileWriteUnknown) }
            } catch { discard(id); return refuse("storage_unavailable") }
            return acked(id, 0)
        case "KEEP_COPY_PART":
            guard keys(["transferId", "index", "base64"]), let id = transferID(message),
                  let index = (message["index"] as? NSNumber)?.intValue, index >= 0,
                  let base64 = message["base64"] as? String, base64.utf8.count <= Self.maxPartBase64 else { return refuse("invalid_request") }
            if isCompleted(id) { return saved(id) }
            guard enabled else { return refuse("disabled") }
            guard var held = transfer(id) else { return refuse("unknown_transfer") }
            held.touchedAt = Self.ms(now)
            if index == held.nextIndex, index < held.partCount {
                let expected = index == held.partCount - 1 ? held.byteLength - Self.partBytes * (held.partCount - 1) : Self.partBytes
                guard let bytes = Data(base64Encoded: base64), bytes.count == expected else { return refuse("invalid_part") }
                do {
                    let handle = try FileHandle(forWritingTo: dataFile(id))
                    defer { try? handle.close() }
                    try handle.truncate(atOffset: UInt64(index * Self.partBytes))
                    try handle.seekToEnd()
                    try handle.write(contentsOf: bytes)
                } catch { return refuse("storage_unavailable") }
                held.nextIndex += 1
            }
            try? write(held, metaFile(id))
            return acked(id, held.nextIndex)
        case "KEEP_COPY_END":
            guard keys(["transferId"]), let id = transferID(message) else { return refuse("invalid_request") }
            if isCompleted(id) { return saved(id) }
            guard enabled else { discard(id); return refuse("disabled") }
            guard let held = transfer(id) else { return refuse("unknown_transfer") }
            guard held.nextIndex == held.partCount else { return refuse("incomplete") }
            let size = (try? dataFile(id).resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? -1
            guard size == held.byteLength else { discard(id); return refuse("checksum_mismatch") }
            guard listed(held.workId) else { discard(id); return refuse("not_listed") }
            return [Self.pendingEnd: id]
        case "KEEP_COPY_ABORT":
            guard keys(["transferId", "reason"]), let id = transferID(message) else { return refuse("invalid_request") }
            if isCompleted(id) { return saved(id) }
            discard(id)
            return ["ok": true]
        case "KEEP_COPY_SKIPPED":
            guard keys(["workId", "code"]), let workID = message["workId"] as? String, Self.validWork(workID),
                  let code = message["code"] as? String, code.range(of: #"^[a-z_]{1,20}$"#, options: .regularExpression) != nil
            else { return refuse("invalid_request") }
            if enabled { noteSkipped(workID: workID, code: code, now: now) }
            return ["ok": true]
        case "KEEP_COPY_SIGNED_IN":
            guard keys(["signedIn", "at"]), let flag = message["signedIn"] as? Bool,
                  let stamp = message["at"] as? NSNumber, CFGetTypeID(stamp) != CFBooleanGetTypeID(), NSNumber(value: stamp.int64Value) == stamp,
                  stamp.int64Value > 0, stamp.int64Value <= Self.ms(now) + 300_000
            else { return refuse("invalid_request") }
            noteSignedIn(flag, at: stamp.int64Value, now: now)
            return ["ok": true]
        default:
            return refuse("unsupported")
        }
    }

    func queueAnswer(now: Date = Date()) -> [String: Any] {
        guard let queue = read(Queue.self, queueFile), queue.enabled else { return ["ok": true, "enabled": false, "works": [Any]()] }
        var answer: [String: Any] = ["ok": true, "enabled": true, "format": queue.format, "locked": queue.locked ?? false, "works": queue.works.map { work -> [String: Any] in
            var item: [String: Any] = ["workId": work.workId, "reason": work.reason, "pace": work.pace]
            item["have"] = work.have ?? NSNull()
            return item
        }]
        if let offered = queue.offered { answer["offered"] = offered }
        let appStop = queue.stoppedUntil.map { Stop(until: $0, reason: queue.stopReason ?? "forbidden") }
        if let stop = [appStop, sharedStop(now: now)].compactMap({ $0 }).filter({ $0.until > Self.ms(now) }).max(by: { $0.until < $1.until }) {
            answer["stoppedUntil"] = stop.until
            answer["stopReason"] = stop.reason
        }
        return answer
    }

    private func noteSignedIn(_ signedIn: Bool, at: Int64, now: Date) {
        let current = read(SignedIn.self, signedInFile)
        if let current, current.at > at, current.at <= Self.ms(now) + 300_000 { return }
        try? write(SignedIn(signedIn: signedIn, at: at, firstSignedInAt: current?.firstSignedInAt ?? (signedIn ? at : nil)), signedInFile)
    }

    private func noteSkipped(workID: String, code: String, now: Date) {
        let name = String(format: "%015lld-%020llu-", Self.ms(now), DispatchTime.now().uptimeNanoseconds) + UUID().uuidString + ".json"
        try? write(Skip(workId: workID, code: code), skippedFolder.appendingPathComponent(name))
    }

    static func partCount(_ length: Int) -> Int { max(1, (length + partBytes - 1) / partBytes) }

    static func sha256(of file: URL) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return nil }
        defer { try? handle.close() }
        var hasher = SHA256()
        while let chunk = try? handle.read(upToCount: partBytes), !chunk.isEmpty { hasher.update(data: chunk) }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    private struct Transfer: Codable, Equatable {
        let transferId: String
        let workId: String
        let updatedAt: String
        let byteLength: Int
        let sha256: String
        let partCount: Int
        var nextIndex: Int
        var touchedAt: Int64
        var format: String? = nil
        func sameFile(as other: Transfer) -> Bool {
            workId == other.workId && updatedAt == other.updatedAt && byteLength == other.byteLength && sha256 == other.sha256
                && (format ?? "epub") == (other.format ?? "epub")
        }
    }

    private struct Completed: Codable { let transferId: String; let at: Int64 }

    private func transferID(_ message: [String: Any]) -> String? {
        guard let id = message["transferId"] as? String, let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else { return nil }
        return id
    }
    private func transferFolder(_ id: String) -> URL { transfersFolder.appendingPathComponent(id, isDirectory: true) }
    private func metaFile(_ id: String) -> URL { transferFolder(id).appendingPathComponent("transfer.json") }
    private func dataFile(_ id: String) -> URL { transferFolder(id).appendingPathComponent("file") }
    private func transfer(_ id: String) -> Transfer? { read(Transfer.self, metaFile(id)) }
    private func discard(_ id: String) { try? FileManager.default.removeItem(at: transferFolder(id)) }
    private func listed(_ workID: String) -> Bool {
        guard let queue = read(Queue.self, queueFile), queue.enabled else { return false }
        return queue.works.contains { $0.workId == workID }
    }
    private func openTransfers() -> [Transfer] {
        ((try? FileManager.default.contentsOfDirectory(atPath: transfersFolder.path)) ?? []).compactMap(transfer)
    }
    private func isCompleted(_ id: String) -> Bool { (read([Completed].self, completedFile) ?? []).contains { $0.transferId == id } }
    private func complete(_ id: String, now: Date) {
        let kept = (read([Completed].self, completedFile) ?? []).filter { Self.ms(now) - $0.at < Int64(Self.completedLifetime * 1_000) }
        try? write(Array((kept + [.init(transferId: id, at: Self.ms(now))]).suffix(500)), completedFile)
    }
    private func acked(_ id: String, _ next: Int) -> [String: Any] { ["ok": true, "transferId": id, "nextIndex": next] }
    private func saved(_ id: String) -> [String: Any] { ["ok": true, "transferId": id, "saved": true] }

    private func clearStale(now: Date) {
        for name in (try? FileManager.default.contentsOfDirectory(atPath: transfersFolder.path)) ?? [] {
            let created = (try? transferFolder(name).resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            if now.timeIntervalSince(created) < 60, now >= created { continue }
            let held = transfer(name)
            if held.map({ Self.ms(now) - $0.touchedAt >= Int64(Self.transferLifetime * 1_000) }) ?? true { discard(name) }
        }
    }
}
