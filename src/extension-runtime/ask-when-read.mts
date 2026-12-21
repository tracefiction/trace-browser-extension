// From the latest save of each story; it's about that open, so it stays in memory.
const KEEP_MS = 24 * 60 * 60 * 1_000;

interface Kept {
  readonly accountId: string;
  readonly entryId: string;
  readonly ask: boolean;
  readonly at: number;
}

export class AskWhenRead {
  readonly #kept = new Map<string, Kept>();

  note(accountId: string, workKey: string, entryId: string, ask: boolean | undefined, now = Date.now()): void {
    if (ask === undefined) {
      this.#kept.delete(workKey);
      return;
    }
    this.#kept.set(workKey, { accountId, entryId, ask, at: now });
  }

  read(accountId: string, workKey: string, entryId: string | undefined, now = Date.now()): boolean | undefined {
    const kept = this.#kept.get(workKey);
    if (kept === undefined) return undefined;
    if (kept.accountId !== accountId || kept.entryId !== entryId || now - kept.at > KEEP_MS || now < kept.at) {
      this.#kept.delete(workKey);
      return undefined;
    }
    return kept.ask;
  }

  forget(workKey: string): void {
    this.#kept.delete(workKey);
  }

  clear(): void {
    this.#kept.clear();
  }
}
