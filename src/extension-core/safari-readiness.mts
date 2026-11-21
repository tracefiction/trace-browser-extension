import { ARCHIVE_ACCESS_CONFIRM_DELAY_MS } from "./archive-readiness.mjs";

export const SAFARI_READINESS_REPORT_VERSION = 1 as const;

export type SafariReadinessAnswer = "positive" | "blocker" | "unknown";

export type WebsiteAccessReason =
  | "allowed"
  | "not_allowed"
  | "partly_allowed"
  | "not_allowed_since_update"
  | "unreadable"
  | "unconfirmed";

export type ScriptRegistrationReason =
  | "registered"
  | "declared"
  | "not_registered"
  | "registration_failed"
  | "unreadable"
  | "pending"
  | "unconfirmed";

export type AccountReason =
  | "connected"
  | "no_account"
  | "reconnect_required"
  | "pending"
  | "unreachable"
  | "changed"
  | "mismatch";

export type AutomaticSavingReason = "on" | "off" | "unreadable";

export interface SafariReadinessComponent<Reason extends string> {
  readonly answer: SafariReadinessAnswer;
  readonly reason: Reason;
  readonly observedAt: number;
}

export interface SafariReadinessComponents {
  readonly websiteAccess: SafariReadinessComponent<WebsiteAccessReason>;
  readonly scriptRegistration: SafariReadinessComponent<ScriptRegistrationReason>;
  readonly account: SafariReadinessComponent<AccountReason>;
  readonly automaticSaving: SafariReadinessComponent<AutomaticSavingReason>;
}

export type SafariReadinessResult = "ready" | "not_ready" | "unknown";

export interface SafariReadinessReport {
  readonly version: typeof SAFARI_READINESS_REPORT_VERSION;
  readonly observedAt: number;
  readonly result: SafariReadinessResult;
  readonly components: SafariReadinessComponents;
  readonly accountId?: string;
}

export interface SafariWebsiteAccessReading {
  readonly complete: boolean | null;
  readonly granted: number | null;
}

export type SafariReadinessAccount =
  | { readonly state: "connected"; readonly session: string; readonly accountId: string }
  | { readonly state: "no_account" | "reconnect_required" | "pending" | "unreachable" | "changed" };

export interface SafariReadinessPreparation {
  readonly provider: unknown;
  readonly cycle: { readonly id: string; readonly accountId: string | null } | null;
}

export interface SafariReadinessPorts {
  prepare(): Promise<SafariReadinessPreparation | null>;
  deliver(
    report: SafariReadinessReport,
    preparation: SafariReadinessPreparation,
  ): Promise<"stored" | "stale_cycle" | "refused">;
  websiteAccess(): Promise<SafariWebsiteAccessReading>;
  allowedBeforeUpdate?(): Promise<boolean>;
  scriptRegistration(): Promise<ScriptRegistrationReason>;
  account(): Promise<SafariReadinessAccount>;
  session(): string | null;
  automaticSaving(): Promise<"on" | "off" | "unknown">;
  wait(ms: number): Promise<void>;
  now(): number;
}

export type SafariReadinessOutcome =
  | { readonly kind: "delivered"; readonly report: SafariReadinessReport }
  | { readonly kind: "no_provider" }
  | { readonly kind: "refused"; readonly report: SafariReadinessReport };

const ANSWERS: Readonly<Record<string, SafariReadinessAnswer>> = Object.freeze({
  allowed: "positive", not_allowed: "blocker", partly_allowed: "blocker", not_allowed_since_update: "blocker",
  registered: "positive", declared: "positive", not_registered: "blocker", registration_failed: "blocker",
  connected: "positive", no_account: "blocker", reconnect_required: "blocker",
  on: "positive", off: "blocker",
});

function component<Reason extends string>(reason: Reason, observedAt: number): SafariReadinessComponent<Reason> {
  return Object.freeze({ answer: ANSWERS[reason] ?? "unknown", reason, observedAt });
}

export function safariReadinessResult(components: SafariReadinessComponents): SafariReadinessResult {
  if (components.account.reason === "changed") return "unknown";
  const answers = [
    components.websiteAccess, components.scriptRegistration, components.account, components.automaticSaving,
  ].map(({ answer }) => answer);
  if (answers.every((answer) => answer === "positive")) return "ready";
  return answers.includes("blocker") ? "not_ready" : "unknown";
}

const MAX_PASSES = 3;

export class SafariReadinessService {
  readonly #ports: SafariReadinessPorts;
  #running: Promise<SafariReadinessOutcome> | null = null;
  #askedAgain = false;

  constructor(ports: SafariReadinessPorts) {
    this.#ports = ports;
  }

  report(): Promise<SafariReadinessOutcome> {
    if (this.#running !== null) {
      this.#askedAgain = true;
      return this.#running;
    }
    const running = (async () => {
      let outcome: SafariReadinessOutcome = { kind: "no_provider" };
      for (let pass = 0; pass < MAX_PASSES; pass += 1) {
        this.#askedAgain = false;
        const once = await this.#reportOnce();
        outcome = once.outcome;
        if (!once.again && !this.#askedAgain) break;
      }
      return outcome;
    })().finally(() => {
      this.#running = null;
    });
    this.#running = running;
    return running;
  }

  async #reportOnce(): Promise<{ outcome: SafariReadinessOutcome; again: boolean }> {
    const preparation = await this.#ports.prepare().catch(() => null);
    if (preparation === null) return { outcome: { kind: "no_provider" }, again: false };

    const account = await this.#ports.account().catch(
      (): SafariReadinessAccount => ({ state: "unreachable" }),
    );
    const accountAt = this.#ports.now();
    const session = this.#ports.session();
    const [websiteAccess, scriptRegistration, automaticSaving] = await Promise.all([
      this.#websiteAccess(),
      this.#ports.scriptRegistration().then(
        (reason) => component(reason, this.#ports.now()),
        () => component<ScriptRegistrationReason>("unreadable", this.#ports.now()),
      ),
      this.#ports.automaticSaving().then(
        (value) => component<AutomaticSavingReason>(value === "unknown" ? "unreadable" : value, this.#ports.now()),
        () => component<AutomaticSavingReason>("unreadable", this.#ports.now()),
      ),
    ]);

    let accountReason: AccountReason = account.state;
    if (this.#ports.session() !== session || (account.state === "connected" && account.session !== session)) {
      accountReason = "changed";
    } else if (
      account.state === "connected" && preparation.cycle !== null &&
      preparation.cycle.accountId !== null && preparation.cycle.accountId !== account.accountId
    ) {
      accountReason = "mismatch";
    }
    const components: SafariReadinessComponents = Object.freeze({
      websiteAccess,
      scriptRegistration,
      account: component(accountReason, accountReason === account.state ? accountAt : this.#ports.now()),
      automaticSaving,
    });
    const report: SafariReadinessReport = Object.freeze({
      version: SAFARI_READINESS_REPORT_VERSION,
      observedAt: this.#ports.now(),
      result: safariReadinessResult(components),
      components,
      ...(accountReason === "connected" && account.state === "connected"
        ? { accountId: account.accountId }
        : {}),
    });
    const delivered = await this.#ports.deliver(report, preparation).catch(() => "refused" as const);
    const again = accountReason === "changed" || delivered === "stale_cycle";
    return {
      outcome: delivered === "stored" ? { kind: "delivered", report } : { kind: "refused", report },
      again,
    };
  }

  async #websiteAccess(): Promise<SafariReadinessComponent<WebsiteAccessReason>> {
    const read = (): Promise<SafariWebsiteAccessReading> =>
      this.#ports.websiteAccess().catch(() => ({ complete: null, granted: null }));
    const done = (reason: WebsiteAccessReason) => component(reason, this.#ports.now());
    const first = await read();
    if (first.complete === true) return done("allowed");
    if (first.complete === null) return done("unreadable");
    if (first.granted === null) return done("unconfirmed");
    await this.#ports.wait(ARCHIVE_ACCESS_CONFIRM_DELAY_MS);
    const second = await read();
    if (second.complete === true) return done("allowed");
    if (second.complete === null || second.granted === null) return done("unconfirmed");
    if (second.granted > 0) return done("partly_allowed");
    const before = await (this.#ports.allowedBeforeUpdate?.() ?? Promise.resolve(false)).catch(() => false);
    return done(before === true ? "not_allowed_since_update" : "not_allowed");
  }
}
