import { REQUEST_TIMEOUT_MS } from "./ao3-history-import.mjs";
import { KEEP_ALIVE_PORT, OFFSCREEN_TARGET, fromOffscreenAnswer, requestAO3, type OffscreenAnswer } from "./keep-a-copy-fetch.mjs";
import {
  KEEP_A_COPY_KEY,
  KEEP_A_COPY_MESSAGE,
  KeepACopy,
  MAX_FILE_BYTES,
  MAX_PAGE_CHARS,
  readWorkPage,
  type Fetched,
  type AO3Wait,
  type KeepState,
  type SaveState,
  type Scope,
  type Settings,
  type Trigger,
} from "./keep-a-copy.mjs";
import type { Turn } from "./keep-a-copy-turns.mjs";
import { IndexedDbKeepStore, PACER_KEY, withDevicePacer } from "./keep-a-copy-store.mjs";

type KeepMessage = (typeof KEEP_A_COPY_MESSAGE)[keyof typeof KEEP_A_COPY_MESSAGE];
const MESSAGES: readonly string[] = /* @__PURE__ */ Object.values(KEEP_A_COPY_MESSAGE);

const TRIGGERS: readonly (Trigger | "visit")[] = ["bookmark", "later", "subscribe", "kudos", "open", "visit"];
const FILE_TIMEOUT_MS = 120_000;
const SETTLE_WAIT_MS = 20_000;
const ALARM = "keep-a-copy";
const BADGE_COLOR = "#B3201B";
const TIMER_MAX_MS = 25_000;

interface DownloadItem {
  id: number;
  url: string;
  filename: string;
  state: "in_progress" | "interrupted" | "complete";
  byExtensionId?: string;
}

type DownloadDelta = { id: number; state?: { current?: string } };

export interface Extension {
  runtime: {
    id: string;
    sendMessage(message: unknown): Promise<unknown>;
    onConnect: { addListener(listener: (port: { name: string; onMessage: { addListener(listener: () => void): void } }) => void): void };
    onStartup?: { addListener(listener: () => void): void };
    onMessage: { addListener(listener: (message: unknown, sender: { id?: string; url?: string }, respond: (value: unknown) => void) => boolean | void): void };
  };
  storage: { local: { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> } };
  action?: {
    setBadgeText(details: { text: string }): Promise<void> | void;
    setBadgeBackgroundColor?(details: { color: string }): Promise<void> | void;
  };
  alarms: {
    create(name: string, info: { periodInMinutes: number }): void;
    get?(name: string): Promise<unknown>;
    clear?(name: string): unknown;
    onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
  };
  downloads?: {
    download(options: { url: string; filename: string; conflictAction: "overwrite" | "uniquify"; saveAs: false }): Promise<number>;
    search(query: { id: number } | { url: string }): Promise<DownloadItem[]>;
    removeFile(id: number): Promise<void>;
    cancel(id: number): Promise<void>;
    erase(query: { id: number }): Promise<unknown>;
    setUiOptions?(options: { enabled: boolean }): Promise<void>;
    onChanged: { addListener(listener: (delta: DownloadDelta) => void): void; removeListener(listener: (delta: DownloadDelta) => void): void };
  };
  offscreen?: OffscreenApi;
}

interface OffscreenApi {
  createDocument(options: { url: string; reasons: string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
  hasDocument?(): Promise<boolean>;
}

export function offscreenKeeper(api: OffscreenApi, url = "offscreen.html") {
  let creating: Promise<void> | null = null;
  const open = async () => (await api.hasDocument?.().catch(() => false)) ?? false;
  return {
    async ensure(): Promise<void> {
      if (await open()) return;
      creating ??= api.createDocument({
        url, reasons: ["BLOBS"], justification: "Holds a downloaded AO3 file while it is saved.",
      }).catch((error: unknown) => {
        if (!/single offscreen/i.test(String(error))) throw error;
      }).finally(() => {
        creating = null;
      });
      await creating;
    },
    async close(): Promise<void> {
      if (!creating && (await open())) await api.closeDocument().catch(() => undefined);
    },
  };
}

export function repeatedMessage(max = 100): (id: unknown) => boolean {
  const seen: string[] = [];
  return (id) => {
    if (typeof id !== "string" || id.length === 0 || id.length > 64) return false;
    if (seen.includes(id)) return true;
    seen.push(id);
    if (seen.length > max) seen.shift();
    return false;
  };
}

const normalPath = (path: string) => path.replace(/\\/g, "/");

export function isOurFile(item: DownloadItem | undefined, extensionId: string, filename: string): boolean {
  if (!item || (item.byExtensionId !== undefined && item.byExtensionId !== extensionId)) return false;
  let path = normalPath(item.filename);
  let expected = normalPath(filename);
  if (/^(?:[A-Za-z]:\/|\/\/)/.test(path)) {
    path = path.toLowerCase();
    expected = expected.toLowerCase();
  }
  return path === expected || path.endsWith(`/${expected}`);
}

type Downloads = NonNullable<Extension["downloads"]>;
type DownloadsApi = Pick<Downloads, "search" | "cancel" | "erase" | "removeFile" | "onChanged">;

export async function ownDownload(downloads: Pick<DownloadsApi, "search">, extensionId: string, id: number, handle: string): Promise<DownloadItem | undefined> {
  const ours = (item: DownloadItem | undefined): item is DownloadItem =>
    item !== undefined && item.url === handle && (item.byExtensionId === undefined || item.byExtensionId === extensionId);
  const atId = (await downloads.search({ id }).catch((): DownloadItem[] => []))[0];
  if (ours(atId)) return atId;
  return (await downloads.search({ url: handle }).catch((): DownloadItem[] => [])).find(ours);
}

export function downloadPorts(downloads: DownloadsApi, extensionId: string) {
  const own = (id: number, handle: string) => ownDownload(downloads, extensionId, id, handle);
  const state = (item: DownloadItem, id: number): SaveState => ({ state: item.state, filename: item.filename, ...(item.id !== id ? { downloadId: item.id } : {}) });
  return {
    async settle(id: number, handle: string): Promise<SaveState> {
      const item = await own(id, handle);
      if (!item) return { state: "interrupted", filename: null };
      if (item.state !== "in_progress") return state(item, id);
      await new Promise<void>((resolve) => {
        const listener = (delta: DownloadDelta) => {
          if (delta.id === item.id && delta.state?.current && delta.state.current !== "in_progress") done();
        };
        const done = () => {
          clearTimeout(timer);
          downloads.onChanged.removeListener(listener);
          resolve();
        };
        const timer = setTimeout(done, SETTLE_WAIT_MS);
        downloads.onChanged.addListener(listener);
      });
      const after = await own(item.id, handle);
      return after ? state(after, id) : { state: "interrupted", filename: null };
    },
    async cancel(id: number, handle: string): Promise<void> {
      const item = await own(id, handle);
      if (!item) return;
      await downloads.cancel(item.id).catch(() => undefined);
      await downloads.erase({ id: item.id }).catch(() => undefined);
    },
    async remove(id: number, filename: string, url?: string): Promise<void> {
      if (url === undefined) return;
      const item = await own(id, url);
      if (!item || !isOurFile(item, extensionId, filename)) return;
      await downloads.removeFile(item.id).catch(() => undefined);
      await downloads.erase({ id: item.id });
    },
  };
}

export async function ensureAlarm(alarms: Extension["alarms"], name: string, periodInMinutes: number): Promise<void> {
  const existing = await alarms.get?.(name).catch(() => undefined);
  if (!existing) alarms.create(name, { periodInMinutes });
}

export interface KeepACopyOptions {
  readonly defaults?: Settings;
  readonly answers?: readonly KeepMessage[];
  readonly idleAlarm?: boolean;
  readonly badge?: boolean;
  readonly scope?: Scope;
  readonly store?: Pick<IndexedDbKeepStore, "read" | "write"> & Partial<Pick<IndexedDbKeepStore, "readCore" | "scopes">>;
  readonly offscreenDocument?: string;
  /** Keep a Copy's side of AO3 turns shared with the rest of this extension. */
  readonly turn?: Turn | null;
  /** Told after a whole read of the reader's AO3 work subscriptions is stored (Trace's own extension). */
  readonly subscriptionsRead?: () => void;
}

export interface KeepACopyInstall {
  readonly engine: KeepACopy;
  scopes(): Promise<readonly string[]>;
  wake(): void;
}

function liveDownloads(extension: Extension): Downloads {
  const api = (): Downloads => {
    const downloads = extension.downloads;
    if (!downloads) throw new Error("downloads_unavailable");
    return downloads;
  };
  return {
    download: (options) => api().download(options),
    search: (query) => api().search(query),
    removeFile: (id) => api().removeFile(id),
    cancel: (id) => api().cancel(id),
    erase: (query) => api().erase(query),
    setUiOptions: (options) => extension.downloads?.setUiOptions?.(options) ?? Promise.resolve(),
    onChanged: {
      addListener: (listener) => api().onChanged.addListener(listener),
      removeListener: (listener) => extension.downloads?.onChanged.removeListener(listener),
    },
  };
}

function liveOffscreen(extension: Extension): OffscreenApi {
  const api = (): OffscreenApi => {
    if (!extension.offscreen) throw new Error("offscreen_unavailable");
    return extension.offscreen;
  };
  return {
    createDocument: (options) => api().createDocument(options),
    closeDocument: () => api().closeDocument(),
    hasDocument: async () => (await extension.offscreen?.hasDocument?.()) ?? false,
  };
}

export function installKeepACopy(extension: Extension, options: KeepACopyOptions = {}): KeepACopyInstall {
  const { runtime } = extension;
  const downloads = liveDownloads(extension);
  const answers: readonly string[] = options.answers ?? MESSAGES;
  const idleAlarm = options.idleAlarm ?? true;
  const blobsHere = typeof URL.createObjectURL === "function";

  const offscreen = blobsHere ? null : offscreenKeeper(liveOffscreen(extension), options.offscreenDocument);
  const turn = options.turn ?? null;
  runtime.onConnect.addListener((port) => {
    if (port.name === KEEP_ALIVE_PORT) port.onMessage.addListener(() => undefined);
  });

  const fetchFile = async (url: string, credentials: "omit" | "include"): Promise<Fetched> => {
    if (!offscreen) return requestAO3(url, "file", FILE_TIMEOUT_MS, MAX_FILE_BYTES, credentials);
    try {
      await offscreen.ensure();
      const answer = await runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "fetch", url, timeoutMs: FILE_TIMEOUT_MS, limit: MAX_FILE_BYTES, credentials });
      if (!answer || typeof answer !== "object") return { kind: "failed", code: "network" };
      const fetched = fromOffscreenAnswer(answer as OffscreenAnswer);
      if (fetched.kind === "response" && fetched.handle) void runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "claim", handle: fetched.handle }).catch(() => undefined);
      return fetched;
    } catch {
      return { kind: "failed", code: "network" };
    }
  };

  const { settle, cancel, remove } = downloadPorts(downloads, runtime.id);

  const canHide = () => typeof extension.downloads?.setUiOptions === "function";
  const setUi = (enabled: boolean) => {
    if (canHide()) void downloads.setUiOptions?.({ enabled }).catch(() => undefined);
  };
  setUi(true);

  const indexedDB = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
  const store: Pick<IndexedDbKeepStore, "read" | "write"> & Partial<Pick<IndexedDbKeepStore, "readCore" | "scopes">> = options.store ?? (indexedDB
    ? new IndexedDbKeepStore(indexedDB)
    : {
        read: async (scope) => withDevicePacer(
          (await extension.storage.local.get(`${KEEP_A_COPY_KEY}:${scope}`))[`${KEEP_A_COPY_KEY}:${scope}`],
          (await extension.storage.local.get(`${KEEP_A_COPY_KEY}.${PACER_KEY}`))[`${KEEP_A_COPY_KEY}.${PACER_KEY}`],
        ),
        write: ({ pacer, ...state }: KeepState, _changed, scope) =>
          extension.storage.local.set({ [`${KEEP_A_COPY_KEY}:${scope}`]: state, [`${KEEP_A_COPY_KEY}.${PACER_KEY}`]: pacer }),
      });
  const engine = new KeepACopy({
    clock: Date,
    random: Math.random,
    read: (scope) => store.read(scope),
    ...(store.readCore ? { readCore: (scope: string) => store.readCore?.(scope) ?? store.read(scope) } : {}),
    write: (state, changed, scope) => store.write(state, changed, scope),
    fetchPage: (url, credentials) => requestAO3(url, "text", REQUEST_TIMEOUT_MS, MAX_PAGE_CHARS * 2, credentials),
    fetchFile,
    save: ({ filename, handle, conflict }) => downloads.download({ url: handle, filename, conflictAction: conflict, saveAs: false }),
    settle,
    release(handle) {
      if (!offscreen) URL.revokeObjectURL(handle);
      else void runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "release", handle }).catch(() => undefined);
    },
    cancel,
    remove,
    quiet: (on) => setUi(!on),
    ...(turn ? { turn: () => turn.take(), answered: (wait: AO3Wait | null) => turn.give(wait) } : {}),
    ...(options.subscriptionsRead ? { subscriptionsRead: options.subscriptionsRead } : {}),
  }, options.defaults, options.scope === undefined ? "" : options.scope);

  const repeated = repeatedMessage();
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let alarmOn = false;
  const alarm = (on: boolean) => {
    if (alarmOn === on) return;
    alarmOn = on;
    if (on) void ensureAlarm(extension.alarms, ALARM, 1).catch(() => undefined);
    else void Promise.resolve(extension.alarms.clear?.(ALARM)).catch(() => undefined);
  };
  let badge: string | null = null;
  let marking = Promise.resolve();
  const mark = () => {
    const action = options.badge ? extension.action : undefined;
    if (!action) return;
    marking = marking.then(async () => {
      const text = (await engine.swapping())?.toUpperCase() ?? "";
      if (text === badge) return;
      if (text) await action.setBadgeBackgroundColor?.({ color: BADGE_COLOR });
      await action.setBadgeText({ text });
      badge = text;
    }).catch(() => {
      badge = null;
    });
  };
  const run = async () => {
    if (running) return;
    running = true;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      if (await engine.enabled()) alarm(true);
      const wait = await engine.tick();
      if (wait !== null) timer = setTimeout(() => void run(), Math.max(250, Math.min(wait, TIMER_MAX_MS)));
      else {
        if (!idleAlarm) alarm(false);
        await offscreen?.close();
      }
    } catch {
    } finally {
      running = false;
      mark();
    }
  };

  extension.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void run();
  });
  runtime.onStartup?.addListener(() => void run());

  runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== runtime.id || !message || typeof message !== "object") return;
    const { type } = message as { type?: unknown };
    if (typeof type !== "string" || !answers.includes(type)) return;
    const handle = async (): Promise<unknown> => {
      if (type === KEEP_A_COPY_MESSAGE.page) {
        const { trigger, user, html, workId, id, fromLogin, loaded } = message as { trigger?: unknown; user?: unknown; html?: unknown; workId?: unknown; id?: unknown; fromLogin?: unknown; loaded?: unknown };
        const from = sender.url ? new URL(sender.url) : null;
        if (from?.protocol !== "https:" || from.hostname !== "archiveofourown.org" || !TRIGGERS.includes(trigger as Trigger)) return null;
        if (typeof user === "string" && fromLogin === true) await engine.noteUser(null);
        if (typeof user === "string" || user === null) await engine.noteUser(user);
        const page = typeof html === "string" ? readWorkPage(html) : null;
        if (!repeated(id)) {
          if (page && (typeof workId !== "string" || page.workId === workId)) await engine.notePage(page, trigger as Trigger | "visit", loaded === true);
          else if (!page && typeof workId === "string" && trigger !== "visit") await engine.noteWork(workId, trigger as Trigger);
        }
      } else if (type === KEEP_A_COPY_MESSAGE.settings) {
        await engine.updateSettings((message as { patch?: Partial<Settings> }).patch ?? {});
      } else if (type === KEEP_A_COPY_MESSAGE.backup) {
        const started = await engine.startBackup();
        void run();
        return started;
      } else if (type === KEEP_A_COPY_MESSAGE.stopBackup) {
        await engine.stopBackup();
      } else if (type === KEEP_A_COPY_MESSAGE.resumeBackup) {
        await engine.resumeBackup();
      } else if (type === KEEP_A_COPY_MESSAGE.retrySkipped) {
        await engine.retrySkipped();
      } else if (type === KEEP_A_COPY_MESSAGE.pause) {
        await engine.pause();
      } else if (type === KEEP_A_COPY_MESSAGE.resume) {
        await engine.resume();
      } else if (type !== KEEP_A_COPY_MESSAGE.view) {
        return null;
      }
      void run();
      mark();
      return { ...(await engine.view()), canHideDownloads: canHide() };
    };
    handle().then(respond, () => respond(null));
    return true;
  });

  void run();
  return { engine, scopes: async () => (await store.scopes?.()) ?? [], wake: () => void run() };
}
