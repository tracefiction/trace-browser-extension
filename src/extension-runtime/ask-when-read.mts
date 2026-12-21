// From the latest save of each story; it's about that open, so it stays in memory.
const KEEP_MS = 24 * 60 * 60 * 1_000;

interface Kept {
  readonly accountId: string;
  readonly entryId: string;
  readonly ask: boolean;
  readonly until: number;
}

export class AskWhenRead {
  readonly #kept = new Map<string, Kept>();

  note(accountId: string, workKey: string, entryId: string, ask: boolean | undefined, now = Date.now()): void {
    if (ask === undefined) {
      this.#kept.delete(workKey);
      return;
    }
    this.#kept.set(workKey, { accountId, entryId, ask, until: now + KEEP_MS });
  }

  read(
    accountId: string,
    workKey: string,
    entryId: string | undefined,
    now = Date.now(),
  ): Readonly<{ ask: boolean; until: number }> | undefined {
    const kept = this.#kept.get(workKey);
    if (kept === undefined || entryId === undefined) return undefined;
    if (kept.accountId !== accountId || kept.entryId !== entryId || now > kept.until || now < kept.until - KEEP_MS) {
      this.#kept.delete(workKey);
      return undefined;
    }
    return Object.freeze({ ask: kept.ask, until: kept.until });
  }

  forget(workKey: string): void {
    this.#kept.delete(workKey);
  }

  clear(): void {
    this.#kept.clear();
  }
}
