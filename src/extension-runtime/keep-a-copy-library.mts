import type { AccountOverlay, LibraryOverlayEntry } from "../extension-core/index.mjs";
import { ACCOUNT_PROJECTION_REVISION_KEY } from "./runtime-messages.mjs";
import { KEEP_A_COPY_MESSAGE, WORK_PACE_MS, type KeepACopy, type LibraryList, type Settings, type SubscriptionsRead } from "./keep-a-copy.mjs";
import type { KeepACopyFilters, RuleAnswer, SendResult } from "./keep-a-copy-filters.mjs";
import { ensureAlarm, installKeepACopy, type Extension } from "./keep-a-copy-runtime.mjs";
import type { Turn } from "./keep-a-copy-turns.mjs";

export const KEEP_A_COPY_PREF_KEY = "prefKeepACopyEnabled";
export const LIBRARY_SYNC_ALARM = "trace-keep-a-copy-library";
export const LIBRARY_SYNC_MINUTES = 15;
export const LIBRARY_MAX_ENTRIES = 10_000;
export const LIBRARY_WHOLE_BELOW = 9_500;
export const KEEP_A_COPY_OFFSCREEN_DOCUMENT = "keep-a-copy-offscreen.html";
/** When the popup asked for the permission: a grant within this long turns Keep a Copy on, even if the popup has closed. */
export const KEEP_A_COPY_WISH_KEY = "keepACopyWantedAt";
export const KEEP_A_COPY_WISH_MS = 5 * 60_000;
export const KEEP_A_COPY_PREVIEW = "KEEP_A_COPY_PREVIEW";
export const KEEP_A_COPY_PERMISSIONS: readonly string[] = ["downloads", "downloads.ui", "offscreen"];
export const KEEP_A_COPY_PAGE_SCRIPT_ID = "trace-keep-a-copy-page";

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
  if (entry.chaptersPublished !== undefined) return entry.chaptersPublished;
  if (!entry.chapters || (entry.catchupState !== "UP" && entry.catchupState !== "BEHIND")) return null;
  return entry.chapters.current + (entry.newChapterCount ?? 0);
}

export interface LibrarySnapshot {
  readonly accountId: string;
  readonly overlay: AccountOverlay;
  readonly libraryCount: number | null;
  /** The server's switch for Keep a Copy in this extension. Off holds the queue where it is. */
  readonly keepACopy: boolean;
  /** The server's switch for Keep a Copy filters: the account's rule says which works are copied. */
  readonly keepACopyFilters?: boolean;
}

/**
 * The works the queue keeps. With the rule's `works` (Keep a Copy filters),
 * exactly those, and every other AO3 work in the Library stops updating;
 * the list is the rule's whole answer, so a kept work missing from it has
 * left it. Without, every AO3 story in the Library but Dropped.
 */
export function libraryList(overlay: AccountOverlay, libraryCount: number | null, works: readonly string[] | null = null): LibraryList {
  const keep: { workId: string; chapters: number | null }[] = [];
  const drop: string[] = [];
  const ruled = works === null ? null : new Set(works);
  const library = new Map<string, LibraryOverlayEntry>();
  for (const [key, entry] of Object.entries(overlay.entries)) {
    const workId = /^ao3:([1-9][0-9]{0,19})$/.exec(key)?.[1];
    if (!workId) continue;
    library.set(workId, entry);
    const kept = ruled ? ruled.has(workId) : KEPT_STATUSES.includes(readerStatus(entry));
    if (!kept) drop.push(workId);
    else if (!ruled) keep.push({ workId, chapters: publishedChapters(entry) });
  }
  if (ruled) {
    // Works past the overlay's limit are copied too, with no chapter count to watch.
    for (const workId of ruled) {
      const entry = library.get(workId);
      keep.push({ workId, chapters: entry ? publishedChapters(entry) : null });
    }
    return { keep, drop, whole: true };
  }
  const whole = libraryCount !== null && libraryCount < LIBRARY_WHOLE_BELOW && Object.keys(overlay.entries).length < LIBRARY_WHOLE_BELOW;
  return { keep, drop, whole };
}

/** Subscriptions to Keep a Copy's queue: what it needs of the rule and Trace. */
export type SubscriptionsEngine = Pick<KeepACopy, "readSubscriptions" | "subscriptionsRead" | "subscriptionsSent" | "stopSubscriptions">;

export interface LibraryCopiesDeps {
  readonly engine: Pick<KeepACopy, "updateSettings" | "syncLibrary" | "useScope" | "switchOff"> & SubscriptionsEngine;
  scopes(): Promise<readonly string[]>;
  wake(): void;
  library(refresh: boolean): Promise<LibrarySnapshot | null>;
  readPref(): Promise<boolean>;
  alarm(on: boolean): void;
  running?(on: boolean): void;
  released?(): Promise<void>;
  /** Keep a Copy filters: the rule's works for the account, from Trace or kept here. */
  rule?(accountId: string, refresh: boolean): Promise<RuleAnswer>;
  /** Sends a whole read of the reader's AO3 work subscriptions to Trace as the account. */
  sendSubscriptions?(accountId: string, read: SubscriptionsRead): Promise<SendResult>;
  /** The rule's works kept here go. */
  forgetRule?(): Promise<void>;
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
    if (on) {
      await this.sync(refresh);
      return;
    }
    this.deps.running?.(false);
    for (const scope of await this.deps.scopes().catch(() => [])) await this.deps.engine.switchOff(scope).catch(() => undefined);
    await this.deps.forgetRule?.().catch(() => undefined);
    if (!this.#on) await this.deps.released?.().catch(() => undefined);
  }

  sync(refresh: boolean): Promise<void> {
    return this.#queue(async () => {
      if (!this.#on) return;
      const library = await this.deps.library(refresh).catch(() => null);
      if (library === null || !this.#on) return;
      if (!library.keepACopy) {
        await this.deps.engine.useScope(null);
        this.deps.running?.(false);
        return;
      }
      await this.deps.engine.useScope(library.accountId);
      await this.deps.engine.updateSettings({ enabled: this.#on });
      if (!this.#on) return;
      // Unknown (no list kept, Trace not reached) copies as before: every status but Dropped.
      const filters = this.deps.rule;
      const rule: RuleAnswer = library.keepACopyFilters === true && filters
        ? await filters(library.accountId, refresh).catch(() => null)
        : "off";
      if (!this.#on) return;
      const works = rule === null || rule === "off" ? null : rule.works;
      await this.deps.engine.syncLibrary(libraryList(library.overlay, library.libraryCount, works));
      this.deps.running?.(true);
      this.deps.wake();
      if (filters) await this.#subscriptions(library.accountId, rule).catch(() => undefined);
    });
  }

  /**
   * The reader's AO3 work subscriptions, read only while Trace's list says
   * they said yes: a whole read is sent, then the next is due a day later.
   */
  async #subscriptions(accountId: string, rule: RuleAnswer): Promise<void> {
    const { engine } = this.deps;
    if (rule === null) return;
    if (rule === "off" || !rule.readAo3Subscriptions) {
      await engine.stopSubscriptions();
      return;
    }
    const unsent = await engine.subscriptionsRead();
    if (unsent) {
      const sent: SendResult = this.deps.sendSubscriptions ? await this.deps.sendSubscriptions(accountId, unsent).catch((): SendResult => "later") : "later";
      if (sent === "off") await engine.stopSubscriptions();
      else if (sent !== "later") await engine.subscriptionsSent(unsent.readAt);
      return;
    }
    if ((await engine.readSubscriptions()) === "started") this.deps.wake();
  }

  accountLeft(): Promise<void> {
    return this.#queue(async () => {
      this.deps.running?.(false);
      await this.deps.engine.useScope(null);
      await this.deps.forgetRule?.().catch(() => undefined);
    });
  }

  #queue(task: () => Promise<void>): Promise<void> {
    const next = this.#tail.then(task);
    this.#tail = next.catch(() => undefined);
    return next;
  }
}

interface PermissionSet {
  readonly permissions?: readonly string[];
}

export interface PageScriptRegistration {
  readonly id: string;
  readonly matches: readonly string[];
  readonly excludeMatches: readonly string[];
  readonly js: readonly string[];
  readonly runAt: "document_idle";
  readonly persistAcrossSessions: boolean;
}

interface TraceExtension extends Extension {
  readonly runtime: Extension["runtime"] & {
    getManifest?(): { optional_permissions?: readonly string[] };
    getPlatformInfo?(): Promise<{ os?: string }>;
  };
  readonly storage: Extension["storage"] & {
    readonly onChanged: { addListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void };
  };
  readonly permissions?: {
    contains(permissions: PermissionSet): Promise<boolean>;
    remove(permissions: PermissionSet): Promise<boolean>;
    readonly onAdded?: { addListener(listener: (permissions: PermissionSet) => void): void };
    readonly onRemoved?: { addListener(listener: (permissions: PermissionSet) => void): void };
  };
  readonly scripting?: {
    registerContentScripts(scripts: readonly PageScriptRegistration[]): Promise<unknown>;
    unregisterContentScripts(filter: { ids: readonly string[] }): Promise<unknown>;
    getRegisteredContentScripts(filter?: { ids: readonly string[] }): Promise<readonly { id: string }[]>;
  };
}

export interface TraceLibrarySource {
  librarySnapshot(refresh: boolean): Promise<LibrarySnapshot | null>;
  whenAccountLeaves(cleanup: () => Promise<void>): void;
}

export interface TraceKeepACopyOptions {
  /** Keep a Copy's page script on AO3, registered only while it runs. */
  readonly pageScript?: PageScriptRegistration | null;
  /** Keep a Copy's side of AO3 turns shared with the History import. */
  readonly turn?: Turn | null;
  /** Keep a Copy filters: the rule's works, and the AO3 subscriptions sync. */
  readonly filters?: Pick<KeepACopyFilters, "rule" | "sendSubscriptions" | "forget"> | null;
}

export function keepACopyPermissions(manifest: { optional_permissions?: readonly string[] } | undefined): string[] {
  const optional = Array.isArray(manifest?.optional_permissions) ? manifest.optional_permissions : [];
  return KEEP_A_COPY_PERMISSIONS.filter((permission) => optional.includes(permission));
}

export function installTraceKeepACopy(extension: TraceExtension, source: TraceLibrarySource, options: TraceKeepACopyOptions = {}): TraceLibraryCopies {
  const { engine, scopes, wake } = installKeepACopy(extension, {
    defaults: LIBRARY_DEFAULTS,
    answers: [KEEP_A_COPY_MESSAGE.page, KEEP_A_COPY_MESSAGE.view, KEEP_A_COPY_MESSAGE.pause, KEEP_A_COPY_MESSAGE.resume],
    idleAlarm: false,
    offscreenDocument: KEEP_A_COPY_OFFSCREEN_DOCUMENT,
    scope: null,
    ...(options.turn ? { turn: options.turn } : {}),
    // A whole read is sent at once, not on the next alarm.
    subscriptionsRead: () => void copies.sync(false).catch(() => undefined),
  });
  let wanted: string[] = [];
  try {
    wanted = keepACopyPermissions(extension.runtime.getManifest?.());
  } catch {
  }
  const local = extension.storage.local as TraceExtension["storage"]["local"] & { remove?(key: string): Promise<void> };
  const read = async (key: string): Promise<unknown> => (await local.get(key))[key];
  const granted = async (): Promise<boolean> => {
    if (wanted.length === 0) return extension.downloads !== undefined;
    if (!extension.permissions) return false;
    return (await extension.permissions.contains({ permissions: wanted }).catch(() => false)) === true;
  };
  const android = Promise.resolve()
    .then(() => extension.runtime.getPlatformInfo?.())
    .then((info) => info?.os === "android", () => false);
  const wishFresh = async (): Promise<boolean> => {
    const at = await read(KEEP_A_COPY_WISH_KEY).catch(() => null);
    const now = Date.now();
    return typeof at === "number" && at <= now + 60_000 && now - at <= KEEP_A_COPY_WISH_MS;
  };
  const readPref = async (): Promise<boolean> => {
    if ((await read(KEEP_A_COPY_PREF_KEY)) !== true) return false;
    if (!(await android) && (await granted())) return true;
    await local.set({ [KEEP_A_COPY_PREF_KEY]: false }).catch(() => undefined);
    return false;
  };

  const pageScript = options.pageScript ?? null;
  const filters = options.filters ?? null;
  let registration: Promise<void> = Promise.resolve();
  const running = (on: boolean) => {
    const scripting = extension.scripting;
    if (!pageScript || !scripting) return;
    registration = registration.then(async () => {
      const listed = await scripting.getRegisteredContentScripts({ ids: [pageScript.id] }).catch(() => null);
      if (listed === null) return;
      const there = listed.some((script) => script.id === pageScript.id);
      if (on && !there) await scripting.registerContentScripts([pageScript]);
      else if (!on && there) await scripting.unregisterContentScripts({ ids: [pageScript.id] });
    }).catch(() => undefined);
  };

  const copies = new TraceLibraryCopies({
    engine,
    scopes,
    wake,
    library: (refresh) => source.librarySnapshot(refresh),
    readPref,
    alarm(on) {
      if (on) void ensureAlarm(extension.alarms, LIBRARY_SYNC_ALARM, LIBRARY_SYNC_MINUTES).catch(() => undefined);
      else void Promise.resolve(extension.alarms.clear?.(LIBRARY_SYNC_ALARM)).catch(() => undefined);
    },
    running,
    ...(filters ? {
      rule: (accountId: string, refresh: boolean) => filters.rule(accountId, refresh),
      sendSubscriptions: (accountId: string, read: SubscriptionsRead) => filters.sendSubscriptions(accountId, read),
      forgetRule: () => filters.forget(),
    } : {}),
    async released() {
      const permissions = extension.permissions;
      if (wanted.length === 0 || !permissions) return;
      if ((await read(KEEP_A_COPY_PREF_KEY)) === true || (await wishFresh())) return;
      if (!(await permissions.contains({ permissions: ["downloads"] }).catch(() => false))) return;
      await Promise.resolve(extension.downloads?.setUiOptions?.({ enabled: true })).catch(() => undefined);
      await permissions.remove({ permissions: wanted }).catch(() => false);
    },
  });
  let prefTail: Promise<void> = Promise.resolve();
  const prefChanged = () => {
    prefTail = prefTail.then(async () => copies.prefChanged(await readPref().catch(() => false))).catch(() => undefined);
  };
  source.whenAccountLeaves(() => copies.accountLeft());
  extension.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === LIBRARY_SYNC_ALARM) void copies.sync(true).catch(() => undefined);
  });
  extension.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (KEEP_A_COPY_PREF_KEY in changes) prefChanged();
    else if (ACCOUNT_PROJECTION_REVISION_KEY in changes) void copies.sync(true).catch(() => undefined);
  });
  extension.permissions?.onAdded?.addListener((added) => {
    if (!added.permissions?.includes("downloads")) return;
    void (async () => {
      if (!(await wishFresh()) || !(await granted())) return;
      // One write, so nothing reads the wish gone and the switch still off.
      await local.set({ [KEEP_A_COPY_PREF_KEY]: true, [KEEP_A_COPY_WISH_KEY]: null });
    })().catch(() => undefined);
  });
  extension.permissions?.onRemoved?.addListener((removed) => {
    if (!removed.permissions?.some((permission) => wanted.includes(permission))) return;
    void (async () => {
      if ((await read(KEEP_A_COPY_PREF_KEY)) === true) await local.set({ [KEEP_A_COPY_PREF_KEY]: false });
    })().catch(() => undefined);
  });
  extension.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== extension.runtime.id || (message as { type?: unknown } | null)?.type !== KEEP_A_COPY_PREVIEW) return;
    void (async () => {
      const library = await source.librarySnapshot(false).catch(() => null);
      if (library === null) return null;
      // Shown while Keep a Copy is off: asked of Trace each time, and nothing is kept.
      const rule = library.keepACopyFilters === true && filters ? await filters.rule(library.accountId, true, false).catch(() => null) : null;
      const works = rule === null || rule === "off" ? null : rule.works;
      const stories = libraryList(library.overlay, library.libraryCount, works).keep.length;
      return { stories, estimateMs: stories * WORK_PACE_MS };
    })().then(respond, () => respond(null));
    return true;
  });
  void copies.start().catch(() => undefined);
  return copies;
}
