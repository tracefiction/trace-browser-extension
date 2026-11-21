import type { FirstTapAccount } from "./first-tap-save.mjs";

export const HAND_OVER_BY_RELOADING_THE_PAGE = false;

export type StorySiteAccessReading = Readonly<{
  complete: boolean;
  granted: number;
  total: number;
}>;

export type StorySiteAsk =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "waiting" }>
  | Readonly<{ kind: "unanswered" }>
  | Readonly<{ kind: "returned"; value: unknown }>
  | Readonly<{ kind: "threw" }>;

export type StorySiteAccessView =
  | Readonly<{ state: "waiting" }>
  | Readonly<{ state: "not_asked" }>
  | Readonly<{
      state: "allowed";
      account: "connected" | "missing" | "reconnect_required" | "unknown";
      automaticSaving: "on" | "off" | "unknown";
      handOver: "in_place" | "reload";
    }>
  | Readonly<{ state: "registration_failed" }>
  | Readonly<{ state: "registration_unknown" }>
  | Readonly<{ state: "partial"; granted: number; total: number }>
  | Readonly<{ state: "not_allowed"; automaticSaving: "on" | "off" | "unknown" }>
  | Readonly<{ state: "could_not_ask"; automaticSaving: "on" | "off" | "unknown" }>
  | Readonly<{ state: "not_known" }>;

export interface StorySiteAccessPorts {
  access(): Promise<StorySiteAccessReading | null>;
  registered(): Promise<boolean | null>;
  account(): Promise<FirstTapAccount>;
  automaticSaving(): Promise<"on" | "off" | "unknown">;
  handOver(): Promise<void>;
  registrationSettled?(): Promise<boolean>;
  readonly settleDelaysMs?: readonly number[];
}

export const STORY_SITE_SETTLE_DELAYS_MS: readonly number[] = Object.freeze([300, 700]);

const view = <V extends StorySiteAccessView>(value: V): V => Object.freeze(value);

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class StorySiteAccess {
  readonly #ports: StorySiteAccessPorts;
  readonly #asking = new Set<unknown>();

  constructor(ports: StorySiteAccessPorts) {
    this.#ports = ports;
  }

  asking(popup: unknown): StorySiteAccessView | null {
    if (this.#asking.has(popup)) return null;
    this.#asking.add(popup);
    return view({ state: "waiting" });
  }

  async answered(popup: unknown, ask: StorySiteAsk): Promise<StorySiteAccessView> {
    let outcome: StorySiteAccessView | null = null;
    try {
      outcome = await this.observe(ask);
      return outcome;
    } finally {
      if (outcome?.state !== "waiting") this.#asking.delete(popup);
    }
  }

  closed(popup: unknown): void {
    this.#asking.delete(popup);
  }

  async observe(ask: StorySiteAsk = { kind: "none" }): Promise<StorySiteAccessView> {
    const delays = this.#ports.settleDelaysMs ?? STORY_SITE_SETTLE_DELAYS_MS;
    let reading = await this.#ports.access().catch(() => null);
    if (ask.kind === "returned" && ask.value === true) {
      for (const delay of delays) {
        if (reading?.complete === true) break;
        await pause(delay);
        reading = await this.#ports.access().catch(() => null);
      }
    }
    if (reading?.complete === true) {
      let registered = await this.#ports.registered().catch(() => null);
      if (registered !== true && ask.kind !== "waiting") {
        if (this.#ports.registrationSettled) {
          await this.#ports.registrationSettled().catch(() => false);
          registered = await this.#ports.registered().catch(() => null);
        }
        for (const delay of delays) {
          if (registered === true) break;
          await pause(delay);
          registered = await this.#ports.registered().catch(() => null);
        }
      }
      if (registered === false) return view({ state: "registration_failed" });
      if (registered !== true) return view({ state: "registration_unknown" });
      const [account, automaticSaving] = await Promise.all([
        this.#ports.account().then(
          ({ state }) => state === "verified" ? "connected" as const : state,
          () => "unknown" as const,
        ),
        this.#ports.automaticSaving().catch(() => "unknown" as const),
        this.#ports.handOver().catch(() => undefined),
      ]);
      return view({
        state: "allowed", account, automaticSaving,
        handOver: HAND_OVER_BY_RELOADING_THE_PAGE ? "reload" : "in_place",
      });
    }
    if (reading !== null && reading.granted > 0) {
      return view({ state: "partial", granted: reading.granted, total: reading.total });
    }
    if (ask.kind === "waiting") return view({ state: "waiting" });
    if (ask.kind === "threw") {
      return view({ state: "could_not_ask", automaticSaving: await this.#automaticSaving() });
    }
    if (reading === null) return view({ state: "not_known" });
    if (ask.kind === "none") return view({ state: "not_asked" });
    if (ask.kind === "unanswered") return view({ state: "not_known" });
    if (ask.value !== false) return view({ state: "not_known" });
    return view({ state: "not_allowed", automaticSaving: await this.#automaticSaving() });
  }

  #automaticSaving(): Promise<"on" | "off" | "unknown"> {
    return this.#ports.automaticSaving().catch(() => "unknown" as const);
  }
}
