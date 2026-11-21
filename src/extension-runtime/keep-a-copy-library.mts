import type { AccountOverlay, LibraryOverlayEntry } from "../extension-core/index.mjs";
import { ACCOUNT_PROJECTION_REVISION_KEY } from "./runtime-messages.mjs";
import { KEEP_A_COPY_MESSAGE, type KeepACopy, type LibraryList, type Settings } from "./keep-a-copy.mjs";
import { ensureAlarm, installKeepACopy, type Extension } from "./keep-a-copy-runtime.mjs";

export const KEEP_A_COPY_PREF_KEY = "prefKeepACopyEnabled";
export const LIBRARY_SYNC_ALARM = "trace-keep-a-copy-library";
export const LIBRARY_SYNC_MINUTES = 15;
export const LIBRARY_MAX_ENTRIES = 10_000;
export const LIBRARY_WHOLE_BELOW = 9_500;
export const KEEP_A_COPY_OFFSCREEN_DOCUMENT = "keep-a-copy-offscreen.html";

export const LIBRARY_DEFAULTS: Settings = {
  enabled: false,
  triggers: { bookmark: false, later: false, subscribe: false, kudos: false, open: false },
  weeklyCheck: false,
  format: "epub",
  locked: true,
};

type ReaderStatus = NonNullable<LibraryOverlayEntry["canonicalReaderStatus"]>;

export const KEPT_STATUSES: readonly ReaderStatus[] = ["SAVED", "READING", "CAUGHT_UP", "PAUSED", "FINISHED"];

const FROM_LEGACY: Readonly<Record<LibraryOverlayEntry["status"], ReaderStatus>> = {
  PLANNING: "SAVED",
  READING: "READING",
  PAUSED: "PAUSED",
  COMPLETED: "FINISHED",
  DROPPED: "DROPPED",
};

export function readerStatus(entry: LibraryOverlayEntry): ReaderStatus {
  return entry.canonicalReaderStatus ?? FROM_LEGACY[entry.status];
}

export function publishedChapters(entry: LibraryOverlayEntry): number | null {
  if (!entry.chapters || (entry.catchupState !== "UP" && entry.catchupState !== "BEHIND")) return null;
  return entry.chapters.current + (entry.newChapterCount ?? 0);
}

export interface LibrarySnapshot {
  readonly accountId: string;
  readonly overlay: AccountOverlay;
  readonly libraryCount: number | null;
}

export function libraryList(overlay: AccountOverlay, libraryCount: number | null): LibraryList {
  const keep: { workId: string; chapters: number | null }[] = [];
  const drop: string[] = [];
  for (const [key, entry] of Object.entries(overlay.entries)) {
    const workId = /^ao3:([1-9][0-9]{0,19})$/.exec(key)?.[1];
    if (!workId) continue;
    if (KEPT_STATUSES.includes(readerStatus(entry))) keep.push({ workId, chapters: publishedChapters(entry) });
    else drop.push(workId);
  }
  const whole = libraryCount !== null && libraryCount < LIBRARY_WHOLE_BELOW && Object.keys(overlay.entries).length < LIBRARY_WHOLE_BELOW;
  return { keep, drop, whole };
}

export interface LibraryCopiesDeps {
  readonly engine: Pick<KeepACopy, "updateSettings" | "syncLibrary" | "useScope" | "switchOff">;
  scopes(): Promise<readonly string[]>;
  wake(): void;
  library(refresh: boolean): Promise<LibrarySnapshot | null>;
  readPref(): Promise<boolean>;
  alarm(on: boolean): void;
}

export class TraceLibraryCopies {
  #on = false;
  #tail: Promise<void> = Promise.resolve();
  #changes = 0;

  constructor(private readonly deps: LibraryCopiesDeps) {}

  async start(): Promise<void> {
    const changes = this.#changes;
    const on = await this.deps.readPref().catch(() => null);
    if (on === null || changes !== this.#changes) return;
    await this.#apply(on, false);
  }

  prefChanged(on: boolean): Promise<void> {
    this.#changes += 1;
    return this.#apply(on, true);
  }

  async #apply(on: boolean, refresh: boolean): Promise<void> {
    this.#on = on;
    await this.deps.engine.updateSettings({ enabled: on }).catch((error: unknown) => {
      if (on) throw error;
    });
    this.deps.alarm(on);
    if (on) await this.sync(refresh);
    else for (const scope of await this.deps.scopes().catch(() => [])) await this.deps.engine.switchOff(scope).catch(() => undefined);
  }

  sync(refresh: boolean): Promise<void> {
    return this.#queue(async () => {
      if (!this.#on) return;
      const library = await this.deps.library(refresh).catch(() => null);
      if (library === null) return;
      await this.deps.engine.useScope(library.accountId);
      await this.deps.engine.updateSettings({ enabled: this.#on });
      if (!this.#on) return;
      await this.deps.engine.syncLibrary(libraryList(library.overlay, library.libraryCount));
      this.deps.wake();
    });
  }

  accountLeft(): Promise<void> {
    return this.#queue(() => this.deps.engine.useScope(null));
  }

  #queue(task: () => Promise<void>): Promise<void> {
    const next = this.#tail.then(task);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}

interface TraceExtension extends Extension {
  readonly storage: Extension["storage"] & {
    readonly onChanged: { addListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void };
  };
}

export interface TraceLibrarySource {
  librarySnapshot(refresh: boolean): Promise<LibrarySnapshot | null>;
  whenAccountLeaves(cleanup: () => Promise<void>): void;
}

export function installTraceKeepACopy(extension: TraceExtension, source: TraceLibrarySource): TraceLibraryCopies {
  const { engine, scopes, wake } = installKeepACopy(extension, {
    defaults: LIBRARY_DEFAULTS,
    answers: [KEEP_A_COPY_MESSAGE.page, KEEP_A_COPY_MESSAGE.view],
    idleAlarm: false,
    offscreenDocument: KEEP_A_COPY_OFFSCREEN_DOCUMENT,
    scope: null,
  });
  const copies = new TraceLibraryCopies({
    engine,
    scopes,
    wake,
    library: (refresh) => source.librarySnapshot(refresh),
    readPref: async () => (await extension.storage.local.get(KEEP_A_COPY_PREF_KEY))[KEEP_A_COPY_PREF_KEY] === true,
    alarm(on) {
      if (on) void ensureAlarm(extension.alarms, LIBRARY_SYNC_ALARM, LIBRARY_SYNC_MINUTES).catch(() => undefined);
      else void Promise.resolve(extension.alarms.clear?.(LIBRARY_SYNC_ALARM)).catch(() => undefined);
    },
  });
  source.whenAccountLeaves(() => copies.accountLeft());
  extension.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === LIBRARY_SYNC_ALARM) void copies.sync(true).catch(() => undefined);
  });
  extension.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (KEEP_A_COPY_PREF_KEY in changes) void copies.prefChanged(changes[KEEP_A_COPY_PREF_KEY]?.newValue === true).catch(() => undefined);
    else if (ACCOUNT_PROJECTION_REVISION_KEY in changes) void copies.sync(true).catch(() => undefined);
  });
  void copies.start().catch(() => undefined);
  return copies;
}
