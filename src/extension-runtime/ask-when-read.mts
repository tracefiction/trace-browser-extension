import { PRIVATE_RECORD_KEYS, type PrivateRecordDatabase } from "./private-database.mjs";

const KEEP_MS = 24 * 60 * 60 * 1_000;
const MAX_STORIES = 50;
const WAIT_MS = 1_000;

interface Kept {
  readonly accountId: string;
  readonly workKey: string;
  readonly entryId: string;
  readonly until: number;
}

interface Change<T> {
  readonly stories: readonly Kept[];
  readonly answer: T;
}

function stored(value: unknown): readonly unknown[] {
  const stories = (value as { stories?: unknown } | null)?.stories;
  return Array.isArray(stories) ? stories : [];
}

function current(value: unknown, now: number): value is Kept {
  const { accountId, workKey, entryId, until } = (value ?? {}) as Partial<Kept>;
  return typeof accountId === "string" && typeof workKey === "string" && typeof entryId === "string" &&
    typeof until === "number" && now <= until && until <= now + KEEP_MS;
}

/** Stories Trace said to ask "When did you read it?" about. If storage fails or is slow, it doesn't ask. */
export class AskWhenRead {
  readonly #database: PrivateRecordDatabase;
  readonly #clock: { now(): number };
  readonly #waitMs: number;
  #slow = false;
  #tail: Promise<unknown> = Promise.resolve();
  // Removals that storage refused, so they still count.
  #removed = new Set<string>();
  #cleared = false;

  constructor(database: PrivateRecordDatabase, clock: { now(): number } = Date, waitMs = WAIT_MS) {
    this.#database = database;
    this.#clock = clock;
    this.#waitMs = waitMs;
  }

  note(
    accountId: string,
    workKey: string,
    entryId: string,
    ask: boolean | undefined,
    signedIn: () => boolean = () => true,
  ): Promise<void> {
    if (ask !== true) return this.forget(workKey);
    return this.#update((stories, now) => ({
      stories: !signedIn() ? stories : [
        ...stories.filter((story) => story.workKey !== workKey),
        { accountId, workKey, entryId, until: now + KEEP_MS },
      ].slice(-MAX_STORIES),
      answer: undefined,
    }), undefined, workKey);
  }

  /** Until when to ask about each of the account's stories. */
  read(accountId: string): Promise<(workKey: string, entryId: string | undefined) => number | undefined> {
    return this.#update<readonly Kept[]>((stories) => ({
      stories,
      answer: stories.filter((story) => story.accountId === accountId),
    }), []).then((stories) => (workKey, entryId) =>
      stories.find((story) => story.workKey === workKey && story.entryId === entryId)?.until);
  }

  forget(workKey: string): Promise<void> {
    return this.#update((stories) => ({
      stories: stories.filter((story) => story.workKey !== workKey),
      answer: undefined,
    }), undefined, workKey);
  }

  clear(): Promise<void> {
    return this.#update(() => ({ stories: [], answer: undefined }), undefined, null);
  }

  #update<T>(
    change: (stories: readonly Kept[], now: number) => Change<T>,
    otherwise: T,
    removes?: string | null,
  ): Promise<T> {
    const operation = this.#tail.then(async () => {
      try {
        const now = this.#clock.now();
        const before = stored(await this.#database.get(PRIVATE_RECORD_KEYS.askWhenRead));
        const kept = this.#cleared
          ? []
          : before.filter((story): story is Kept => current(story, now) && !this.#removed.has(story.workKey));
        const { stories, answer } = change(kept, now);
        if (stories.length !== before.length || stories.some((story, index) => story !== before[index])) {
          if (stories.length === 0) await this.#database.delete(PRIVATE_RECORD_KEYS.askWhenRead);
          else await this.#database.put(PRIVATE_RECORD_KEYS.askWhenRead, { version: 1, stories });
        }
        this.#removed.clear();
        this.#cleared = false;
        return answer;
      } catch {
        if (removes === null) this.#cleared = true;
        else if (removes !== undefined) this.#removed.add(removes);
        return otherwise;
      }
    });
    this.#tail = operation;
    return this.#inTime(operation, otherwise);
  }

  // The work carries on in order; only the wait is cut short.
  #inTime<T>(operation: Promise<T>, otherwise: T): Promise<T> {
    void operation.then(() => {
      if (this.#tail === operation) this.#slow = false;
    });
    if (this.#slow) return Promise.resolve(otherwise);
    return new Promise((resolve) => {
      const timer = globalThis.setTimeout(() => {
        this.#slow = true;
        resolve(otherwise);
      }, this.#waitMs);
      void operation.then((answer) => {
        globalThis.clearTimeout(timer);
        resolve(answer);
      });
    });
  }
}
