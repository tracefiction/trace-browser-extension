import { KEEP_A_COPY_MESSAGE, formTriggerFor } from "./keep-a-copy.mjs";

type PageTrigger = "bookmark" | "later" | "subscribe" | "kudos" | "visit";

const scope = globalThis as unknown as {
  browser?: { runtime: { sendMessage(message: unknown): Promise<unknown> } };
  chrome?: { runtime: { sendMessage(message: unknown): Promise<unknown> } };
};
const runtime = (scope.browser ?? scope.chrome)?.runtime;

export function signedInUser(page: Pick<Document, "querySelector">): string | null | undefined {
  const href = page.querySelector('#greeting a[href^="/users/"]')?.getAttribute("href") ?? "";
  const name = /^\/users\/([A-Za-z0-9_]{1,40})(?:\/|$)/.exec(href)?.[1];
  if (name && !/^log(?:in|out)$/i.test(name)) return name;
  return page.querySelector('#login-dropdown, #header a[href^="/users/login"]') ? null : undefined;
}

const WORK_PATH = /^\/(?:collections\/[^/]+\/)?works\/([1-9][0-9]{0,19})(\/chapters\/[0-9]+|\/bookmarks(?:\/new)?)?\/?$/;

function workParts(): string {
  if (!WORK_PATH.test(location.pathname)) return "";
  return ["h2.title", ".preface a[rel=author]", "dl.work.meta", "li.download"]
    .map((selector) => document.querySelector(selector)?.outerHTML ?? "")
    .join("\n");
}

type Unanswered = { readonly type: string; readonly trigger: PageTrigger; readonly html: string; readonly workId?: string; readonly id?: string };
const UNANSWERED_KEY = "keepACopyUnanswered";

export function reliableSender(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, post: (message: unknown) => Promise<unknown>) {
  const held = (): Unanswered[] => {
    try {
      const list: unknown = JSON.parse(storage.getItem(UNANSWERED_KEY) ?? "[]");
      return Array.isArray(list) ? list as Unanswered[] : [];
    } catch {
      return [];
    }
  };
  const hold = (list: Unanswered[]) => {
    try {
      if (list.length > 0) storage.setItem(UNANSWERED_KEY, JSON.stringify(list));
      else storage.removeItem(UNANSWERED_KEY);
    } catch {
    }
  };
  const deliver = (message: Unanswered, extra: Record<string, unknown>) => {
    const sent = JSON.stringify(message);
    post({ ...message, ...extra }).then(() => hold(held().filter((each) => JSON.stringify(each) !== sent)), () => undefined);
  };
  return {
    send(message: Unanswered, extra: Record<string, unknown>): void {
      hold([...held(), message]);
      deliver(message, extra);
    },
    resend(): void {
      for (const message of held()) deliver(message, {});
    },
  };
}

function tabStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  try {
    return sessionStorage;
  } catch {
    return { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  }
}

const sender = runtime ? reliableSender(tabStorage(), (message) => runtime.sendMessage(message)) : null;

export function tellsUser(trigger: PageTrigger, navigation: string | undefined): boolean {
  return trigger === "visit" && navigation !== "back_forward";
}

export function cameFromLogin(referrer: string, navigation: string | undefined): boolean {
  if (navigation === "reload") return false;
  try {
    const from = new URL(referrer);
    return from.origin === "https://archiveofourown.org" && /^\/users\/login\/?$/.test(from.pathname);
  } catch {
    return false;
  }
}

export const JUST_LOADED_MS = 60_000;

export function justLoaded(age: number): boolean {
  return age >= 0 && age <= JUST_LOADED_MS;
}

function navigationType(): string | undefined {
  try {
    return (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
  } catch {
    return undefined;
  }
}

function tell(trigger: PageTrigger, formWork?: string): void {
  const workId = WORK_PATH.exec(location.pathname)?.[1] ?? formWork;
  const message = { type: KEEP_A_COPY_MESSAGE.page, trigger, html: workParts(), ...(workId ? { workId } : {}) };
  const navigation = navigationType();
  const fresh = justLoaded(performance.now()) ? { loaded: true, ...(cameFromLogin(document.referrer, navigation) ? { fromLogin: true } : {}) } : {};
  const user = tellsUser(trigger, navigation) ? { user: signedInUser(document), ...fresh } : {};
  if (trigger !== "visit") sender?.send({ ...message, id: crypto.randomUUID() }, user);
  else void runtime?.sendMessage({ ...message, ...user }).catch(() => undefined);
}

const SUBMIT_BUTTON = 'input[type="submit"], button[type="submit"], button:not([type])';

export function watchForms(page: Pick<Document, "addEventListener">, act: (form: HTMLFormElement) => void): void {
  let last: HTMLFormElement | null = null;
  const once = (form: HTMLFormElement) => {
    if (form === last) return;
    last = form;
    setTimeout(() => {
      last = null;
    }, 0);
    act(form);
  };
  page.addEventListener("click", (event) => {
    const form = (event.target as Element | null)?.closest?.(SUBMIT_BUTTON)?.closest("form");
    if (form) once(form);
  }, true);
  page.addEventListener("submit", (event) => {
    const form = event.target as HTMLFormElement | null;
    if (form?.tagName === "FORM") once(form);
  }, true);
}

function formAction(form: HTMLFormElement): { trigger: PageTrigger; workId?: string } | null {
  try {
    const path = new URL(form.action, location.href).pathname;
    const trigger = formTriggerFor(path);
    if (!trigger) return null;
    const workId = /\/works\/([1-9][0-9]{0,19})\//.exec(path)?.[1];
    return workId ? { trigger, workId } : { trigger };
  } catch {
    return null;
  }
}

if (runtime) {
  watchForms(document, (form) => {
    const action = formAction(form);
    if (action) tell(action.trigger, action.workId);
  });
  tell("visit");
  sender?.resend();
}
