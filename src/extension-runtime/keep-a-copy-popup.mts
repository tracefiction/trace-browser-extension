import {
  COPY_FOLDER,
  KEEP_A_COPY_MESSAGE,
  RETRYABLE_SKIPS,
  type CopyFormat,
  type KeepView,
  type Settings,
  type SkipCode,
  type Trigger,
} from "./keep-a-copy.mjs";

type PopupView = KeepView & { readonly canHideDownloads: boolean };
type Screen = "home" | "skipped" | "triggers";

const scope = globalThis as unknown as {
  browser?: { runtime: { sendMessage(message: unknown): Promise<unknown> } };
  chrome?: { runtime: { sendMessage(message: unknown): Promise<unknown> } };
};
const runtime = (scope.browser ?? scope.chrome)?.runtime;

const LOCKED: readonly SkipCode[] = ["needs_sign_in"];
const LEFT_LOCKED: readonly SkipCode[] = ["locked"];
const GONE: readonly SkipCode[] = ["gone"];
const NO_DOWNLOAD: readonly SkipCode[] = ["no_download"];

const number = /* @__PURE__ */ new Intl.NumberFormat("en-US");
const clock = (at: number) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const stories = (count: number) => `${number.format(count)} ${count === 1 ? "story" : "stories"}`;

export function lastCopyWhen(at: number, now: number): string {
  const day = (ms: number) => new Date(ms).toDateString();
  if (day(at) === day(now)) return `today, ${clock(at)}`;
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  if (day(at) === before.toDateString()) return `yesterday, ${clock(at)}`;
  return `${new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${clock(at)}`;
}

export function stopEnds(at: number, now: number): string {
  return new Date(at).toDateString() === new Date(now).toDateString() ? `at ${clock(at)}` : `tomorrow at ${clock(at)}`;
}

export function roughDuration(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 1.5) return "About a minute";
  if (minutes < 10) return `About ${Math.round(minutes)} minutes`;
  if (minutes < 57.5) return `About ${Math.round(minutes / 5) * 5} minutes`;
  const hours = minutes / 60;
  if (hours < 1.5) return "About 1 hour";
  if (hours < 47.5) return `About ${Math.round(hours)} hours`;
  return `About ${Math.round(hours / 24)} days`;
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const send = (message: unknown) => runtime?.sendMessage(message) as Promise<PopupView | string | null>;
const show = (id: string, on: boolean) => { document.getElementById(id)?.toggleAttribute("hidden", !on); };

let screen: Screen = "home";
let latest: PopupView | null = null;
let needsSignIn = false;

function count(view: PopupView, codes: readonly SkipCode[]): number {
  return codes.reduce((sum, code) => sum + (view.skipped[code] ?? 0), 0);
}

function renderBackup(view: PopupView): void {
  const { backup, stopped } = view;
  if (!backup) return;
  const running = backup.state === "running";
  const browser = view.canHideDownloads ? "Chrome" : "Firefox";
  const held = `${number.format(backup.done)} of ${number.format(backup.total)}`;
  byId("backupBlock").dataset.state = backup.state;
  byId("backupEyebrow").textContent = running ? "Backing up my lists" : "Back up my lists";
  byId("backupCount").textContent = running ? `${held} stories` : `Stopped at ${held}`;
  byId("backupBar").style.width = `${backup.total > 0 ? Math.round((backup.done / backup.total) * 100) : 0}%`;
  const carries = `It carries on while ${browser} is open.`;
  const line = !running ? "Resume picks up where it stopped. Stories already copied stay as they are."
    : stopped ? ""
    : backup.estimateMs === null ? carries
    : `${roughDuration(backup.estimateMs)} at AO3's pace. ${carries}`;
  byId("backupLine").textContent = line;
  show("backupLine", line !== "");
  const toggle = byId("backupToggle");
  toggle.textContent = running ? "Pause" : "Resume";
  toggle.classList.toggle("fill", !running);
}

function renderSwap(view: PopupView): void {
  const { swap, held } = view;
  const format = view.settings.format.toUpperCase();
  const copies = swap ? `${number.format(swap.left)} HTML ${swap.left === 1 ? "copy" : "copies"}` : "";
  byId("swapBlock").dataset.state = held ? "stopped" : "running";
  byId("swapEyebrow").textContent = held ? "Paused" : `AO3 is offering ${format} again`;
  byId("swapCount").textContent = !held ? `Swapping ${copies}` : swap ? `${copies} left to swap` : "Copying is paused";
  const carries = `It carries on while ${view.canHideDownloads ? "Chrome" : "Firefox"} is open.`;
  byId("swapLine").textContent = held ? "Nothing is copied until you resume."
    : !swap || swap.estimateMs === null ? carries
    : `${roughDuration(swap.estimateMs)} at AO3's pace. ${carries}`;
  const toggle = byId("swapToggle");
  toggle.textContent = held ? "Resume" : "Pause";
  toggle.classList.toggle("fill", held);
}

function renderSkipped(view: PopupView): void {
  const locked = count(view, LOCKED);
  const left = count(view, LEFT_LOCKED);
  show("skippedOff", screen === "skipped" && left > 0);
  byId("skippedOffText").textContent = `${stories(left)}. Turn on \u201cCopy locked stories\u201d to copy ${left === 1 ? "it" : "them"}.`;
  const gone = count(view, GONE);
  const none = count(view, NO_DOWNLOAD);
  const file = count(view, RETRYABLE_SKIPS);
  show("skippedLocked", screen === "skipped" && locked > 0);
  show("skippedGone", screen === "skipped" && gone > 0);
  show("skippedNoDownload", screen === "skipped" && none > 0);
  show("skippedFile", screen === "skipped" && file > 0);
  byId("skippedLockedText").textContent = `${stories(locked)}. ${locked === 1 ? "It copies on its own" : "They copy on their own"} once you're signed in.`;
  byId("skippedGoneText").textContent = `${stories(gone)}. There's nothing to copy right now.`;
  byId("skippedNoDownloadText").textContent = `${stories(none)}.`;
  byId("skippedFileText").textContent = `${stories(file)}.`;
}

function render(view: PopupView): void {
  latest = view;
  const on = view.settings.enabled;
  const skipped = Object.values(view.skipped).reduce((sum, each) => sum + (each ?? 0), 0);
  const stopped = view.stopped;
  const swapping = view.held === true || (!!view.swap && view.backup === null);
  const busy = view.backup !== null || stopped !== null;
  const folded = busy || swapping;
  if (!on || (screen === "skipped" && skipped === 0) || (screen === "triggers" && !folded)) screen = "home";
  const home = screen === "home";

  show("homeHead", home);
  show("subHead", !home);
  byId("subTitle").textContent = screen === "skipped" ? `${number.format(skipped)} skipped` : "What starts a copy";
  const enabled = byId("enabled");
  enabled.setAttribute("aria-pressed", String(on));

  show("off", !on);
  show("notice", on && home && stopped !== null);
  if (stopped) {
    const refused = stopped.code === "challenge" || stopped.code === "forbidden";
    const waiting = stopped.unavailable === true && !refused;
    show("noticePause", !waiting);
    show("noticeClock", waiting);
    byId("noticeText").textContent = stopped.code === "save_failed" ? "Several files could not be saved. Check free space and your browser's download settings."
      : stopped.code === "signed_out" ? "Sign in to AO3 to carry on backing up your lists."
      : stopped.code === "unreadable" ? `Several stories in a row couldn't be copied. Copying starts again ${stopEnds(stopped.until, Date.now())}.`
      : stopped.code === "format_off" ? `AO3 isn't offering ${view.settings.format.toUpperCase()} downloads right now. Copies start again on their own when it does.`
      : refused ? `AO3 isn't letting Keep a Copy in right now. It tries again ${stopEnds(stopped.until, Date.now())}.`
      : waiting ? "AO3 is busy. Trying again every minute."
      : stopped.code === "slow_down" ? `AO3 asked Keep a Copy to wait. Copying starts again ${stopEnds(stopped.until, Date.now())}.`
      : `Copying is paused. It starts again ${stopEnds(stopped.until, Date.now())}.`;
  }
  show("status", on && home && view.backup === null);
  byId("kept").textContent = `${stories(view.withCopy)} copied`;
  const lastCopy = view.lastCopyAt === null ? "" : `Last copy ${lastCopyWhen(view.lastCopyAt, Date.now())}, in Downloads › ${COPY_FOLDER}`;
  byId("lastCopy").textContent = lastCopy;
  show("lastCopy", lastCopy !== "");
  const format = view.settings.format.toUpperCase();
  byId("htmlInstead").textContent = `AO3 isn't offering ${format} downloads at the moment, so new copies are HTML.`;
  show("htmlInstead", on && home && view.htmlInstead && stopped === null);
  show("backupBlock", on && home && view.backup !== null);
  renderBackup(view);
  show("swapBlock", on && home && swapping);
  renderSwap(view);

  const settings = on && (screen === "triggers" || (home && !folded));
  show("triggers", settings);
  show("formatRow", settings);
  show("lockedRow", settings);
  byId<HTMLInputElement>("locked").checked = view.settings.locked === true;
  for (const box of document.querySelectorAll<HTMLInputElement>("[data-trigger]")) {
    box.checked = view.settings.triggers[box.dataset.trigger as Trigger] === true;
  }
  byId<HTMLSelectElement>("format").value = view.settings.format;
  show("backupStart", on && home && !busy && !view.held);
  show("panelTip", on && home && !view.canHideDownloads);
  byId("backupCaption").textContent = needsSignIn ? "Open any AO3 page while signed in first, then try again." : "Bookmarks, Marked for Later and Subscriptions.";
  show("skippedRow", on && home && !folded && skipped > 0);
  byId("skippedRowText").textContent = `${number.format(skipped)} skipped`;
  show("foldRow", on && home && folded);
  renderSkipped(view);
}

async function refresh(): Promise<void> {
  const view = await send({ type: KEEP_A_COPY_MESSAGE.view });
  if (view && typeof view === "object") render(view);
}

async function change(patch: Partial<Settings>): Promise<void> {
  await send({ type: KEEP_A_COPY_MESSAGE.settings, patch });
  await refresh();
}

function go(next: Screen): void {
  screen = next;
  if (latest) render(latest);
}

if (runtime) {
  byId("name").textContent = COPY_FOLDER;
  document.title = COPY_FOLDER;
  byId("enabled").addEventListener("click", () => void change({ enabled: byId("enabled").getAttribute("aria-pressed") !== "true" }));
  byId<HTMLInputElement>("locked").addEventListener("change", (event) => void change({ locked: (event.target as HTMLInputElement).checked }));
  byId<HTMLSelectElement>("format").addEventListener("change", (event) => void change({ format: (event.target as HTMLSelectElement).value as CopyFormat }));
  for (const box of document.querySelectorAll<HTMLInputElement>("[data-trigger]")) {
    box.addEventListener("change", () => void change({ triggers: { [box.dataset.trigger as Trigger]: box.checked } as Settings["triggers"] }));
  }
  byId("backup").addEventListener("click", async () => {
    needsSignIn = (await send({ type: KEEP_A_COPY_MESSAGE.backup })) === "no_user";
    await refresh();
  });
  byId("backupToggle").addEventListener("click", async () => {
    await send({ type: latest?.backup?.state === "running" ? KEEP_A_COPY_MESSAGE.stopBackup : KEEP_A_COPY_MESSAGE.resumeBackup });
    await refresh();
  });
  byId("swapToggle").addEventListener("click", async () => {
    await send({ type: latest?.held ? KEEP_A_COPY_MESSAGE.resume : KEEP_A_COPY_MESSAGE.pause });
    await refresh();
  });
  byId("tryAgain").addEventListener("click", async () => {
    await send({ type: KEEP_A_COPY_MESSAGE.retrySkipped });
    await refresh();
  });
  byId("skippedRow").addEventListener("click", () => go("skipped"));
  byId("foldRow").addEventListener("click", () => go("triggers"));
  byId("back").addEventListener("click", () => go("home"));
  void refresh();
  setInterval(() => void refresh(), 5_000);
}
