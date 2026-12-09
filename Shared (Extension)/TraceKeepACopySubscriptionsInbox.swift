import Foundation

/// "Read my AO3 subscriptions" in Safari on iPhone and iPad. The Trace app
/// says whether Safari may read the reader's AO3 work subscriptions; Safari
/// reads them, every page, in the reader's own signed-in tab, and hands the
/// app the work ids of a whole read. Both sides use the app group's
/// `KeepACopy/` folder:
///
/// - `AO3SubscriptionsReading.json`, written by the app: `{"read": true}` while
///   the reader has said yes. With no file, Safari reads nothing and nothing
///   is kept here.
/// - `AO3Subscriptions.json`, written here once a read is whole:
///   `{"readAt": "<ISO 8601>", "workIds": ["123", ...]}`. A newer read
///   replaces it; the app takes it from there.
/// - `AO3Subscriptions-parts.json`, this inbox's own: a read sent in parts,
///   until its last part arrives.
struct TraceKeepACopySubscriptionsInbox {
    static let statusMessage = "KEEP_COPY_AO3_SUBSCRIPTIONS"
    static let readMessage = "KEEP_COPY_AO3_SUBSCRIPTIONS_READ"
    static let messageTypes: Set<String> = [statusMessage, readMessage]
    static let readingName = "AO3SubscriptionsReading.json"
    static let readName = "AO3Subscriptions.json"
    static let partsName = "AO3Subscriptions-parts.json"
    /// The most work subscriptions Trace takes in one read.
    static let maxWorks = 50_000
    /// The most work ids in one part.
    static let maxPartWorks = 20_000
    static var maxParts: Int { (maxWorks + maxPartWorks - 1) / maxPartWorks }

    private struct Reading: Decodable { let read: Bool }
    struct Read: Codable, Equatable { let readAt: String; let workIds: [String] }
    private struct Parts: Codable { let readAt: String; let parts: Int; var workIds: [String] }

    /// As the mailbox writes: whole, and unreadable until the device is first unlocked.
    private static let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]

    let folder: URL

    init(folder: URL) { self.folder = folder }

    init?(container: URL? = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: TraceKeepACopyMailbox.suiteName)) {
        guard let container else { return nil }
        folder = container.appendingPathComponent("KeepACopy", isDirectory: true)
    }

    private var readingFile: URL { folder.appendingPathComponent(Self.readingName) }
    private var readFile: URL { folder.appendingPathComponent(Self.readName) }
    private var partsFile: URL { folder.appendingPathComponent(Self.partsName) }

    /// Whether the app says Safari may read the subscriptions now.
    var reading: Bool {
        guard let data = try? Data(contentsOf: readingFile) else { return false }
        return (try? JSONDecoder().decode(Reading.self, from: data))?.read == true
    }

    /// The whole read waiting for the app, if any.
    func waiting() -> Read? {
        guard let data = try? Data(contentsOf: readFile) else { return nil }
        return try? JSONDecoder().decode(Read.self, from: data)
    }

    static func validInstant(_ value: String) -> Bool {
        guard value.count <= 40 else { return false }
        let precise = ISO8601DateFormatter()
        precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return precise.date(from: value) != nil || ISO8601DateFormatter().date(from: value) != nil
    }

    /// A whole number sent as one, not a flag or a fraction.
    static func whole(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              NSNumber(value: number.intValue) == number else { return nil }
        return number.intValue
    }

    func handle(_ payload: [String: Any]) -> [String: Any] {
        guard Self.whole(payload["protocolVersion"]) == TraceKeepACopyMailbox.protocolVersion else {
            return ["ok": false, "error": "unsupported"]
        }
        switch payload["type"] as? String {
        case Self.statusMessage:
            if !reading { try? FileManager.default.removeItem(at: partsFile) }
            return ["ok": true, "read": reading]
        case Self.readMessage:
            return take(payload)
        default:
            return ["ok": false, "error": "unknown_message_type"]
        }
    }

    /// One part of a whole read. Kept only while the app says yes; the last
    /// part writes the read for the app.
    private func take(_ payload: [String: Any]) -> [String: Any] {
        guard reading else {
            try? FileManager.default.removeItem(at: partsFile)
            return ["ok": false, "error": "off"]
        }
        guard let readAt = payload["readAt"] as? String, Self.validInstant(readAt),
              let part = Self.whole(payload["part"]), let parts = Self.whole(payload["parts"]),
              (1...Self.maxParts).contains(parts), (0..<parts).contains(part),
              let ids = payload["workIds"] as? [String], ids.count <= Self.maxPartWorks,
              ids.allSatisfy({ TraceKeepACopyMailbox.validWork($0) }) else {
            return ["ok": false, "error": "invalid_request"]
        }
        var read: Parts
        if part == 0 {
            read = Parts(readAt: readAt, parts: parts, workIds: ids)
        } else {
            // A part out of turn: the read is sent again from its first part.
            guard let data = try? Data(contentsOf: partsFile),
                  let kept = try? JSONDecoder().decode(Parts.self, from: data),
                  kept.readAt == readAt, kept.parts == parts else {
                try? FileManager.default.removeItem(at: partsFile)
                return ["ok": false, "error": "out_of_order"]
            }
            read = kept
            read.workIds += ids
        }
        guard Set(read.workIds).count <= Self.maxWorks else {
            try? FileManager.default.removeItem(at: partsFile)
            return ["ok": false, "error": "invalid_request"]
        }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            if part + 1 < parts {
                try JSONEncoder().encode(read).write(to: partsFile, options: Self.writeOptions)
                return ["ok": true, "nextPart": part + 1]
            }
            var seen: Set<String> = []
            let whole = Read(readAt: readAt, workIds: read.workIds.filter { seen.insert($0).inserted })
            try JSONEncoder().encode(whole).write(to: readFile, options: Self.writeOptions)
            try? FileManager.default.removeItem(at: partsFile)
            return ["ok": true, "saved": true]
        } catch {
            return ["ok": false, "error": "storage_unavailable"]
        }
    }
}
