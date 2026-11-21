import Foundation
import CryptoKit

enum TraceSafariProviderCodec {
    struct DeviceSession: Equatable {
        let sessionId: String
        let credential: String
        let expiresAt: String
    }

    static func deviceSession(
        sessionId rawSessionId: String,
        credential rawCredential: String,
        expiresAt: String
    ) -> DeviceSession? {
        guard let sessionId = UUID(uuidString: rawSessionId)?.uuidString.lowercased(),
              parseISO8601Date(expiresAt) != nil
        else {
            return nil
        }
        let credential = rawCredential.trimmingCharacters(
            in: .whitespacesAndNewlines
        )
        guard credential.range(
            of: "^trd_v1_[A-Za-z0-9_-]{43}$",
            options: .regularExpression
        ) != nil else {
            return nil
        }
        return DeviceSession(
            sessionId: sessionId,
            credential: credential,
            expiresAt: expiresAt
        )
    }

    struct ImportBinding: Codable, Equatable, Sendable {
        let sessionID: String
        let recordDigest: String
    }

    static func importBinding(session: DeviceSession, now: Date) -> ImportBinding? {
        guard let canonical = deviceSession(sessionId: session.sessionId,
                credential: session.credential, expiresAt: session.expiresAt),
              let expiry = parseISO8601Date(canonical.expiresAt), expiry > now,
              let bytes = try? JSONSerialization.data(withJSONObject: [
                "trace-safari-import-provider-v1", "2", "device_session",
                canonical.sessionId, canonical.credential, canonical.expiresAt
              ], options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return nil }
        return ImportBinding(sessionID: canonical.sessionId,
            recordDigest: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
    }

    static func parseISO8601Date(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    static func isLegacyV060RawAccessToken(_ data: Data) -> Bool {
        guard data.count >= 32, data.count <= 16_384,
              let token = String(data: data, encoding: .utf8)
        else {
            return false
        }
        return token.range(
            of: "^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$",
            options: .regularExpression
        ) != nil
    }
}

enum TraceSafariOnboardingReceipt {
    static let productionAPIOrigin = "https://api.tracefiction.com"
    #if TRACE_INTERNAL_REVIEW && TRACE_NATIVE_DEVELOPMENT_API
    static let developmentAPIOrigin: String = {
        guard let value = Bundle.main.object(forInfoDictionaryKey: "TraceDevelopmentAPIOrigin") else {
            return "https://api.development.example.test"
        }
        return validatedDevelopmentAPIOrigin(value) ?? ""
    }()

    static func validatedDevelopmentAPIOrigin(_ value: Any) -> String? {
        guard let value = value as? String, value.utf8.count <= 253,
              value.range(of: "^https://[a-z0-9]+(?:[a-z0-9.-]*[a-z0-9])?$", options: .regularExpression) != nil,
              let components = URLComponents(string: value), let host = components.host,
              components.scheme == "https", components.user == nil, components.password == nil,
              components.port == nil, components.path.isEmpty, components.query == nil, components.fragment == nil
        else { return nil }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2, !labels.contains("localhost"),
              host.range(of: "^[0-9.]+$", options: .regularExpression) == nil,
              labels.allSatisfy({ $0.range(of: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", options: .regularExpression) != nil })
        else { return nil }
        return value
    }
    #else
    static let developmentAPIOrigin = "https://api.development.example.test"
    #endif

    static func allowsAPIOrigin(_ origin: String) -> Bool {
        if origin == productionAPIOrigin { return true }
        #if TRACE_INTERNAL_REVIEW && TRACE_NATIVE_DEVELOPMENT_API
        return !developmentAPIOrigin.isEmpty && origin == developmentAPIOrigin
        #else
        return false
        #endif
    }
    static let attemptKey = "traceNativeOnboardingAttemptV1"
    static let receiptKey = "traceNativeOnboardingSaveV1"
    static let maximumSaves = 32
    struct Batch: Codable { let version: Int; let saves: [Save] }
    static let previousAttemptKey = "traceNativeOnboardingPreviousAttemptV1"
    struct Attempt: Codable, Equatable {
        let id: String
        let accountID: String
        let apiOrigin: String
        let provider: TraceSafariProviderCodec.ImportBinding
        let startedAt: Double
        let expiresAt: Double
        var measurementAttemptID: String? = nil
        func valid(apiOrigin expectedOrigin: String = productionAPIOrigin) -> Bool {
            UUID(uuidString: id) != nil && !accountID.isEmpty && accountID.utf8.count <= 256 &&
            allowsAPIOrigin(expectedOrigin) &&
            apiOrigin == expectedOrigin && UUID(uuidString: provider.sessionID) != nil &&
            provider.recordDigest.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil &&
            startedAt.isFinite && expiresAt.isFinite && startedAt > 0 &&
            expiresAt > startedAt && expiresAt - startedAt <= 86_400_000
        }
    }
    struct Context: Codable, Equatable {
        let attemptID: String
        let operationID: String
        let initiatedAt: Double
    }
    struct Save: Codable, Equatable {
        let attempt: Attempt
        let context: Context
        let entryID: String
        let workKey: String
        let confirmedAt: Double
        let source: String
        var mode: String? = nil
        static let modes: Set<String> = ["bounded_manual", "normal_automatic"]
        func valid(now: Double, apiOrigin: String = productionAPIOrigin) -> Bool {
            attempt.valid(apiOrigin: apiOrigin) && context.attemptID == attempt.id &&
            UUID(uuidString: context.operationID) != nil && UUID(uuidString: entryID) != nil &&
            workKey.range(of: "^(ao3|ffn):[1-9][0-9]{0,19}$", options: .regularExpression) != nil &&
            ["preflight", "mutation", "reconciliation"].contains(source) &&
            context.initiatedAt.isFinite && confirmedAt.isFinite &&
            context.initiatedAt >= attempt.startedAt && context.initiatedAt <= attempt.expiresAt &&
            confirmedAt >= context.initiatedAt && confirmedAt <= now &&
            now - confirmedAt <= 86_400_000
        }
    }
    static func decode<T: Decodable>(_ type: T.Type, data: Data?) -> T? {
        guard let data, data.count <= 8192 else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }
    static func readSaves(_ data: Data?) -> [Save] {
        guard let data, data.count <= 32768 else { return [] }
        if let batch = try? JSONDecoder().decode(Batch.self, from: data),
           batch.version == 1, batch.saves.count <= maximumSaves { return batch.saves }
        return decode(Save.self, data: data).map { [$0] } ?? []
    }
    static func handle(_ payload: [String: Any], defaults: UserDefaults,
                       provider: TraceSafariProviderCodec.ImportBinding?, now: Double,
                       configuredAPIOrigin: String = productionAPIOrigin) -> [String: Any] {
        let current = decode(Attempt.self, data: defaults.data(forKey: attemptKey))
        let previous = decode(Attempt.self, data: defaults.data(forKey: previousAttemptKey))
        let contextID = (payload["context"] as? [String: Any])?["attemptID"] as? String
        let preparing = payload["type"] as? String == "TRACE_IOS_SAVE_PREPARE"
        let selected = preparing || contextID == current?.id ? current : previous
        guard let attempt = selected, preparing || contextID == attempt.id,
              attempt.valid(apiOrigin: configuredAPIOrigin), now <= attempt.expiresAt + 86_400_000, attempt.provider == provider,
              payload["accountID"] as? String == attempt.accountID,
              payload["apiOrigin"] as? String == attempt.apiOrigin else { return ["ok": false] }
        if payload["type"] as? String == "TRACE_IOS_SAVE_PREPARE" {
            guard now >= attempt.startedAt, now <= attempt.expiresAt else { return ["ok": false] }
            var context: [String: Any] = ["attemptID": attempt.id,
                "operationID": UUID().uuidString.lowercased(), "initiatedAt": now]
            if let measurementID = attempt.measurementAttemptID, UUID(uuidString: measurementID) != nil {
                context["setupAttemptID"] = measurementID.lowercased()
                context["setupAttemptExpiresAt"] = attempt.expiresAt
            }
            return ["ok": true, "context": context]
        }
        guard let raw = payload["context"] as? [String: Any],
              let bytes = try? JSONSerialization.data(withJSONObject: raw),
              let context = decode(Context.self, data: bytes),
              let entryID = payload["entryID"] as? String,
              let workKey = payload["workKey"] as? String,
              let source = payload["source"] as? String else { return ["ok": false] }
        let mode = (payload["mode"] as? String).flatMap { Save.modes.contains($0) ? $0 : nil }
        let save = Save(attempt: attempt, context: context, entryID: entryID,
            workKey: workKey, confirmedAt: now, source: source, mode: mode)
        guard save.valid(now: now, apiOrigin: configuredAPIOrigin) else { return ["ok": false] }
        var saves = readSaves(defaults.data(forKey: receiptKey)).filter {
            $0.valid(now: now, apiOrigin: configuredAPIOrigin) && $0.attempt.accountID == attempt.accountID &&
            $0.attempt.apiOrigin == attempt.apiOrigin && $0.attempt.provider == attempt.provider
        }
        if let prior = saves.first(where: { $0.context.operationID == save.context.operationID }) {
            return ["ok": prior.entryID == save.entryID && prior.workKey == save.workKey]
        }
        if let index = saves.firstIndex(where: { $0.entryID == save.entryID }) { saves[index] = save }
        else { saves.append(save) }
        if saves.count > maximumSaves { saves.removeSubrange(1..<(saves.count - maximumSaves + 1)) }
        guard let data = try? JSONEncoder().encode(Batch(version: 1, saves: saves)) else { return ["ok": false] }
        defaults.set(data, forKey: receiptKey)
        return ["ok": defaults.data(forKey: receiptKey) == data]
    }
}

enum TraceSafariTrackingPreference {
    static let key = "traceSafariTrackingPreferenceV1"
    static let maxAge: Double = 86_400_000
    struct Snapshot: Codable, Equatable {
        let version: Int
        let accountID: String
        let apiOrigin: String
        let provider: TraceSafariProviderCodec.ImportBinding
        let enabled: Bool
        let setAt: Double
        let observedAt: Double
    }

    static func read(defaults: UserDefaults, accountID: String, apiOrigin: String,
                     provider: TraceSafariProviderCodec.ImportBinding?, now: Double) -> Snapshot? {
        guard let data = defaults.data(forKey: key),
              let value = try? JSONDecoder().decode(Snapshot.self, from: data),
              value.version == 1, value.accountID == accountID, !accountID.isEmpty,
              value.apiOrigin == apiOrigin, TraceSafariOnboardingReceipt.allowsAPIOrigin(apiOrigin),
              let provider, value.provider == provider,
              validTimes(setAt: value.setAt, observedAt: value.observedAt, now: now) else { return nil }
        return value
    }

    private static func validTimes(setAt: Double, observedAt: Double, now: Double) -> Bool {
        now.isFinite && setAt.isFinite && observedAt.isFinite && setAt > 0 &&
        setAt <= observedAt && observedAt <= now && now - observedAt <= maxAge
    }

    static func handle(_ payload: [String: Any], defaults: UserDefaults,
                       provider: TraceSafariProviderCodec.ImportBinding?, now: Double,
                       configuredAPIOrigin: String) -> [String: Any] {
        guard let provider, TraceSafariOnboardingReceipt.allowsAPIOrigin(configuredAPIOrigin),
              payload["apiOrigin"] as? String == configuredAPIOrigin else { return ["ok": false] }
        if payload["type"] as? String == "TRACE_IOS_TRACKING_PREFERENCE_PREPARE" {
            return ["ok": true, "provider": ["sessionID": provider.sessionID, "recordDigest": provider.recordDigest]]
        }
        guard payload["type"] as? String == "TRACE_IOS_TRACKING_PREFERENCE",
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let value = try? JSONDecoder().decode(Snapshot.self, from: data),
              value.version == 1, !value.accountID.isEmpty, value.accountID.utf8.count <= 256,
              value.provider == provider,
              validTimes(setAt: value.setAt, observedAt: value.observedAt, now: now),
              now - value.observedAt <= 300_000 else { return ["ok": false] }
        if let previous = read(defaults: defaults, accountID: value.accountID,
                               apiOrigin: configuredAPIOrigin, provider: provider, now: now),
           previous.setAt > value.setAt || previous.observedAt > value.observedAt ||
           (previous.setAt == value.setAt && previous.enabled != value.enabled) {
            return ["ok": false]
        }
        guard let encoded = try? JSONEncoder().encode(value) else { return ["ok": false] }
        defaults.set(encoded, forKey: key)
        return ["ok": true]
    }
}

enum TraceSafariReadinessReport {
    static let cycleKey = "traceSafariReadinessCycleV1"
    static let reportKey = "traceSafariReadinessReportV1"
    static let endedKey = "traceSafariReadinessCycleEndedV1"
    static let prepareMessage = "TRACE_IOS_SAFARI_READINESS_PREPARE"
    static let reportMessage = "TRACE_IOS_SAFARI_READINESS_REPORT"

    struct Cycle: Codable, Equatable {
        let version: Int
        let id: String
        let accountID: String
        let apiOrigin: String
        let provider: TraceSafariProviderCodec.ImportBinding
        let startedAt: Double
        func valid(apiOrigin expected: String) -> Bool {
            version == 1 && UUID(uuidString: id) != nil && !accountID.isEmpty && accountID.utf8.count <= 256 &&
            apiOrigin == expected && TraceSafariOnboardingReceipt.allowsAPIOrigin(expected) &&
            startedAt.isFinite && startedAt > 0
        }
    }
    enum EndReason: String, Codable {
        case providerChanged = "provider_changed"
        case replaced
        case missing
    }
    struct Ended: Codable, Equatable {
        let version: Int
        let id: String
        let reason: EndReason
        let at: Double
    }
    enum CycleState: Equatable {
        case answered(Report)
        case waiting
        case ended(EndReason)
    }
    enum Answer: String, Codable { case positive, blocker, unknown }
    enum Result: String, Codable { case ready, notReady = "not_ready", unknown }
    struct Component: Codable, Equatable {
        let answer: Answer
        let reason: String
        let observedAt: Double
    }
    struct Components: Codable, Equatable {
        let websiteAccess: Component
        let scriptRegistration: Component
        let account: Component
        let automaticSaving: Component
        var all: [Component] { [websiteAccess, scriptRegistration, account, automaticSaving] }
    }
    struct Report: Codable, Equatable {
        let version: Int
        let apiOrigin: String
        let provider: TraceSafariProviderCodec.ImportBinding
        let cycleID: String?
        let accountID: String?
        let observedAt: Double
        let result: Result
        let components: Components
    }

    static func result(of components: Components) -> Result {
        if components.account.reason == "changed" { return .unknown }
        let answers = components.all.map(\.answer)
        if answers.allSatisfy({ $0 == .positive }) { return .ready }
        return answers.contains(.blocker) ? .notReady : .unknown
    }

    private static func coherent(_ report: Report, now: Double) -> Bool {
        report.version == 1 && report.result == result(of: report.components) &&
        report.observedAt.isFinite && report.observedAt > 0 && report.observedAt <= now &&
        report.components.all.allSatisfy {
            $0.observedAt.isFinite && $0.observedAt > 0 && $0.observedAt <= report.observedAt &&
            $0.reason.range(of: "^[a-z_]{1,48}$", options: .regularExpression) != nil
        } &&
        (report.components.account.answer == .positive
            ? !(report.accountID ?? "").isEmpty && (report.accountID ?? "").utf8.count <= 256
            : report.accountID == nil) &&
        (report.cycleID == nil || UUID(uuidString: report.cycleID ?? "") != nil)
    }

    @discardableResult
    static func startCycle(defaults: UserDefaults, accountID: String, apiOrigin: String,
                           provider: TraceSafariProviderCodec.ImportBinding, now: Double) -> Cycle? {
        let cycle = Cycle(version: 1, id: UUID().uuidString.lowercased(), accountID: accountID,
            apiOrigin: apiOrigin, provider: provider, startedAt: now)
        guard cycle.valid(apiOrigin: apiOrigin), let data = try? JSONEncoder().encode(cycle) else { return nil }
        defaults.set(data, forKey: cycleKey)
        return defaults.data(forKey: cycleKey) == data ? cycle : nil
    }

    static func currentCycle(defaults: UserDefaults, apiOrigin: String,
                             provider: TraceSafariProviderCodec.ImportBinding?) -> Cycle? {
        guard let provider, let data = defaults.data(forKey: cycleKey), data.count <= 4096,
              let cycle = try? JSONDecoder().decode(Cycle.self, from: data),
              cycle.valid(apiOrigin: apiOrigin), cycle.provider == provider else { return nil }
        return cycle
    }

    static func read(defaults: UserDefaults, cycle: Cycle,
                     provider: TraceSafariProviderCodec.ImportBinding?, now: Double) -> Report? {
        guard let report = latest(defaults: defaults, apiOrigin: cycle.apiOrigin, provider: provider, now: now),
              cycle.valid(apiOrigin: cycle.apiOrigin), cycle.provider == report.provider,
              report.cycleID == cycle.id,
              report.accountID == nil || report.accountID == cycle.accountID,
              report.components.all.allSatisfy({ $0.observedAt >= cycle.startedAt }) else { return nil }
        return report
    }

    static func state(defaults: UserDefaults, cycle: Cycle,
                      provider: TraceSafariProviderCodec.ImportBinding?, now: Double) -> CycleState {
        guard let provider, cycle.provider == provider else { return .ended(.providerChanged) }
        if let data = defaults.data(forKey: endedKey), data.count <= 1024,
           let ended = try? JSONDecoder().decode(Ended.self, from: data),
           ended.version == 1, ended.id == cycle.id { return .ended(ended.reason) }
        guard let data = defaults.data(forKey: cycleKey), data.count <= 4096,
              let stored = try? JSONDecoder().decode(Cycle.self, from: data) else { return .ended(.missing) }
        guard stored.id == cycle.id else { return .ended(.replaced) }
        if let report = read(defaults: defaults, cycle: cycle, provider: provider, now: now) {
            return .answered(report)
        }
        return .waiting
    }

    private static func noteEndedCycle(defaults: UserDefaults, apiOrigin: String,
                                       provider: TraceSafariProviderCodec.ImportBinding, now: Double) {
        guard let data = defaults.data(forKey: cycleKey), data.count <= 4096,
              let stored = try? JSONDecoder().decode(Cycle.self, from: data),
              stored.valid(apiOrigin: apiOrigin), stored.provider != provider else { return }
        if let previous = defaults.data(forKey: endedKey),
           let ended = try? JSONDecoder().decode(Ended.self, from: previous), ended.id == stored.id { return }
        if let encoded = try? JSONEncoder().encode(
            Ended(version: 1, id: stored.id, reason: .providerChanged, at: now)) {
            defaults.set(encoded, forKey: endedKey)
        }
    }

    static func latest(defaults: UserDefaults, apiOrigin: String,
                       provider: TraceSafariProviderCodec.ImportBinding?, now: Double) -> Report? {
        guard let provider, let data = defaults.data(forKey: reportKey), data.count <= 8192,
              let report = try? JSONDecoder().decode(Report.self, from: data),
              report.apiOrigin == apiOrigin, TraceSafariOnboardingReceipt.allowsAPIOrigin(apiOrigin),
              report.provider == provider, coherent(report, now: now) else { return nil }
        return report
    }

    static func handle(_ payload: [String: Any], defaults: UserDefaults,
                       provider: TraceSafariProviderCodec.ImportBinding?, now: Double,
                       configuredAPIOrigin: String) -> [String: Any] {
        guard let provider, TraceSafariOnboardingReceipt.allowsAPIOrigin(configuredAPIOrigin),
              payload["apiOrigin"] as? String == configuredAPIOrigin else { return ["ok": false] }
        noteEndedCycle(defaults: defaults, apiOrigin: configuredAPIOrigin, provider: provider, now: now)
        let cycle = currentCycle(defaults: defaults, apiOrigin: configuredAPIOrigin, provider: provider)
        if payload["type"] as? String == prepareMessage {
            var response: [String: Any] = ["ok": true,
                "provider": ["sessionID": provider.sessionID, "recordDigest": provider.recordDigest]]
            if let cycle { response["cycle"] = ["id": cycle.id, "accountID": cycle.accountID] }
            return response
        }
        guard payload["type"] as? String == reportMessage,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let report = try? JSONDecoder().decode(Report.self, from: data),
              report.provider == provider, coherent(report, now: now) else { return ["ok": false] }
        guard report.cycleID == cycle?.id else { return ["ok": false, "error": "stale_cycle"] }
        if let cycle {
            guard report.accountID == nil || report.accountID == cycle.accountID,
                  report.components.all.allSatisfy({ $0.observedAt >= cycle.startedAt })
            else { return ["ok": false] }
        }
        if let previous = latest(defaults: defaults, apiOrigin: configuredAPIOrigin, provider: provider, now: now),
           previous.cycleID == report.cycleID, previous.observedAt > report.observedAt {
            return ["ok": false]
        }
        guard let encoded = try? JSONEncoder().encode(report) else { return ["ok": false] }
        defaults.set(encoded, forKey: reportKey)
        return ["ok": defaults.data(forKey: reportKey) == encoded]
    }
}

enum TraceSafariProviderBoundMessages {
    static let types: Set<String> = [
        "TRACE_IOS_SAVE_PREPARE", "TRACE_IOS_SAVE_CONFIRMED",
        "TRACE_IOS_TRACKING_PREFERENCE_PREPARE", "TRACE_IOS_TRACKING_PREFERENCE",
        TraceSafariReadinessReport.prepareMessage, TraceSafariReadinessReport.reportMessage,
    ]

    static func respond(to payload: [String: Any], type: String, defaults: UserDefaults,
                        session: TraceSafariProviderCodec.DeviceSession, now: Date,
                        configuredAPIOrigin: String) -> [String: Any] {
        guard types.contains(type) else { return ["ok": false] }
        let provider = TraceSafariProviderCodec.importBinding(session: session, now: now)
        let milliseconds = now.timeIntervalSince1970 * 1000
        if type.hasPrefix("TRACE_IOS_SAFARI_READINESS") {
            return TraceSafariReadinessReport.handle(payload, defaults: defaults, provider: provider,
                now: milliseconds, configuredAPIOrigin: configuredAPIOrigin)
        }
        if type.hasPrefix("TRACE_IOS_TRACKING_PREFERENCE") {
            return TraceSafariTrackingPreference.handle(payload, defaults: defaults, provider: provider,
                now: milliseconds, configuredAPIOrigin: configuredAPIOrigin)
        }
        return TraceSafariOnboardingReceipt.handle(payload, defaults: defaults, provider: provider,
            now: milliseconds, configuredAPIOrigin: configuredAPIOrigin)
    }
}
