import type { AO3Wait } from "./keep-a-copy.mjs";

/**
 * On Chrome, Edge and Firefox, Keep a Copy and the History import both ask
 * AO3 for pages from the background. They take turns, so AO3 sees one
 * reader's pace, and a stop AO3 gives one holds the other. Safari takes these
 * turns through the app instead.
 *
 * A turn lasts until its answer is in. Then the other waits the usual gap. One
 * kept waiting by a turn goes before the one that had it asks again.
 */
export const TURN_MAX_MS = 150_000;
export const HANDOVER_MS = 6_000;
export const OWED_MS = 20_000;
const STOP_MAX_MS = 24 * 60 * 60 * 1_000;
const SHARED_STOPS: readonly AO3Wait["code"][] = ["challenge", "forbidden", "slow_down", "wrong_host"];

export type TurnWait = { readonly code: AO3Wait["code"]; readonly until: number } | null;

/** One party's side of the turns. */
export interface Turn {
  /** Null to ask AO3 now, or the time to wait until. */
  take(): Promise<number | null>;
  /** The request is answered: hand the turn back, with any stop AO3 gave. */
  give(wait: TurnWait): void;
}

export class BackgroundTurns {
  /** Turns held, by who holds them. */
  readonly #held = new Map<string, number>();
  /** Who was kept waiting by a turn, and since when. They go next. */
  readonly #owed = new Map<string, number>();
  #handover: { readonly by: string; readonly until: number } | null = null;
  #stoppedUntil = 0;

  constructor(private readonly clock: { now(): number }) {}

  /** Null to ask AO3 now, or the time to wait until. */
  take(who: string): number | null {
    const now = this.clock.now();
    if (this.#stoppedUntil > now) return this.#stoppedUntil;
    if (this.#holding(who, now)) {
      if (!this.#owed.has(who)) this.#owed.set(who, now);
      return now + HANDOVER_MS;
    }
    if (this.#handover !== null && this.#handover.by !== who && this.#handover.until > now) return this.#handover.until;
    if (this.#behind(who, now)) return now + HANDOVER_MS;
    this.#held.set(who, now + TURN_MAX_MS);
    this.#owed.delete(who);
    return null;
  }

  /** The request is answered: hand the turn back, with any stop AO3 gave. */
  release(who: string, wait: TurnWait): void {
    if (!this.#held.delete(who)) return;
    const now = this.clock.now();
    if (wait !== null && SHARED_STOPS.includes(wait.code) && wait.until > now) {
      this.#stoppedUntil = Math.max(this.#stoppedUntil, Math.min(wait.until, now + STOP_MAX_MS));
    }
    this.#handover = { by: who, until: now + HANDOVER_MS };
  }

  /** Who's side of the turns, for Keep a Copy or the History import. */
  of(who: string): Turn {
    return { take: async () => this.take(who), give: (wait) => this.release(who, wait) };
  }

  /** Someone other than who holds a turn. */
  #holding(who: string, now: number): boolean {
    for (const [party, until] of this.#held) if (party !== who && until > now) return true;
    return false;
  }

  /** Someone else was kept waiting before who was, and hasn't had a turn. */
  #behind(who: string, now: number): boolean {
    const mine = this.#owed.get(who) ?? Infinity;
    for (const [party, since] of this.#owed) {
      if (now - since > OWED_MS) this.#owed.delete(party);
      else if (party !== who && since < mine) return true;
    }
    return false;
  }
}
