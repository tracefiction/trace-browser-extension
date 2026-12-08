import type {
  AuthenticatedStoryCommandPort,
  StoryCommandEvidence,
  StoryPresence,
  StorySaveMode,
  StoryTrackCommand,
} from "../extension-core/index.mjs";
import { isStorySitePattern } from "./archive-sender.mjs";
import {
  extensionCall,
  type BrowserStorage,
  type BrowserTab,
  type ContentPort,
  type PermissionsPort,
  type RuntimePort,
  type ScriptingPort,
  type TabsPort,
} from "./browser-platform.mjs";
import { isPopupSender } from "./first-story-initiation.mjs";
import {
  FIRST_TAP_COLLECT_MESSAGE,
  FIRST_TAP_MANUAL_MODE_END_MESSAGE,
  FIRST_TAP_MANUAL_MODE_QUERY_MESSAGE,
  FIRST_TAP_MARK_MESSAGE,
  FIRST_TAP_POPUP_PORT,
  FIRST_TAP_STORE_KEY,
  FirstTapSave,
  storySaveModeAtAdmission,
  type FirstTapAccount,
  type FirstTapTapped,
  type FirstTapView,
} from "./first-tap-save.mjs";
import { readStoryMembership, StoryMembershipApi } from "./story-membership.mjs";
import {
  safariAccessAnswer,
  sendAsSignedIn,
  SetupMilestoneApi,
  SetupMilestoneReporter,
  setupStepFromMessage,
  SETUP_STEP_MESSAGE,
  type SetupStep,
} from "./setup-milestones.mjs";
import {
  HAND_OVER_BY_RELOADING_THE_PAGE,
  StorySiteAccess,
  type StorySiteAccessReading,
  type StorySiteAccessView,
  type StorySiteAsk,
} from "./story-site-access.mjs";

export const FIRST_TAP_PAGE_FILES: readonly string[] = Object.freeze([
  "page-manual-mode.js",
  "content-config.js",
  "trace-finish-qualify.min.js",
  "collector.min.js",
]);

export interface FirstTapSession extends AuthenticatedStoryCommandPort {
  accountForThisOpen(): Promise<
    | { readonly state: "verified"; readonly binding: string }
    | { readonly state: "missing" | "reconnect_required" | "unknown" }
  >;
  snapshot(): { readonly accountId: string | null };
  pageBinding(): string | null;
  automaticSaving(): Promise<"on" | "off" | "unknown">;
  saveStoryWithEvidence(
    command: StoryTrackCommand,
    observer?: { beforeWrite?(): Promise<void> | void },
    tabId?: number,
  ): Promise<StoryCommandEvidence>;
  storyPresence(workKey: string): Promise<StoryPresence>;
  attachStoryAdmission(hooks: {
    modeFor(tabId: number, workKey: string): Promise<StorySaveMode | null>;
    pageSaveAdmitted(tabId: number, workKey: string): void;
  }): void;
  attachStoryAbsence?(check: (workKey: string) => Promise<boolean>): void;
  whenAccountLeaves?(cleanup: () => Promise<void>): void;
}

type Environment = Readonly<{
  runtime: RuntimePort;
  tabs: TabsPort;
  permissions: PermissionsPort;
  scripting: ScriptingPort;
  storage: BrowserStorage;
  mode: "callback" | "promise";
  origins: readonly string[];
  registrationIds: readonly string[];
  saveOnOpen: boolean;
  session: FirstTapSession;
  fetch: typeof fetch;
  apiBase: string;
  now?: () => number;
  crypto?: Pick<Crypto, "getRandomValues" | "subtle">;
  registrationSettled?: () => Promise<boolean>;
  accessSettleDelaysMs?: readonly number[];
  setupAttempt?: (accountId: string) => Promise<Readonly<Record<string, unknown>> | undefined>;
}>;

// An Add's one-story absence check gives up quickly and falls back to the full Library read.
const ADD_ABSENCE_TIMEOUT_MS = 3_000;

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export function installFirstTapSave(environment: Environment): () => Promise<void> {
  const { runtime, tabs, permissions, scripting, storage, mode, origins, session } = environment;
  const cryptography = environment.crypto ?? globalThis.crypto;
  const call = <T,>(target: object, method: string, args: unknown[]) =>
    extensionCall<T>(target as Record<string, (...args: unknown[]) => unknown>, method, args, runtime, mode);
  const grantComplete = async (): Promise<boolean | null> => {
    if (origins.length === 0 || typeof permissions.contains !== "function") return null;
    try {
      const answer = await call<unknown>(permissions, "contains", [{ origins: [...origins] }]);
      return typeof answer === "boolean" ? answer : null;
    } catch {
      return null;
    }
  };
  const registered = async (): Promise<boolean | null> => {
    try {
      const current = await call<readonly { readonly id?: string }[]>(scripting, "getRegisteredContentScripts", []);
      const ids = new Set(current.map(({ id }) => id));
      return environment.registrationIds.every((id) => ids.has(id));
    } catch {
      return null;
    }
  };

  const access = async (): Promise<StorySiteAccessReading | null> => {
    const [complete, listed] = await Promise.all([
      grantComplete(),
      typeof permissions.getAll !== "function"
        ? Promise.resolve(null)
        : call<{ readonly origins?: unknown }>(permissions, "getAll", []).then(
            (all) => Array.isArray(all?.origins) ? new Set<unknown>(all.origins) : null,
            () => null,
          ),
    ]);
    if (complete === null && listed === null) return null;
    const granted = listed === null ? 0 : origins.filter((origin) => listed.has(origin)).length;
    return Object.freeze({
      complete: origins.length > 0 && (complete ?? granted === origins.length),
      granted,
      total: origins.length,
    });
  };

  const account = async (): Promise<FirstTapAccount> => {
    const read = await session.accountForThisOpen();
    if (read.state !== "verified") return read;
    const owner = session.snapshot().accountId;
    return typeof owner === "string" && owner.length > 0 && session.pageBinding() === read.binding
      ? Object.freeze({ state: "verified", binding: read.binding, owner })
      : Object.freeze({ state: "unknown" });
  };

  const membershipApi = new StoryMembershipApi(environment.fetch, environment.apiBase);
  // An Add first asks whether the story is already saved. The one-story check answers
  // "absent" without downloading the whole Library; anything else falls back to the full read.
  // It gets a short timeout so a hung request cannot hold up the Add: a timeout is not "absent".
  session.attachStoryAbsence?.((workKey) =>
    readStoryMembership(session, membershipApi, workKey, ADD_ABSENCE_TIMEOUT_MS).then(
      (membership) => membership.kind === "absent",
      () => false,
    ));

  const firstTap = new FirstTapSave({
    saveOnOpen: environment.saveOnOpen === true,
    grantComplete,
    account,
    binding: () => session.pageBinding(),
    automaticSaving: () => session.automaticSaving(),
    async inject(tabId) {
      if (typeof scripting.executeScript !== "function") return false;
      await call(scripting, "executeScript", [{
        target: { tabId, frameIds: [0] },
        files: [...FIRST_TAP_PAGE_FILES],
      }]);
      return true;
    },
    collect: (tabId) => call(tabs, "sendMessage", [tabId, { type: FIRST_TAP_COLLECT_MESSAGE }, { frameId: 0 }]),
    save: (command, observer, tabId) => session.saveStoryWithEvidence(command, observer, tabId),
    presence: (workKey) => session.storyPresence(workKey),
    membership: (workKey) => readStoryMembership(session, membershipApi, workKey),
    async mark(tabId, workKey) {
      await call(tabs, "sendMessage", [tabId, { type: FIRST_TAP_MARK_MESSAGE, workKey }, { frameId: 0 }]);
    },
    async readStore() {
      return (await storage.get(FIRST_TAP_STORE_KEY))[FIRST_TAP_STORE_KEY];
    },
    async writeStore(value) {
      await storage.set({ [FIRST_TAP_STORE_KEY]: value });
    },
    async digest(text) {
      const bytes = await cryptography.subtle.digest("SHA-256", new TextEncoder().encode(text));
      return hex(new Uint8Array(bytes)).slice(0, 32);
    },
    randomSalt: () => hex(cryptography.getRandomValues(new Uint8Array(16))),
    now: environment.now ?? (() => Date.now()),
  });

  session.attachStoryAdmission({
    async modeFor(tabId, workKey) {
      const [grant, scripts] = await Promise.all([grantComplete(), registered()]);
      return storySaveModeAtAdmission({
        injectedForFirstTap: firstTap.injectedFor(tabId, workKey),
        grantComplete: grant,
        registered: scripts,
      });
    },
    pageSaveAdmitted: (_tabId, workKey) => firstTap.pageSaveAdmitted(workKey),
  });

  const savesByItself = async (): Promise<boolean> => {
    const [grant, scripts] = await Promise.all([grantComplete(), registered()]);
    return grant === true && scripts === true;
  };
  const handOver = async (): Promise<void> => {
    if (!(await savesByItself())) return;
    const ids = new Set<number>(firstTap.injectedTabs());
    const storySites = origins.filter(isStorySitePattern);
    if (storySites.length > 0) {
      const open = await call<readonly BrowserTab[]>(tabs, "query", [{ url: storySites }]).catch(
        (): readonly BrowserTab[] => [],
      );
      for (const tab of open) {
        if (typeof tab.id === "number" && Number.isInteger(tab.id)) ids.add(tab.id);
      }
    }
    await Promise.all([...ids].map((tabId) =>
      call(tabs, "sendMessage", [
        tabId,
        { type: FIRST_TAP_MANUAL_MODE_END_MESSAGE, reload: HAND_OVER_BY_RELOADING_THE_PAGE },
        { frameId: 0 },
      ]).catch(() => undefined)));
  };
  const setupMilestones = environment.setupAttempt === undefined ? null : new SetupMilestoneReporter({
    account: () => session.publicationScope()?.accountId ?? null,
    attempt: environment.setupAttempt,
    send: sendAsSignedIn(
      (effect) => session.executeAuthenticated(effect),
      new SetupMilestoneApi(environment.fetch, environment.apiBase),
    ),
    storage: {
      get: (key) => storage.get(key),
      set: (patch) => storage.set(patch),
      remove: (key) => storage.remove(key),
    },
    now: environment.now ?? (() => Date.now()),
  });
  if (setupMilestones !== null) session.whenAccountLeaves?.(() => setupMilestones.clear());
  const setupStep = (step: SetupStep): void => {
    if (setupMilestones === null) return;
    void account().then(
      (read) => read.state === "verified" ? setupMilestones.record(step) : undefined,
    ).catch(() => undefined);
  };
  runtime.onMessage.addListener((message, sender, sendResponse) => {
    if ((message as { readonly type?: unknown } | null)?.type !== SETUP_STEP_MESSAGE) return false;
    const step = sender?.id === runtime.id && isPopupSender(sender, runtime.id)
      ? setupStepFromMessage(message)
      : null;
    if (step !== null) setupStep(step);
    sendResponse({ ok: step !== null });
    return false;
  });

  runtime.onMessage.addListener((message, sender, sendResponse) => {
    if ((message as { readonly type?: unknown } | null)?.type !== FIRST_TAP_MANUAL_MODE_QUERY_MESSAGE) return false;
    if (
      sender?.id !== runtime.id || !Number.isInteger(sender.tab?.id) ||
      (sender.frameId !== undefined && sender.frameId !== 0)
    ) {
      sendResponse({ ok: false });
      return false;
    }
    void savesByItself().then(
      (ready) => sendResponse({ ok: true, manual: !ready, reload: ready && HAND_OVER_BY_RELOADING_THE_PAGE }),
      () => sendResponse({ ok: true, manual: true, reload: false }),
    );
    return true;
  });

  const siteAccess = new StorySiteAccess({
    access,
    registered,
    account,
    automaticSaving: () => session.automaticSaving(),
    handOver,
    ...(environment.registrationSettled ? { registrationSettled: environment.registrationSettled } : {}),
    ...(environment.accessSettleDelaysMs ? { settleDelaysMs: environment.accessSettleDelaysMs } : {}),
  });

  runtime.onConnect?.addListener((port: ContentPort) => {
    if (
      port.name !== FIRST_TAP_POPUP_PORT ||
      !port.sender ||
      port.sender.id !== runtime.id ||
      (port.sender.tab !== undefined && port.sender.tab !== null) ||
      !isPopupSender(port.sender, runtime.id) ||
      (port.sender.frameId !== undefined && port.sender.frameId !== 0)
    ) {
      return;
    }
    let open = true;
    let tapped: FirstTapTapped | null = null;
    const post = (message: {
      view?: FirstTapView; access?: StorySiteAccessView; answered?: number; order?: number; checking?: number;
    }): void => {
      if (!open) return;
      try { port.postMessage(message); } catch { }
    };
    const show = (view: FirstTapView): void => post({ view });
    port.onDisconnect.addListener(() => {
      open = false;
      siteAccess.closed(show);
      firstTap.closed(show);
    });
    port.onMessage.addListener((message) => {
      const request = typeof message === "object" && message !== null
        ? message as {
            readonly command?: unknown; readonly tabId?: unknown; readonly url?: unknown;
            readonly private?: unknown; readonly returned?: unknown; readonly threw?: unknown;
            readonly look?: unknown; readonly order?: unknown;
          }
        : {};
      const answered = Number.isSafeInteger(request.look) ? { answered: request.look as number } : {};
      const order = Number.isSafeInteger(request.order) ? { order: request.order as number } : {};
      if (tapped === null && Number.isInteger(request.tabId) && typeof request.url === "string") {
        tapped = Object.freeze({
          tabId: request.tabId as number,
          url: request.url,
          private: typeof request.private === "boolean" ? request.private : null,
        });
      }
      if (tapped === null) return;

      if (request.command === "access_asking") {
        const waiting = siteAccess.asking(show);
        if (waiting !== null) post({ access: waiting, ...order });
        return;
      }
      const ask: StorySiteAsk | null =
        request.command === "access_check" ? { kind: "none" }
        : request.command === "access_waiting" ? { kind: "waiting" }
        : request.command === "access_unanswered" ? { kind: "unanswered" }
        : request.command !== "access_answered" ? null
        : request.threw === true ? { kind: "threw" }
        : { kind: "returned", value: request.returned };
      if (ask !== null) {
        if (request.command === "access_answered" && order.order !== undefined) post({ checking: order.order });
        const resolves = request.command === "access_answered" || request.command === "access_unanswered";
        void siteAccess.answered(show, ask).then(
          (access) => {
            post({ access, ...answered, ...order });
            const answer = resolves || (request.command === "access_waiting" && access.state === "allowed")
              ? safariAccessAnswer(access)
              : null;
            if (answer !== null) setupStep({ kind: "access_answered", answer });
          },
          () => post({ access: Object.freeze({ state: "not_known" }), ...answered, ...order }),
        );
        return;
      }

      const work = request.command === "open"
        ? firstTap.opened(show, tapped)
        : request.command === "save"
          ? firstTap.opened(show, tapped, { requested: true })
          : request.command === "check"
            ? firstTap.check(show)
            : null;
      if (work === null) return;
      void work.then(
        async (view) => {
          if (view.state !== "automatic") return post({ view, ...answered });
          const allowed = await siteAccess.observe().catch(
            (): StorySiteAccessView => Object.freeze({ state: "not_known" }),
          );
          post({ view, access: allowed, ...answered, ...order });
        },
        () => post({ view: Object.freeze({ state: "not_applicable" }), ...answered }),
      ).then(() => {
        if (!open) firstTap.closed(show);
      });
    });
  });

  void handOver().catch(() => undefined);
  return handOver;
}
