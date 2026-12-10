import {
  MAX_CONSECUTIVE_RETRIES,
  NETWORK_RETRY_MS,
  PAGE_GAP_JITTER_MS,
  PAGE_GAP_MS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
} from "./ao3-history-import.mjs";
import { AO3_USERNAME_PATTERN, LOGIN_MARKERS, isBusyStatus, retryAfterMs } from "./ao3-history-page.mjs";
import { isChallengePage } from "./ffn-summary-fill.mjs";
import { ao3HtmlDownloadOf } from "./keep-a-copy-tab.mjs";

export { isBusyStatus };
export const KEEP_A_COPY_KEY = "keepACopyV1";
export const REQUEST_GAP_MS = 30_000;
export const WINDOW_MAX_READS = 30;
export const WINDOW_MS = 6 * 60 * 60_000;
export const STOP_MS = 60 * 60_000;
export const PAUSE_MS = 15 * 60_000;
export const REFUSAL_MS = 15 * 60_000;
export const UNREADABLE_MS = 5 * 60_000;
export const BUSY_FIRST_MS = 20_000;
export const BUSY_EVERY_MS = 60_000;
export const WIDE_GAP_MS = 12_000;
export const WIDE_GAP_MAX_MS = 20_000;
export const BUSY_SAID_MS = 5 * 60_000;
export const PAUSE_SHOWN_MS = 2 * 60_000;
const WIDEN_FOR = 10;
export const STOP_MAX_MS = 24 * 60 * 60_000;
export const FORMAT_OFF_MS = 21_600_000;
export const MISSES_MAX = 10;
/** The reader's AO3 work subscriptions are read again a day after the last whole read. */
export const SUBSCRIPTIONS_EVERY_MS = 24 * 60 * 60_000;
/** A read cut short is tried again after this long. */
export const SUBSCRIPTIONS_RETRY_MS = 60 * 60_000;
/** The most work subscriptions Trace takes; a read past them is never sent. */
export const SUBSCRIPTIONS_MAX_WORKS = 50_000;
/** Pages of subscriptions read at most: AO3 lists 20 a page. */
const SUBSCRIPTIONS_MAX_PAGES = 2_500;
const SAVE_FAILS_MAX = 3;
const PACER_RULES = 3;
export const KEEP_A_COPY_MESSAGE = {
  page: "KEEP_A_COPY_PAGE",
  view: "KEEP_A_COPY_VIEW",
  settings: "KEEP_A_COPY_SETTINGS",
  backup: "KEEP_A_COPY_BACKUP",
  stopBackup: "KEEP_A_COPY_STOP_BACKUP",
  resumeBackup: "KEEP_A_COPY_RESUME_BACKUP",
  retrySkipped: "KEEP_A_COPY_RETRY_SKIPPED",
  pause: "KEEP_A_COPY_PAUSE",
  resume: "KEEP_A_COPY_RESUME",
} as const;
export const AO3_ORIGIN = "https://archiveofourown.org";
declare const __KEEP_A_COPY_FOLDER__: string | undefined;
export const COPY_FOLDER: string = typeof __KEEP_A_COPY_FOLDER__ === "string" ? __KEEP_A_COPY_FOLDER__ : "Keep a Copy";
export const COPY_FORMATS = ["epub", "azw3", "mobi", "pdf", "html"] as const;
export type CopyFormat = (typeof COPY_FORMATS)[number];
export const MAX_FILE_BYTES = 50 * 1_024 * 1_024;
export const MAX_HTML_BYTES = 33_554_432;
export const MAX_PAGE_CHARS = 2_097_152;
export const SHRINK_KEEP_RATIO = 0.8;
export const CHECK_EVERY_MS = 7 * 24 * 60 * 60_000;
export const CHECKED_KEEP_MS = 90 * 24 * 60 * 60_000;
export const CHECKED_KEEP_COUNT = 20;
export const SWAP_AGAIN_MS = 24 * 60 * 60_000;
export const SWAP_LATER_MS = 7 * SWAP_AGAIN_MS;
export const SWAP_MISSES_MAX = 5;
export const MAX_LIST_PAGES = 1_000;

export type Trigger = "bookmark" | "later" | "subscribe" | "kudos" | "open";
export type ListName = "bookmarks" | "later" | "subscriptions";
const BACKUP_LISTS: readonly ListName[] = ["bookmarks", "later", "subscriptions"];
const CHECK_LISTS: readonly ListName[] = ["bookmarks", "later"];

export interface Settings {
  enabled: boolean;
  triggers: Record<Trigger, boolean>;
  weeklyCheck: boolean;
  format: CopyFormat;
  locked: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  triggers: { bookmark: true, later: true, subscribe: true, kudos: true, open: false },
  weeklyCheck: false,
  format: "epub",
  locked: false,
};

export interface DownloadLink {
  readonly url: string;
  readonly updatedAt: string;
}

export interface WorkPageRead {
  readonly workId: string;
  readonly title: string;
  readonly author: string;
  readonly fandom: string;
  readonly complete: boolean;
  readonly restricted: boolean;
  readonly downloads: Partial<Record<CopyFormat, DownloadLink>>;
  readonly unread?: readonly CopyFormat[];
}

const ID_PATTERN = /^[1-9][0-9]{0,19}$/;
const byNumber = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
const LOGIN_FORM = /<form\b[^>]*\baction\s*=\s*["'][^"']*\/users\/login\b/i;
const RESTRICTED_LOCK = /<img\b[^>]*(?:\bsrc\s*=\s*"[^"]*\/lockblue\.png"|\balt\s*=\s*"\(Restricted\)")/i;
const ADULT_NOTICE = /<p\b[^>]*\bclass\s*=\s*"[^"]*\bcaution\b[^"]*"/i;

const codePoint = (value: number) => String.fromCodePoint(value <= 0x10ffff ? value : 0xfffd);

function decode(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex: string) => codePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, dec: string) => codePoint(Number(dec)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function readDownloadLink(href: string): { workId: string; format: CopyFormat; link: DownloadLink } | null {
  let url: URL;
  try {
    url = new URL(href.replace(/&amp;/g, "&"), AO3_ORIGIN);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !/^(?:download\.)?archiveofourown\.org$/.test(url.hostname)) return null;
  const path = /^\/downloads\/([1-9][0-9]{0,19})\/[^/]+\.([a-z0-9]+)$/i.exec(url.pathname);
  const format = path?.[2]?.toLowerCase() as CopyFormat | undefined;
  const updatedAt = url.searchParams.get("updated_at");
  if (!path?.[1] || !format || !COPY_FORMATS.includes(format) || !updatedAt || !/^[0-9]{1,12}$/.test(updatedAt)) return null;
  return { workId: path[1], format, link: { url: url.href, updatedAt } };
}

export function isRestrictedPage(html: string): boolean {
  return RESTRICTED_LOCK.test(/<h2\b[^>]*\bclass\s*=\s*"[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(html.slice(0, MAX_PAGE_CHARS))?.[1] ?? "");
}

export function adultNoticeChapter(answer: Fetched, workId: string): string | null {
  if (answer.kind !== "response" || answer.status !== 200 || !ADULT_NOTICE.test(answer.text ?? "")) return null;
  let landed: URL;
  try {
    landed = new URL(answer.url);
  } catch {
    return null;
  }
  const path = /^\/works\/([1-9][0-9]{0,19})\/chapters\/([1-9][0-9]{0,19})$/.exec(landed.pathname);
  return landed.origin === AO3_ORIGIN && path?.[1] === workId && !landed.searchParams.has("view_adult") ? path[2] ?? null : null;
}

export function pageSignedIn(html: string): boolean | null {
  const bodyClass = /<body\b[^>]*\bclass\s*=\s*"([^"]*)"/i.exec(html.slice(0, MAX_PAGE_CHARS))?.[1] ?? "";
  return /\blogged-in\b/.test(bodyClass) ? true : /\blogged-out\b/.test(bodyClass) ? false : null;
}

const TAG_PATTERN = /<([a-z][a-z0-9-]*)((?:[^>"']|"[^"]{0,4096}"|'[^']{0,4096}'){0,4096})>/gi;

function attributeOf(attributes: string, name: string): string | undefined {
  for (const [, key, double, single, bare] of attributes.matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    if (key?.toLowerCase() === name) return double ?? single ?? bare ?? "";
  }
  return undefined;
}

export function greetedUser(html: string): string | undefined {
  const page = html.slice(0, MAX_PAGE_CHARS).replace(/<!--[\s\S]*?-->/g, "");
  let header = page;
  for (const tag of page.matchAll(TAG_PATTERN)) {
    if (attributeOf(tag[2] ?? "", "id") !== "main") continue;
    header = page.slice(0, tag.index ?? 0);
    break;
  }
  for (const tag of header.matchAll(TAG_PATTERN)) {
    if (attributeOf(tag[2] ?? "", "id") !== "greeting") continue;
    const rest = header.slice((tag.index ?? 0) + tag[0].length);
    const end = /<\/(?:ul|nav|div|header)\s*>|<(?:div|main|header)\b/i.exec(rest);
    if (!end) return undefined;
    for (const link of rest.slice(0, end.index).matchAll(TAG_PATTERN)) {
      if (link[1]?.toLowerCase() !== "a") continue;
      const name = /^\/users\/([A-Za-z0-9_]{1,40})(?:\/|$)/.exec(attributeOf(link[2] ?? "", "href") ?? "")?.[1];
      if (name !== undefined) return /^log(?:in|out)$/i.test(name) ? undefined : name;
    }
    return undefined;
  }
  return undefined;
}

export function readWorkPage(html: string): WorkPageRead | null {
  const head = html.slice(0, MAX_PAGE_CHARS);
  const downloads: Partial<Record<CopyFormat, DownloadLink>> = {};
  const unread: CopyFormat[] = [];
  let workId: string | null = null;
  const menu = /<li\b[^>]*\bclass\s*=\s*"[^"]*\bdownload\b[^"]*"[^>]*>([\s\S]*?<\/ul>)/i.exec(head)?.[1] ?? "";
  for (const match of menu.matchAll(/<a\b[^>]*\bhref\s*=\s*"([^"]*\/downloads\/[^"]*)"/gi)) {
    const read = readDownloadLink(match[1] ?? "");
    if (!read) {
      const named = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(match[1] ?? "")?.[1]?.toLowerCase() as CopyFormat | undefined;
      if (named && COPY_FORMATS.includes(named)) unread.push(named);
      continue;
    }
    if (workId !== null && read.workId !== workId) return null;
    workId = read.workId;
    downloads[read.format] = read.link;
  }
  if (workId === null) return null;
  const titleBlock = /<h2\b[^>]*\bclass\s*=\s*"[^"]*\btitle\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(head)?.[1] ?? "";
  const title = decode(titleBlock);
  const author = decode(/<a\b[^>]*\brel\s*=\s*"author"[^>]*>([\s\S]*?)<\/a>/i.exec(head)?.[1] ?? "");
  const fandomBlock = /<dd\b[^>]*\bclass\s*=\s*"[^"]*\bfandom\b[^"]*"[^>]*>([\s\S]*?)<\/dd>/i.exec(head)?.[1] ?? "";
  const fandom = decode(/<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(fandomBlock)?.[1] ?? "");
  return {
    workId, title: title || "Untitled", author: author || "Anonymous", fandom: fandom || "Unknown fandom",
    complete: isComplete(head), restricted: RESTRICTED_LOCK.test(titleBlock), downloads,
    ...(unread.length > 0 ? { unread } : {}),
  };
}

function withoutUserstuff(html: string): string {
  let out = "";
  let from = 0;
  let depth = 0;
  for (const tag of html.matchAll(/<(\/?)blockquote\b[^>]*>/gi)) {
    const at = tag.index ?? 0;
    if (depth === 0) {
      if (tag[1] === "/" || !/\buserstuff\b/i.test(tag[0])) continue;
      out += html.slice(from, at);
      depth = 1;
    } else {
      depth += tag[1] === "/" ? -1 : 1;
      if (depth === 0) from = at + tag[0].length;
    }
  }
  return depth > 0 ? out : out + html.slice(from);
}

function isComplete(html: string): boolean {
  const chapters = decode(/<dd\b[^>]*\bclass\s*=\s*"[^"]*\bchapters\b[^"]*"[^>]*>([\s\S]*?)<\/dd>/i.exec(html)?.[1] ?? "");
  const counts = /^([0-9,]+)\s*\/\s*([0-9,]+|\?)$/.exec(chapters);
  return Boolean(counts && counts[2] !== "?" && counts[1] === counts[2]);
}

export interface ChapterIndexRead {
  readonly workId: string;
  readonly title: string;
  readonly author: string;
  readonly chapters: number;
  readonly latestAt: number;
  readonly signedIn: boolean | null;
}

export function readChapterIndex(html: string): ChapterIndexRead | null {
  const head = html.slice(0, MAX_PAGE_CHARS);
  const list = /<ol\b[^>]*\bclass\s*=\s*"[^"]*\bchapter\b[^"]*\bindex\b[^"]*"[^>]*>([\s\S]*?)<\/ol>/i.exec(head)?.[1];
  if (list === undefined) return null;
  let workId: string | null = null;
  let chapters = 0;
  let latestAt = 0;
  for (const item of list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
    const link = /<a\b[^>]*\bhref\s*=\s*"\/works\/([1-9][0-9]{0,19})\/chapters\/[1-9][0-9]{0,19}"/i.exec(item[1] ?? "");
    if (!link?.[1]) continue;
    const date = /<span\b[^>]*\bclass\s*=\s*"[^"]*\bdatetime\b[^"]*"[^>]*>\s*\(([0-9]{4})-([0-9]{2})-([0-9]{2})\)/i.exec(item[1] ?? "");
    if (!date || (workId !== null && link[1] !== workId)) return null;
    workId = link[1];
    chapters += 1;
    latestAt = Math.max(latestAt, Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3])) / 1_000);
  }
  if (workId === null || !Number.isSafeInteger(latestAt) || latestAt <= 0) return null;
  const heading = /<h2\b[^>]*\bclass\s*=\s*"[^"]*\bheading\b[^"]*"[^>]*>([\s\S]*?)<\/h2>/i.exec(head)?.[1] ?? "";
  const title = decode(new RegExp(`<a\\b[^>]*\\bhref\\s*=\\s*"/works/${workId}"[^>]*>([\\s\\S]*?)</a>`, "i").exec(heading)?.[1] ?? "");
  const author = decode(/<a\b[^>]*\brel\s*=\s*"author"[^>]*>([\s\S]*?)<\/a>/i.exec(heading)?.[1] ?? "");
  return { workId, title, author, chapters, latestAt, signedIn: pageSignedIn(head) };
}

export const LOCKED_VERSION_BASE = 100_000_000_000;

export function lockedVersion(index: Pick<ChapterIndexRead, "chapters" | "latestAt">): string {
  return String(LOCKED_VERSION_BASE + index.latestAt + index.chapters);
}

export function lockedFileURL(workId: string, title: string, format: CopyFormat, version: string): string {
  const name = title.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || workId;
  return `${AO3_ORIGIN}/downloads/${workId}/${name}.${format}?updated_at=${version}`;
}

export interface ListedWork {
  readonly workId: string;
  readonly updatedAt: string | null;
  readonly complete: boolean;
  readonly restricted: boolean;
  readonly fandom?: string;
}

export function mayUseSession(url: string): boolean {
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return false;
  }
  if (at.origin !== AO3_ORIGIN) return false;
  return /^\/works\/[1-9][0-9]*\/navigate$/.test(at.pathname)
    || /^\/users\/[^/]+\/(?:bookmarks|readings|subscriptions)$/.test(at.pathname);
}

/** A story's Chapter Index, the one page Keep a Copy reads with the reader's sign-in. */
export function isChapterIndex(url: string): boolean {
  return /^https:\/\/archiveofourown\.org\/works\/[1-9][0-9]*\/navigate$/.test(url);
}

export function listPageURL(user: string, list: ListName, page: number): string {
  const name = encodeURIComponent(user);
  const path = list === "bookmarks" ? `/users/${name}/bookmarks?page=${page}`
    : list === "later" ? `/users/${name}/readings?show=to-read&page=${page}`
    : `/users/${name}/subscriptions?type=works&page=${page}`;
  return `${AO3_ORIGIN}${path}`;
}

export function readListPage(html: string, list: ListName): { works: ListedWork[]; next: boolean } {
  const head = html.slice(0, MAX_PAGE_CHARS);
  const works: ListedWork[] = [];
  const seen = new Set<string>();
  const add = (work: ListedWork) => {
    if (seen.has(work.workId)) return;
    seen.add(work.workId);
    works.push(work);
  };
  if (list === "subscriptions") {
    for (const match of head.matchAll(/<dt\b[^>]*>\s*<a\b[^>]*\bhref\s*=\s*"\/works\/([1-9][0-9]{0,19})"/gi)) {
      add({ workId: match[1] ?? "", updatedAt: null, complete: false, restricted: false });
    }
  } else {
    for (const part of head.split(/(?=<li\b[^>]*\bid\s*=\s*"(?:bookmark|work)_[0-9]+")/i).filter((each) => /^<li\b/i.test(each))) {
      const block = withoutUserstuff(part);
      const heading = /<h4\b[^>]*\bclass\s*=\s*"[^"]*\bheading\b[^"]*"[^>]*>([\s\S]*?)<\/h4>/i.exec(block)?.[1] ?? "";
      const id = /<a\b[^>]*\bhref\s*=\s*"\/works\/([1-9][0-9]{0,19})"/i.exec(heading)?.[1];
      if (!id) continue;
      const updatedAt = /<!--\s*updated_at=([0-9]{1,12})\s*-->/.exec(block)?.[1] ?? null;
      const header = /<div\b[^>]*\bclass\s*=\s*"[^"]*\bheader\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block)?.[1] ?? "";
      const fandoms = /<h5\b[^>]*\bclass\s*=\s*"[^"]*\bfandoms\b[^"]*"[^>]*>([\s\S]*?)<\/h5>/i.exec(header)?.[1] ?? "";
      const fandom = decode(/<a\b[^>]*\bclass\s*=\s*"[^"]*\btag\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(fandoms)?.[1] ?? "");
      add({ workId: id, updatedAt, complete: isComplete(block), restricted: RESTRICTED_LOCK.test(heading), ...(fandom ? { fandom } : {}) });
    }
  }
  return { works, next: /<li\b[^>]*\bclass\s*=\s*"next"[^>]*>\s*<a\b/i.test(head) };
}

/** AO3's own Subscriptions page, signed in: its list, or its heading when there is none. */
export function isSubscriptionsPage(html: string): boolean {
  const head = html.slice(0, MAX_PAGE_CHARS);
  if (pageSignedIn(head) !== true) return false;
  return /<dl\b[^>]*\bclass\s*=\s*"[^"]*\bsubscription\s+index\b/i.test(head)
    || /<h2\b[^>]*\bclass\s*=\s*"[^"]*\bheading\b[^"]*"[^>]*>[^<]*\bSubscriptions\b/i.test(head);
}

export function formTriggerFor(path: string): Exclude<Trigger, "open"> | null {
  if (/^\/(?:collections\/[^/]+\/)?works\/[0-9]+\/bookmarks$/.test(path)) return "bookmark";
  if (/^\/works\/[0-9]+\/mark_for_later$/.test(path)) return "later";
  if (path === "/kudos") return "kudos";
  if (/^\/users\/[^/]+\/subscriptions$/.test(path)) return "subscribe";
  return null;
}

export type Fetched =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly url: string;
      readonly contentType: string | null;
      readonly retryAfter: string | null;
      readonly cfMitigated: string | null;
      readonly text?: string;
      readonly bytes?: Uint8Array;
      readonly size?: number;
      readonly handle?: string;
      readonly htmlWork?: string | null;
    }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "failed"; readonly code: "network" | "timeout" | "too_large" | "busy" | "lost" };

export type StopCode = "challenge" | "forbidden" | "wrong_host" | "unreadable" | "slow_down" | "save_failed" | "signed_out" | "format_off";
const NOT_AO3_FAILING: readonly StopCode[] = ["unreadable", "save_failed", "signed_out"];
export type SkipCode = "gone" | "needs_sign_in" | "locked" | "no_download" | "not_a_file" | "too_large" | "http_error" | "save_failed" | "failed";
export const RETRYABLE_SKIPS: readonly SkipCode[] = ["not_a_file", "too_large", "http_error", "save_failed", "failed"];

export type Verdict =
  | { readonly kind: "ok" }
  | { readonly kind: "skip"; readonly code: SkipCode }
  | { readonly kind: "retry"; readonly waitMs: number | null; readonly network?: true; readonly offline?: true; readonly own?: true; readonly busy?: true; readonly lost?: true; readonly server?: true }
  | { readonly kind: "stop"; readonly code: StopCode; readonly waitMs: number | null };

const bytesText = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

export function isEpub(bytes: Uint8Array): boolean {
  return bytes.length > 58 && bytesText(bytes, 0, 4) === "PK\x03\x04" &&
    bytesText(bytes, 30, 38) === "mimetype" && bytesText(bytes, 38, 58) === "application/epub+zip";
}

export function ao3HtmlDownload(text: string): string | null {
  return ao3HtmlDownloadOf(text.slice(0, 262_144), text.slice(-1_024));
}

export function looksLikeFormat(format: CopyFormat, bytes: Uint8Array): boolean {
  if (format === "epub") return isEpub(bytes);
  if (format === "pdf") return bytesText(bytes, 0, 5) === "%PDF-";
  if (format === "html") {
    const head = new TextDecoder().decode(bytes.subarray(0, 8_192));
    return /<html\b/i.test(head) && /\bid\s*=\s*"preface"/i.test(head) && !isChallengePage(head);
  }
  return bytesText(bytes, 60, 68) === "BOOKMOBI";
}

export function onAO3(url: string): boolean {
  try {
    const at = new URL(url);
    return at.protocol === "https:" && /^(?:download\.)?archiveofourown\.org$/.test(at.hostname);
  } catch {
    return false;
  }
}

export function classifyAnswer(answer: Fetched, expect: CopyFormat | "page" | "session", now: number): Verdict {
  if (answer.kind === "redirect") {
    if (!onAO3(answer.url)) return { kind: "retry", waitMs: null };
    return expect === "session" ? { kind: "skip", code: "needs_sign_in" } : { kind: "skip", code: "no_download" };
  }
  if (answer.kind === "failed") {
    if (answer.code === "too_large") return { kind: "skip", code: "too_large" };
    if (answer.code === "busy") return { kind: "retry", waitMs: NETWORK_RETRY_MS, busy: true, own: true };
    if (answer.code === "lost") return { kind: "retry", waitMs: NETWORK_RETRY_MS, lost: true, own: true };
    return { kind: "retry", waitMs: NETWORK_RETRY_MS, network: true, own: true, ...(answer.code === "network" ? { offline: true as const } : {}) };
  }
  let landed: URL;
  try {
    landed = new URL(answer.url);
  } catch {
    return { kind: "stop", code: "wrong_host", waitMs: null };
  }
  if (!onAO3(landed.href)) return { kind: "retry", waitMs: null };
  const waitMs = retryAfterMs(answer.retryAfter, now);
  const text = answer.text ?? (answer.bytes ? new TextDecoder().decode(answer.bytes.subarray(0, 8_192)) : "");
  const html = expect === "page" || expect === "session" || /text\/html/i.test(answer.contentType ?? "");
  if (answer.cfMitigated?.toLowerCase() === "challenge" || (html && isChallengePage(text))) return { kind: "stop", code: "challenge", waitMs };
  if (isBusyStatus(answer.status)) return { kind: "retry", waitMs, ...(answer.status === 429 || answer.status === 445 ? {} : { server: true as const }) };
  if (answer.status === 403 || answer.status === 418) {
    const login = expect === "session" ? LOGIN_MARKERS.test(text) : expect === "page" && LOGIN_FORM.test(text);
    return login ? { kind: "skip", code: "needs_sign_in" } : { kind: "stop", code: "forbidden", waitMs };
  }
  if (answer.status === 404 || answer.status === 410) return { kind: "skip", code: "gone" };
  if (/^\/users\/login\b/i.test(landed.pathname)) {
    return expect === "session" || landed.searchParams.get("restricted") === "true" ? { kind: "skip", code: "needs_sign_in" } : { kind: "skip", code: "no_download" };
  }
  if (answer.status === 200 && expect === "session" && LOGIN_MARKERS.test(text)) return { kind: "skip", code: "needs_sign_in" };
  if (answer.status === 200 && expect === "page" && LOGIN_FORM.test(text) && !text.includes("/downloads/") && !ADULT_NOTICE.test(text)) return { kind: "skip", code: "needs_sign_in" };
  if (answer.status !== 200) return { kind: "skip", code: "http_error" };
  if (expect === "page" || expect === "session") return { kind: "ok" };
  if (/^\/(?:collections\/[^/]+\/)?works\/[0-9]+/.test(landed.pathname)) return { kind: "skip", code: "no_download" };
  if (expect === "html" && answer.htmlWork !== undefined) return answer.htmlWork !== null ? { kind: "ok" } : { kind: "skip", code: "not_a_file" };
  return answer.bytes && looksLikeFormat(expect, answer.bytes) ? { kind: "ok" } : { kind: "skip", code: "not_a_file" };
}

const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|clock\$)$/i;
const RESERVED_WHOLE_NAMES = /^(?:desktop\.ini|thumbs\.db)$/i;
const SHELL_ENDING = /\.(local|lnk|\{[^.]*\})$/i;
export const MAX_NAME_BYTES = 200;
const MAX_FANDOM_BYTES = 100;
const utf8 = /* @__PURE__ */ new TextEncoder();

function fitBytes(text: string, max: number): string {
  let out = "";
  let used = 0;
  for (const char of text) {
    used += utf8.encode(char).length;
    if (used > max) break;
    out += char;
  }
  return out;
}

export function safeSegment(text: string, maxBytes: number, fallback: string): string {
  let out = text.normalize("NFC")
    .replace(/[\p{Cf}\p{Cc}\p{Co}\p{Cs}]/gu, "")
    .replace(/[\\/:*?"<>|~]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  out = fitBytes(out, maxBytes).replace(/^[.\s-]+|[.\s]+$/g, "").replace(SHELL_ENDING, "-$1");
  if (!out) return fallback;
  return RESERVED_NAMES.test(out.split(".")[0] ?? "") || RESERVED_WHOLE_NAMES.test(out) ? `_${out}` : out;
}

export function copyFilename(work: Pick<WorkPageRead, "workId" | "title" | "author" | "fandom">, format: CopyFormat, label?: string): string {
  const fandom = safeSegment(work.fandom, MAX_FANDOM_BYTES, "Unknown fandom");
  const tail = ` (${work.workId})${label ? ` (${safeSegment(label, 40, "")})` : ""}.${format}`;
  const room = MAX_NAME_BYTES - utf8.encode(tail).length;
  const author = safeSegment(work.author, Math.min(60, Math.floor(room / 3)), "Anonymous");
  const title = safeSegment(work.title, room - utf8.encode(` – ${author}`).length, "Untitled");
  return `${COPY_FOLDER}/${fandom}/${title} – ${author}${tail}`;
}

export type Pace = "reader" | "check";

export const MAX_ATTEMPTS = 3;
export const SETTLE_RECHECK_MS = 2_000;
export const LINK_MAX_AGE_MS = 5 * 60_000;
export const SETTLE_MAX_MS = 15 * 60_000;
export const WORK_PACE_MS = 2 * (PAGE_GAP_MS + PAGE_GAP_JITTER_MS / 2);
export const PACE_MIN_WORKS = 3;
export const PACE_GAP_MS = 5 * 60_000;

export interface Copy {
  readonly downloadId: number;
  readonly filename: string;
  readonly path: string | null;
  readonly bytes: number;
  readonly format: CopyFormat;
  readonly updatedAt: string;
  readonly savedAt: number;
  readonly url?: string;
  readonly canonical?: string;
  readonly inPlaceOf?: CopyFormat;
  readonly swap?: { readonly tries: number; readonly at: number };
}

const serves = (copy: Copy, format: CopyFormat) => copy.format === format || copy.inPlaceOf === format;
const standsIn = (copy: Copy, format: CopyFormat) => copy.format !== format && copy.inPlaceOf === format;
const swapDue = (copy: Copy, format: CopyFormat, now: number) =>
  standsIn(copy, format) && (!copy.swap || copy.swap.at > now || now - copy.swap.at >= (copy.swap.tries > 1 ? SWAP_LATER_MS : SWAP_AGAIN_MS));

export function ownName(copy: Pick<Copy, "filename" | "path">): string {
  const base = copy.path?.replace(/\\/g, "/").split("/").pop();
  if (!base) return copy.filename;
  return `${copy.filename.slice(0, copy.filename.lastIndexOf("/") + 1)}${base}`;
}

export interface KeptWork {
  workId: string;
  title: string;
  author: string;
  fandom: string;
  complete: boolean;
  restricted: boolean;
  listed?: string;
  copy: Copy | null;
  setAside: string[];
  skipped: SkipCode | null;
  updatesOff?: true;
  library?: { chapters: number | null };
  wanted?: { have: string | null; doneAt: number | null };
}

export const WANT_MEMORY_MS = 24 * 60 * 60_000;

export interface LibraryWork {
  readonly workId: string;
  readonly chapters: number | null;
}

export interface LibraryList {
  readonly keep: readonly LibraryWork[];
  readonly drop: readonly string[];
  readonly whole: boolean;
}

export interface QueueItem {
  readonly workId: string;
  pace: Pace;
  link?: DownloadLink;
  linkAt?: number;
  linkFor?: CopyFormat;
  linkLocked?: true;
  chapter?: string;
  batch?: true;
  attempts?: number;
  lastFailure?: "save" | "request";
  again?: true;
  listed?: string;
  swap?: true;
}

export interface PendingSave {
  readonly workId: string;
  readonly downloadId: number;
  readonly filename: string;
  readonly bytes: number;
  readonly format: CopyFormat;
  readonly updatedAt: string;
  readonly setAside: boolean;
  readonly handle: string;
  readonly startedAt: number;
  readonly canonical?: string;
  readonly listed?: string;
  readonly inPlaceOf?: CopyFormat;
}

export interface ListRun {
  /** "subscriptions": the reader's AO3 work subscriptions, read for Trace. Nothing is kept from it here. */
  readonly purpose: "backup" | "check" | "subscriptions";
  readonly user: string;
  readonly lists: readonly ListName[];
  list: number;
  page: number;
  found: number;
  status: "running" | "finished";
  seen?: string[];
  held?: true;
  pace?: { at: number; left: number; lastAt: number };
  errors?: number;
  confirm?: true;
  /** When the run began. */
  startedAt?: number;
  /** A list ended before its last page: the run is not whole. */
  cut?: true;
  /** A subscriptions read past what Trace takes. */
  tooMany?: true;
}

/** A whole read of the reader's AO3 work subscriptions: ids only. */
export interface SubscriptionsRead {
  readonly workIds: readonly string[];
  /** When the read began. */
  readonly readAt: number;
}

export interface StoppedState {
  code: StopCode;
  until: number;
  unavailable?: true;
  fromAO3?: true;
}

export interface KeepState {
  v: 1;
  settings: Settings;
  user: string | null;
  works: Record<string, KeptWork>;
  queue: QueueItem[];
  run: ListRun | null;
  pending: PendingSave | null;
  signedOutSeen?: true;
  checkedAt?: Record<string, number>;
  contradicted?: Record<string, number>;
  held?: true;
  swapMisses?: number;
  swapAfter?: number;
  /** Trace's own extension: its reads of the reader's AO3 work subscriptions. */
  ao3Subscriptions?: {
    /** When the last whole read began. */
    lastReadAt?: number;
    /** When a read was last cut short. */
    triedAt?: number;
    /** A whole read Trace hasn't taken yet. */
    unsent?: SubscriptionsRead;
  };
  pacer: {
    dueAt: number;
    window: { startedAt: number; reads: number };
    retries: number;
    misses: number;
    failedSaves?: number;
    failures?: number;
    stopsInARow?: number;
    rules?: number;
    wideGap?: number;
    widenLeft?: number;
    busySince?: number;
    slowedUntil?: number;
    formatOff?: CopyFormat;
    htmlFor?: CopyFormat;
    stopped: StoppedState | null;
    lastCheckAt: number;
  };
}

export function newState(now: number, defaults: Settings = DEFAULT_SETTINGS): KeepState {
  return {
    v: 1, settings: structuredClone(defaults), user: null, works: {}, queue: [], run: null, pending: null,
    pacer: { dueAt: 0, window: { startedAt: now, reads: 0 }, retries: 0, misses: 0, stopped: null, lastCheckAt: now, rules: PACER_RULES },
  };
}

function oldHour(code: StopCode, until: number, now: number): boolean {
  return (code === "slow_down" || code === "wrong_host") && until - now > PAUSE_MS && until - now <= STOP_MS;
}

function onTodaysRules(pacer: KeepState["pacer"], now: number): void {
  pacer.retries = 0;
  pacer.misses = 0;
  delete pacer.failures;
  delete pacer.failedSaves;
  delete pacer.stopsInARow;
  const asked = (pacer.slowedUntil ?? 0) > now ? pacer.slowedUntil as number : 0;
  if (!asked) delete pacer.slowedUntil;
  const cut = now + PAUSE_MS;
  const stopped = pacer.stopped;
  if (stopped && (oldHour(stopped.code, stopped.until, now) || (stopped.code === "unreadable" && stopped.until > cut))) {
    pacer.stopped = { code: stopped.code, until: cut, ...(stopped.fromAO3 ? { fromAO3: true as const } : {}) };
  }
  if (!pacer.stopped) pacer.dueAt = Math.max(Math.min(pacer.dueAt, now + REQUEST_GAP_MS), asked);
  pacer.rules = PACER_RULES;
}

export interface SaveRequest {
  readonly workId: string;
  readonly updatedAt: string;
  readonly filename: string;
  readonly format: CopyFormat;
  readonly handle: string;
  readonly conflict: "overwrite" | "uniquify";
}

export type SaveState = {
  readonly state: "complete" | "interrupted" | "in_progress";
  readonly filename: string | null;
  readonly downloadId?: number;
  readonly progressAt?: number;
};

export type Scope = string | null;

export interface KeepPorts {
  readonly clock: { now(): number };
  readonly random: () => number;
  read(scope: string): Promise<unknown>;
  readCore?(scope: string): Promise<unknown>;
  write(state: KeepState, changed: ReadonlySet<string>, scope: string): Promise<void>;
  fetchPage(url: string, credentials: "omit" | "include"): Promise<Fetched>;
  fetchFile(url: string, credentials: "omit" | "include"): Promise<Fetched>;
  save(request: SaveRequest): Promise<number>;
  settle(downloadId: number, handle: string): Promise<SaveState>;
  release?(handle: string): void;
  cancel?(downloadId: number, handle: string): Promise<void>;
  remove(downloadId: number, filename: string, url?: string): Promise<void>;
  quiet?(on: boolean): void;
  skipped?(workId: string, code: SkipCode): void;
  answered?(wait: AO3Wait | null): void;
  turn?(): Promise<number | null>;
  /** Told after a whole read of the reader's AO3 work subscriptions is stored. */
  subscriptionsRead?(): void;
  readonly ownerLists?: boolean;
}

export interface AO3Wait {
  readonly code: StopCode;
  readonly until: number;
}

export interface WantedWork {
  readonly workId: string;
  readonly have: string | null;
  readonly pace: Pace;
  readonly locked?: boolean;
}

export interface BackupView {
  readonly state: "running" | "stopped";
  readonly done: number;
  readonly total: number;
  readonly readingLists: boolean;
  readonly estimateMs: number | null;
}

export interface FirstCopyView {
  readonly left: number;
  readonly estimateMs: number | null;
}

export interface SwapView {
  readonly left: number;
  readonly estimateMs: number | null;
}

export interface KeepView {
  readonly settings: Settings;
  readonly user: string | null;
  readonly kept: number;
  readonly withCopy: number;
  readonly updatesOff: number;
  readonly waiting: number;
  readonly skipped: Partial<Record<SkipCode, number>>;
  readonly run: { purpose: ListRun["purpose"]; status: ListRun["status"]; list: ListName | null; page: number; found: number } | null;
  readonly stopped: StoppedState | null;
  readonly backup: BackupView | null;
  readonly lastCopyAt: number | null;
  readonly htmlInstead: boolean;
  readonly held: boolean;
  readonly first: FirstCopyView | null;
  readonly swap: SwapView | null;
}

function isState(value: unknown): value is KeepState {
  const state = value as Partial<KeepState> | null;
  return Boolean(state && state.v === 1 && state.settings && state.works && Array.isArray(state.queue) && state.pacer);
}

const backoff = (attempts: number) => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
const batchLeft = (state: KeepState) => state.queue.filter((queued) => queued.batch).length;
const backupOf = (state: KeepState) => (state.run?.purpose === "backup" ? state.run : null);
const holdOver = (at: number | undefined, now: number) => at === undefined || at > now || now - at >= CHECK_EVERY_MS;

function checkDue(state: KeepState, user: string, now: number): boolean {
  return now - (state.checkedAt?.[user] ?? state.pacer.lastCheckAt) >= CHECK_EVERY_MS && holdOver(state.contradicted?.[user], now);
}

function backupBusy(state: KeepState): boolean {
  const run = backupOf(state);
  return run !== null && (run.status === "running" || batchLeft(state) > 0);
}

export class KeepACopy {
  #state: KeepState | null = null;
  #sent = 0;
  #busy: Promise<unknown> = Promise.resolve();
  #quiet = false;
  #scope: Scope;
  #dirty = new Set<string>();
  #settingsChanged = false;
  #told: AO3Wait | null = null;
  #broughtIn = false;
  #subscriptionsReady = false;

  constructor(private readonly ports: KeepPorts, private readonly defaults: Settings = DEFAULT_SETTINGS, scope: Scope = "") {
    this.#scope = scope;
  }

  async #load(): Promise<KeepState> {
    if (!this.#state) {
      const scope = this.#scope;
      const stored = scope === null ? undefined : await this.ports.read(scope);
      const pacer = (stored as Partial<KeepState> | undefined)?.pacer;
      this.#state ??= isState(stored) ? { ...stored, settings: { ...this.defaults, ...stored.settings }, pending: stored.pending ?? null }
        : { ...newState(this.ports.clock.now(), this.defaults), ...(typeof pacer?.dueAt === "number" ? { pacer } : {}) };
      if (this.#state.pacer.rules !== PACER_RULES) {
        onTodaysRules(this.#state.pacer, this.ports.clock.now());
        this.#broughtIn = true;
      }
    }
    return this.#state;
  }

  async #write(state: KeepState): Promise<void> {
    if (this.#scope === null || (!state.settings.enabled && !this.#settingsChanged)) return;
    const changed = new Set(this.#dirty);
    await this.ports.write(state, changed, this.#scope);
    for (const id of changed) this.#dirty.delete(id);
    this.#settingsChanged = false;
  }

  #serial<T>(task: (state: KeepState) => Promise<T> | T): Promise<T> {
    const next = this.#busy.then(async () => {
      const state = await this.#load();
      const result = await task(state);
      await this.#write(state);
      return result;
    });
    this.#busy = next.catch(() => undefined);
    return next;
  }

  useScope(scope: Scope): Promise<void> {
    const next = this.#busy.then(() => {
      if (scope === this.#scope) return;
      this.#scope = scope;
      this.#state = null;
      this.#dirty.clear();
      this.#settingsChanged = false;
      this.#setQuiet(false);
    });
    this.#busy = next.catch(() => undefined);
    return next;
  }

  async enabled(): Promise<boolean> {
    return this.#scope !== null && (await this.#load()).settings.enabled;
  }

  async swapping(): Promise<CopyFormat | null> {
    if (this.#scope === null) return null;
    const state = await this.#load();
    return state.settings.enabled && !state.held && state.queue.some((queued) => queued.swap) ? state.settings.format : null;
  }

  async view(): Promise<KeepView> {
    const state = await this.#load();
    const all = Object.values(state.works);
    const works = all.filter((work) => !work.updatesOff);
    const skipped: Partial<Record<SkipCode, number>> = {};
    for (const work of works) if (work.skipped) skipped[work.skipped] = (skipped[work.skipped] ?? 0) + 1;
    const run = state.run;
    const now = this.ports.clock.now();
    const pacer = state.pacer;
    const reading = state.queue.length > 0 || run?.status === "running";
    const readerNext = state.queue.some((queued) => queued.pace === "reader") || backupOf(state)?.status === "running";
    const windowHeld = !readerNext && pacer.window.reads >= WINDOW_MAX_READS && now - pacer.window.startedAt < WINDOW_MS;
    const nextAt = Math.max(pacer.dueAt, windowHeld ? pacer.window.startedAt + WINDOW_MS : 0);
    const stopped: StoppedState | null = pacer.stopped && pacer.stopped.until > now ? { ...pacer.stopped }
      : (pacer.slowedUntil ?? 0) - now > PAUSE_SHOWN_MS ? { code: "slow_down", until: pacer.slowedUntil as number, fromAO3: true }
      : pacer.busySince !== undefined && now - pacer.busySince >= BUSY_SAID_MS && reading && nextAt - now <= BUSY_EVERY_MS
        ? { code: "slow_down", until: pacer.dueAt, unavailable: true }
      : pacer.formatOff === state.settings.format && state.queue.length > 0 ? { code: "format_off", until: Math.max(now, pacer.dueAt) }
      : null;
    return {
      settings: structuredClone(state.settings),
      user: state.user,
      kept: works.length,
      withCopy: works.filter((w) => w.copy).length,
      updatesOff: all.length - works.length,
      waiting: state.queue.length,
      skipped,
      run: run ? { purpose: run.purpose, status: run.status, list: run.lists[run.list] ?? null, page: run.page, found: run.found } : null,
      stopped,
      backup: this.#backupView(state, stopped !== null, now),
      lastCopyAt: works.reduce<number | null>((last, work) => (work.copy && work.copy.savedAt > (last ?? 0) ? work.copy.savedAt : last), null),
      htmlInstead: pacer.htmlFor === state.settings.format,
      held: state.held === true,
      first: this.#firstView(state, stopped !== null),
      swap: this.#swapView(state, stopped !== null),
    };
  }

  #swapView(state: KeepState, siteStopped: boolean): SwapView | null {
    const left = state.queue.filter((queued) => queued.swap).length;
    if (left === 0) return null;
    return { left, estimateMs: siteStopped || state.held || backupOf(state)?.held ? null : left * WORK_PACE_MS };
  }

  #firstView(state: KeepState, siteStopped: boolean): FirstCopyView | null {
    if (backupOf(state)) return null;
    const left = batchLeft(state);
    if (left === 0) return null;
    return { left, estimateMs: siteStopped || state.held ? null : left * WORK_PACE_MS };
  }

  #backupView(state: KeepState, siteStopped: boolean, now: number): BackupView | null {
    const run = backupOf(state);
    if (!run || !backupBusy(state)) return null;
    const left = batchLeft(state);
    const readingLists = run.status === "running";
    const measured = run.pace && run.pace.left - left >= PACE_MIN_WORKS ? (now - run.pace.at) / (run.pace.left - left) : null;
    return {
      state: run.held ? "stopped" : "running",
      done: Math.max(0, run.found - left),
      total: run.found,
      readingLists,
      estimateMs: readingLists || siteStopped || run.held ? null : left * (measured ?? WORK_PACE_MS),
    };
  }

  updateSettings(patch: Partial<Settings>): Promise<void> {
    return this.#serial((state) => {
      const format = patch.format && COPY_FORMATS.includes(patch.format) ? patch.format : state.settings.format;
      const before = JSON.stringify(state.settings);
      const was = state.settings.format;
      state.settings = {
        enabled: typeof patch.enabled === "boolean" ? patch.enabled : state.settings.enabled,
        triggers: { ...state.settings.triggers, ...(patch.triggers ?? {}) },
        weeklyCheck: typeof patch.weeklyCheck === "boolean" ? patch.weeklyCheck : state.settings.weeklyCheck,
        format,
        locked: typeof patch.locked === "boolean" ? patch.locked : state.settings.locked,
      };
      if (state.settings.locked && state.settings.enabled && !this.ports.ownerLists) this.#requeue(state, ["locked"]);
      if (!state.settings.enabled) this.#switchedOff(state);
      if (format !== was) {
        state.queue = state.queue.filter((queued) => !queued.swap);
        for (const work of Object.values(state.works)) {
          if (work.copy?.inPlaceOf === undefined || work.copy.format !== format) continue;
          const { inPlaceOf: _was, swap: _tried, ...copy } = work.copy;
          work.copy = copy;
          this.#dirty.add(work.workId);
        }
      }
      if ((state.pacer.formatOff ?? state.pacer.htmlFor ?? format) !== format) this.#formatOffered(state);
      if (JSON.stringify(state.settings) !== before) this.#settingsChanged = true;
      this.#setQuiet(this.#quietFor(state));
    });
  }

  #switchedOff(state: KeepState): void {
    state.user = null;
    delete state.held;
    if (state.run?.status === "running") this.#endRun(state, state.run, false);
    if (state.run) state.run = { ...state.run, user: "" };
    delete state.checkedAt;
    delete state.contradicted;
    delete state.ao3Subscriptions;
  }

  switchOff(scope: string): Promise<void> {
    const next = this.#busy.then(async () => {
      if (scope === this.#scope) return;
      const stored = this.ports.readCore ? await this.ports.readCore(scope) : await this.ports.read(scope);
      if (!isState(stored)) return;
      if (!stored.settings.enabled && stored.user === null && stored.run?.status !== "running" && !stored.run?.user && !stored.checkedAt && !stored.contradicted && !stored.ao3Subscriptions) return;
      const state: KeepState = { ...stored, pending: stored.pending ?? null, settings: { ...stored.settings, enabled: false } };
      this.#switchedOff(state);
      await this.ports.write(state, new Set(), scope);
    });
    this.#busy = next.catch(() => undefined);
    return next;
  }

  noteUser(user: string | null): Promise<void> {
    return this.#serial((state) => {
      if (!state.settings.enabled) return;
      if (user && AO3_USERNAME_PATTERN.test(user)) this.#signedIn(state, user);
      else if (user === null) state.signedOutSeen = true;
    });
  }

  #signedIn(state: KeepState, user: string): void {
    state.user = user;
    const now = this.ports.clock.now();
    const checkedAt = (state.checkedAt ??= {});
    checkedAt[user] ??= now;
    const away = Object.entries(checkedAt).filter(([name]) => name !== user).sort((a, b) => a[1] - b[1]);
    away.forEach(([name, at], i) => {
      if (now - at >= CHECKED_KEEP_MS || i < away.length - (CHECKED_KEEP_COUNT - 1)) delete checkedAt[name];
    });
    const contradicted = state.contradicted ?? {};
    for (const [name, at] of Object.entries(contradicted)) if (holdOver(at, now)) delete contradicted[name];
    if (state.run?.status === "running" && state.run.user !== user) this.#endRun(state, state.run, false);
    if (state.pacer.stopped?.code === "signed_out") state.pacer.stopped = null;
    if (state.signedOutSeen && state.settings.enabled) {
      delete state.signedOutSeen;
      this.#requeue(state, ["needs_sign_in"]);
    }
  }

  retrySkipped(): Promise<void> {
    return this.#serial((state) => {
      if (state.settings.enabled) this.#requeue(state, RETRYABLE_SKIPS);
    });
  }

  #requeue(state: KeepState, codes: readonly SkipCode[]): void {
    for (const { workId, skipped, updatesOff } of Object.values(state.works)) {
      if (updatesOff || !skipped || !codes.includes(skipped)) continue;
      this.#keep(state, workId).skipped = null;
      this.#enqueue(state, { workId, pace: "reader" });
    }
  }

  notePage(page: WorkPageRead, trigger: Trigger | "visit", loaded = trigger === "visit"): Promise<void> {
    return this.#serial((state) => {
      if (this.#scope === null || !state.settings.enabled) return;
      const { pacer } = state;
      const format = state.settings.format;
      const chosen = page.downloads[format];
      const named = chosen !== undefined || page.unread?.includes(format) === true;
      const html = named ? undefined : this.#htmlOf(page);
      if (loaded && named) this.#offered(state);
      else if (loaded && html) this.#htmlInstead(state);
      else if (loaded) this.#formatNotOffered(state, this.ports.clock.now(), true);
      const link = pacer.formatOff === format ? undefined : pacer.htmlFor === format ? this.#htmlOf(page) : chosen;
      if (!this.#keeps(state, page.workId, trigger)) return;
      const work = this.#keep(state, page.workId, page);
      const at = Object.values(page.downloads)[0]?.updatedAt ?? null;
      const stale = !work.copy || !serves(work.copy, format);
      if (work.restricted && !state.settings.locked) {
        if (!work.copy && work.skipped !== "locked") this.#leftLocked(state, null, work);
      } else if (work.restricted) {
        if (stale || (at !== null && at !== work.listed)) this.#enqueue(state, { workId: work.workId, pace: "reader", ...(at === null ? {} : { listed: at }) }, true);
      } else if (link && link !== chosen && work.copy?.format === "html" && work.copy.updatedAt === link.updatedAt) {
        work.copy = { ...work.copy, inPlaceOf: format };
      } else if (link && (stale || work.copy?.updatedAt !== link.updatedAt)) {
        this.#enqueue(state, { workId: work.workId, pace: "reader", link, ...(link === chosen ? {} : { linkFor: format }) });
      } else if (!link && pacer.formatOff === format && (stale || work.copy?.updatedAt !== at)) {
        this.#enqueue(state, { workId: work.workId, pace: "reader" }, true);
      } else if (!link && trigger !== "visit" && !work.copy) {
        this.#enqueue(state, { workId: work.workId, pace: "reader" }, true);
      }
    });
  }

  noteWork(workId: string, trigger: Trigger): Promise<void> {
    return this.#serial((state) => {
      if (!this.#keeps(state, workId, trigger)) return;
      const work = this.#keep(state, workId);
      if (work.restricted && !state.settings.locked) this.#leftLocked(state, null, work);
      else if (!work.copy) this.#enqueue(state, { workId, pace: "reader" }, true);
    });
  }

  startBackup(): Promise<"started" | "running" | "no_user"> {
    return this.#serial((state) => {
      if (!state.user) return "no_user";
      if (backupBusy(state)) return "running";
      state.run = { purpose: "backup", user: state.user, lists: BACKUP_LISTS, list: 0, page: 1, found: 0, status: "running" };
      return "started";
    });
  }

  stopBackup(): Promise<void> {
    return this.#serial((state) => {
      const run = backupOf(state);
      if (run && backupBusy(state)) run.held = true;
      this.#setQuiet(this.#quietFor(state));
    });
  }

  resumeBackup(): Promise<void> {
    return this.#serial((state) => {
      const run = backupOf(state);
      if (run) delete run.held;
      this.#setQuiet(this.#quietFor(state));
    });
  }

  pause(): Promise<void> {
    return this.#serial((state) => {
      if (state.settings.enabled) state.held = true;
      this.#setQuiet(this.#quietFor(state));
    });
  }

  resume(): Promise<void> {
    return this.#serial((state) => {
      delete state.held;
      this.#setQuiet(this.#quietFor(state));
    });
  }

  /**
   * Starts a read of the reader's AO3 work subscriptions, every page, with
   * their session, at the reader's pace, when one is due: a day after the
   * last whole read, an hour after one cut short. Only work ids are kept.
   */
  readSubscriptions(): Promise<"started" | "running" | "not_due" | "no_user" | "busy" | "off"> {
    return this.#serial((state) => {
      if (this.#scope === null || !state.settings.enabled) return "off";
      const read = state.ao3Subscriptions;
      if (state.run?.status === "running") return state.run.purpose === "subscriptions" ? "running" : "busy";
      // A backup still copying what its lists found keeps its run.
      if (backupBusy(state)) return "busy";
      if (read?.unsent) return "not_due";
      if (!state.user || state.signedOutSeen) return "no_user";
      const now = this.ports.clock.now();
      const since = (at: number | undefined, ms: number) => at === undefined || at > now || now - at >= ms;
      if (!since(read?.lastReadAt, SUBSCRIPTIONS_EVERY_MS) || !since(read?.triedAt, SUBSCRIPTIONS_RETRY_MS)) return "not_due";
      state.run = { purpose: "subscriptions", user: state.user, lists: ["subscriptions"], list: 0, page: 1, found: 0, status: "running", startedAt: now, seen: [] };
      return "started";
    });
  }

  /** The whole read Trace hasn't taken yet, if any. */
  async subscriptionsRead(): Promise<SubscriptionsRead | null> {
    if (this.#scope === null) return null;
    const unsent = (await this.#load()).ao3Subscriptions?.unsent;
    return unsent ? structuredClone(unsent) : null;
  }

  /** Trace has the read begun at `readAt`, or will never take it. */
  subscriptionsSent(readAt: number): Promise<void> {
    return this.#serial((state) => {
      if (state.ao3Subscriptions?.unsent?.readAt === readAt) delete state.ao3Subscriptions.unsent;
    });
  }

  /** Reading is off: a read under way ends, and nothing of the reads stays. */
  stopSubscriptions(): Promise<void> {
    return this.#serial((state) => {
      if (state.run?.purpose === "subscriptions") state.run = null;
      delete state.ao3Subscriptions;
    });
  }

  syncLibrary(list: LibraryList): Promise<{ readonly added: number; readonly released: number }> {
    return this.#serial((state) => {
      let added = 0;
      let released = 0;
      const keep = new Set<string>();
      for (const { workId, chapters } of list.keep) {
        if (!ID_PATTERN.test(workId) || keep.has(workId)) continue;
        keep.add(workId);
        if (!state.settings.enabled) continue;
        const known = state.works[workId];
        const work = this.#keep(state, workId);
        const before = work.library?.chapters ?? null;
        const resumed = work.updatesOff === true;
        delete work.updatesOff;
        work.library = { chapters: typeof chapters === "number" && Number.isSafeInteger(chapters) && chapters >= 0 ? chapters : null };
        if (!known) added += 1;
        if (!work.copy) {
          if (!known || resumed || !work.skipped) this.#enqueue(state, { workId, pace: "reader", batch: true });
        } else if (resumed || (work.library.chapters !== null && before !== null && work.library.chapters > before)) {
          this.#enqueue(state, { workId, pace: "check" }, true);
        }
      }
      const release = (work: KeptWork) => {
        if (work.updatesOff) return;
        work.updatesOff = true;
        this.#dirty.add(work.workId);
        this.#drop(state, work.workId);
        released += 1;
      };
      for (const workId of list.drop) {
        const work = state.works[workId];
        if (work && !keep.has(workId)) release(work);
      }
      if (list.whole) for (const work of Object.values(state.works)) if (work.library && !keep.has(work.workId)) release(work);
      this.#setQuiet(this.#quietFor(state));
      return { added, released };
    });
  }

  want(works: readonly WantedWork[]): Promise<void> {
    return this.#serial((state) => {
      const now = this.ports.clock.now();
      const wanted = new Set<string>();
      for (const { workId, have, pace, locked } of works) {
        if (!state.settings.enabled || !ID_PATTERN.test(workId) || wanted.has(workId)) continue;
        wanted.add(workId);
        const prior = state.works[workId]?.wanted;
        const leftLocked = state.works[workId]?.skipped === "locked" && state.settings.locked;
        if (pace !== "reader" && !leftLocked && prior?.have === have && prior.doneAt !== null && now - prior.doneAt < WANT_MEMORY_MS) continue;
        const work = this.#keep(state, workId, locked ? { restricted: true } : undefined);
        work.wanted = { have, doneAt: null };
        delete work.updatesOff;
        if (work.copy && work.copy.updatedAt !== have) work.copy = null;
        work.skipped = null;
        this.#enqueue(state, { workId, pace: pace === "reader" ? "reader" : "check" });
      }
      state.queue = state.queue.filter((queued) => wanted.has(queued.workId) || queued.workId === state.pending?.workId);
    });
  }

  noteOffered(formats: readonly CopyFormat[]): Promise<void> {
    return this.#serial((state) => {
      if (this.#scope === null || !state.settings.enabled) return;
      if (state.pacer.stopped?.code === "format_off" && state.pacer.stopped.until > this.ports.clock.now()) return;
      if (formats.includes(state.settings.format)) this.#offered(state);
      else if (formats.includes("html")) this.#htmlInstead(state);
    });
  }

  holdUntil(until: number, code: StopCode): Promise<void> {
    return this.#serial((state) => {
      const now = this.ports.clock.now();
      const old = this.#broughtIn && oldHour(code, until, now);
      this.#broughtIn = false;
      const capped = Math.min(old ? now + PAUSE_MS : until, now + STOP_MAX_MS);
      if (capped <= now || capped <= (state.pacer.stopped?.until ?? 0)) return;
      state.pacer.stopped = { code, until: capped };
      if (code === "format_off") {
        state.pacer.formatOff = state.settings.format;
        delete state.pacer.htmlFor;
        this.#endSwaps(state);
      }
    });
  }

  async tick(): Promise<number | null> {
    const wait = await this.#serial(async (state) => {
      this.#told = null;
      this.#broughtIn = false;
      try {
        return await this.#step(state);
      } finally {
        const told = this.#told;
        this.#told = null;
        this.ports.answered?.(told);
        this.#setQuiet(this.#quietFor(state));
      }
    });
    // Told once the read is written.
    if (this.#subscriptionsReady) {
      this.#subscriptionsReady = false;
      this.ports.subscriptionsRead?.();
    }
    return wait;
  }

  #keeps(state: KeepState, workId: string, trigger: Trigger | "visit"): boolean {
    if (this.#scope === null || !state.settings.enabled || !ID_PATTERN.test(workId)) return false;
    const known = state.works[workId];
    if (known) return !known.updatesOff;
    return trigger === "visit" ? state.settings.triggers.open : state.settings.triggers[trigger];
  }

  #keep(state: KeepState, workId: string, page?: Partial<WorkPageRead>): KeptWork {
    const work = state.works[workId] ??= {
      workId, title: "Untitled", author: "Anonymous", fandom: "Unknown fandom", complete: false, restricted: false, copy: null, setAside: [], skipped: null,
    };
    this.#dirty.add(workId);
    if (page?.title) work.title = page.title;
    if (page?.author) work.author = page.author;
    if (page?.fandom) work.fandom = page.fandom;
    if (typeof page?.complete === "boolean") work.complete = page.complete;
    if (page?.restricted === true) work.restricted = true;
    return work;
  }

  #wantDone(work: KeptWork): void {
    if (work.wanted) work.wanted.doneAt = this.ports.clock.now();
  }

  #enqueue(state: KeepState, item: QueueItem, news = false): void {
    if (item.link && state.works[item.workId]?.restricted) {
      const { link: _dropped, linkFor: _for, ...rest } = item;
      item = rest;
    }
    if (item.link) item = { ...item, linkAt: this.ports.clock.now() };
    const queued = state.queue.find((each) => each.workId === item.workId);
    if (!queued) {
      state.queue.push(item);
      return;
    }
    if (item.link) {
      queued.link = item.link;
      if (item.linkAt !== undefined) queued.linkAt = item.linkAt;
      if (item.linkFor !== undefined) queued.linkFor = item.linkFor;
      else delete queued.linkFor;
    } else if (news && state.pending?.workId === item.workId) {
      queued.again = true;
    }
    if (item.listed !== undefined) queued.listed = item.listed;
    if (!item.swap) delete queued.swap;
    if (item.pace === "reader") queued.pace = "reader";
    if (item.batch) queued.batch = true;
  }

  #drop(state: KeepState, workId: string): void {
    state.queue = state.queue.filter((queued) => queued.workId !== workId);
  }

  #batchRunning(state: KeepState): boolean {
    const now = this.ports.clock.now();
    if (!state.settings.enabled || (state.pacer.stopped && state.pacer.stopped.until > now)) return false;
    if (backupOf(state)?.held || state.held) return false;
    return (state.run?.purpose === "backup" && state.run.status === "running") || state.queue.some((queued) => queued.batch || queued.swap);
  }

  #quietFor(state: KeepState): boolean {
    return state.settings.enabled && (state.pending !== null || this.#batchRunning(state));
  }

  #setQuiet(on: boolean): void {
    if (this.#quiet === on) return;
    this.#quiet = on;
    this.ports.quiet?.(on);
  }

  async #step(state: KeepState): Promise<number | null> {
    const now = this.ports.clock.now();
    const pacer = state.pacer;
    if (this.#scope === null || !state.settings.enabled) return null;
    if (state.pending) return this.#settle(state, state.pending);
    if (state.held) return null;
    if (pacer.stopped) {
      if (now < pacer.stopped.until) return pacer.stopped.code === "format_off" && state.queue.length === 0 && state.run?.status !== "running" ? null : pacer.stopped.until - now;
      pacer.stopped = null;
    }
    const backup = backupOf(state);
    if (backup?.held && !backupBusy(state)) delete backup.held;
    if (!backupBusy(state) && state.run?.status !== "running" && state.settings.weeklyCheck && state.user && checkDue(state, state.user, now)) {
      state.run = { purpose: "check", user: state.user, lists: CHECK_LISTS, list: 0, page: 1, found: 0, status: "running" };
    }
    const held = backupOf(state)?.held === true;
    const running = state.run?.status === "running" && !held ? state.run : null;
    const listing = backupOf(state)?.status === "running";
    const waits = (queued: QueueItem) => held || (queued.batch === true && listing);
    const ready = (queued: QueueItem) => !queued.swap && !waits(queued);
    const swap = () => state.queue.find((queued) => queued.swap === true && !waits(queued)) ?? null;
    const full = now - pacer.window.startedAt < WINDOW_MS && pacer.window.reads >= WINDOW_MAX_READS;
    let item = state.queue.find((queued) => queued.pace === "reader" && ready(queued)) ?? null;
    if (!item && running) {
      item = full && running.purpose === "check" ? swap() : null;
    } else if (!item) {
      const slow = state.queue.find(ready) ?? null;
      item = full ? swap() ?? slow : slow ?? swap();
    }
    const lockedWork = item ? state.works[item.workId] : undefined;
    if (item && lockedWork?.restricted && !state.settings.locked) {
      this.#leftLocked(state, item, lockedWork);
      return 0;
    }
    if (pacer.formatOff !== undefined && pacer.formatOff !== state.settings.format) delete pacer.formatOff;
    if (pacer.formatOff !== undefined && !held) {
      const look = this.#formatLook(state, waits, running !== null);
      if (look) {
        this.#forget(look);
        item = look;
      } else if (running) {
        item = null;
      } else if (state.queue.some((queued) => !waits(queued))) {
        this.#formatNotOffered(state, now, false);
        return FORMAT_OFF_MS;
      }
    }
    const pace: Pace | null = item ? item.pace : running ? (running.purpose === "check" ? "check" : "reader") : null;
    if (!pace) {
      pacer.failures = 0;
      pacer.retries = 0;
      delete pacer.busySince;
      delete pacer.wideGap;
      delete pacer.widenLeft;
      return null;
    }
    if (now - pacer.window.startedAt >= WINDOW_MS) pacer.window = { startedAt: now, reads: 0 };
    if (pace === "check" && pacer.window.reads >= WINDOW_MAX_READS) return pacer.window.startedAt + WINDOW_MS - now;
    if (now < pacer.dueAt) return pacer.dueAt - now;

    if (item?.batch && backup) {
      const left = batchLeft(state);
      if (!backup.pace || now - backup.pace.lastAt > PACE_GAP_MS || left > backup.pace.left) backup.pace = { at: now, left, lastAt: now };
      else backup.pace.lastAt = now;
    }
    if (item && (item.attempts ?? 0) >= MAX_ATTEMPTS) {
      const code = item.lastFailure === "save" ? "save_failed" : "failed";
      const work = this.#keep(state, item.workId);
      if (this.#swapMissed(state, item, work)) return 0;
      work.skipped = code;
      this.#wantDone(work);
      this.ports.skipped?.(item.workId, code);
      this.#drop(state, item.workId);
      return 0;
    }
    const turnAt = await this.ports.turn?.();
    if (typeof turnAt === "number" && turnAt > now) return turnAt - now;
    const gap = pace === "reader" ? Math.max(PAGE_GAP_MS + Math.floor(this.ports.random() * PAGE_GAP_JITTER_MS), pacer.wideGap ?? 0) : REQUEST_GAP_MS;
    pacer.dueAt = now + gap;
    pacer.window.reads += 1;
    if (item) {
      item.attempts = (item.attempts ?? 0) + 1;
      item.lastFailure = "request";
    }
    await this.#write(state);

    const sentBefore = this.#sent;
    const verdict = item ? await this.#workStep(state, item) : await this.#listStep(state, running!);
    const after = this.ports.clock.now();
    pacer.dueAt = Math.max(pacer.dueAt, after + gap);
    const sentNothing = this.#sent === sentBefore;
    if (sentNothing) pacer.window.reads = Math.max(0, pacer.window.reads - 1);
    const siteWide = (verdict.kind === "stop" && verdict.code !== "unreadable" && verdict.code !== "save_failed")
      || (verdict.kind === "retry" && !verdict.lost && (!verdict.busy || sentNothing));
    if (item && siteWide) item.attempts = Math.max(0, (item.attempts ?? 1) - 1);
    const fileWait = item?.link !== undefined && verdict.kind === "retry" && !verdict.lost;
    if (item && verdict.kind === "retry" && verdict.network) {
      this.#drop(state, item.workId);
      state.queue.push(item);
    }
    const failed = verdict.kind === "retry" && !verdict.busy && !verdict.lost && (verdict.network === true || verdict.server === true);
    const timeFromAO3 = verdict.kind === "retry" && !verdict.busy && !verdict.lost && !verdict.own && verdict.waitMs !== null;
    if (failed && !timeFromAO3) pacer.failures = (pacer.failures ?? 0) + 1;
    else if (timeFromAO3 || (verdict.kind !== "retry" && !(verdict.kind === "stop" && verdict.code === "save_failed"))) pacer.failures = 0;
    if (verdict.kind === "retry" && (verdict.busy || verdict.lost)) {
      pacer.dueAt = after + (verdict.waitMs ?? NETWORK_RETRY_MS);
    } else if (verdict.kind === "retry") {
      pacer.retries += 1;
      if (!verdict.offline) pacer.busySince ??= after;
      pacer.dueAt = after + Math.min(STOP_MAX_MS, Math.max(pacer.retries === 1 ? BUSY_FIRST_MS : BUSY_EVERY_MS, pace === "check" ? REQUEST_GAP_MS : 0, timeFromAO3 ? verdict.waitMs ?? 0 : 0));
      if (timeFromAO3) pacer.slowedUntil = pacer.dueAt;
      if (!verdict.network) {
        pacer.wideGap = pacer.wideGap === undefined ? WIDE_GAP_MS : WIDE_GAP_MAX_MS;
        pacer.widenLeft = WIDEN_FOR;
      }
    } else {
      pacer.retries = 0;
      if (verdict.kind === "stop") this.#stop(state, verdict.code, verdict.waitMs, after, true);
    }
    if (item && fileWait) item.linkAt = Math.max(item.linkAt ?? 0, pacer.dueAt);
    const told = state.pacer.stopped as KeepState["pacer"]["stopped"];
    if (verdict.kind === "stop" && told?.fromAO3) this.#told = { code: told.code, until: told.until };
    else if (verdict.kind === "retry" && !verdict.busy && !verdict.lost && !verdict.offline) this.#told = { code: "slow_down", until: pacer.dueAt };
    if (verdict.kind === "ok" && !sentNothing && item && !state.queue.some((queued) => queued.workId === item.workId)) pacer.misses = 0;
    if (verdict.kind !== "retry" && !sentNothing) delete pacer.busySince;
    if (verdict.kind === "ok" && !sentNothing && pace === "reader" && pacer.widenLeft !== undefined) {
      if (pacer.widenLeft <= 1) {
        delete pacer.widenLeft;
        delete pacer.wideGap;
      } else pacer.widenLeft -= 1;
    }
    const stopped = state.pacer.stopped as KeepState["pacer"]["stopped"];
    const wait = Math.max(0, (stopped?.until ?? pacer.dueAt) - after);
    return state.pending ? Math.min(wait, SETTLE_RECHECK_MS) : wait;
  }

  async #fetch(url: string, as: "page" | "file", credentials: "omit" | "include"): Promise<Fetched> {
    if (credentials === "include" && !mayUseSession(url)) credentials = "omit";
    const answer = as === "page" ? await this.ports.fetchPage(url, credentials) : await this.ports.fetchFile(url, credentials);
    if (answer.kind !== "failed" || answer.code !== "busy") this.#sent += 1;
    return answer;
  }

  #stop(state: KeepState, code: StopCode, waitMs: number | null, now: number, answered = false): void {
    state.pacer.retries = 0;
    state.pacer.misses = 0;
    state.pacer.failedSaves = 0;
    const unavailable = waitMs === null && !NOT_AO3_FAILING.includes(code) && code !== "format_off" && (state.pacer.failures ?? 0) >= MAX_CONSECUTIVE_RETRIES;
    const least = code === "challenge" || code === "forbidden" ? REFUSAL_MS : code === "unreadable" ? UNREADABLE_MS
      : code === "slow_down" || code === "wrong_host" ? PAUSE_MS : STOP_MS;
    const wait = code === "signed_out" ? STOP_MAX_MS : code === "format_off" ? FORMAT_OFF_MS : Math.min(STOP_MAX_MS, Math.max(least, waitMs ?? 0));
    if (code === "format_off") {
      state.pacer.formatOff = state.settings.format;
      delete state.pacer.htmlFor;
      this.#endSwaps(state);
    }
    const fromAO3 = answered && !NOT_AO3_FAILING.includes(code);
    state.pacer.stopped = { code, until: now + wait, ...(unavailable ? { unavailable: true as const } : {}), ...(fromAO3 ? { fromAO3: true as const } : {}) };
  }

  #formatNotOffered(state: KeepState, now: number, seen: boolean): void {
    state.pacer.formatOff = state.settings.format;
    delete state.pacer.htmlFor;
    this.#endSwaps(state);
    const stopped = state.pacer.stopped;
    if (stopped && stopped.code !== "format_off" && stopped.until > now) return;
    state.pacer.stopped = { code: "format_off", until: now + FORMAT_OFF_MS, ...(seen ? { fromAO3: true as const } : {}) };
  }

  #formatOffered(state: KeepState): void {
    delete state.pacer.formatOff;
    delete state.pacer.htmlFor;
    if (state.pacer.stopped?.code === "format_off") state.pacer.stopped = null;
  }

  #htmlInstead(state: KeepState, working?: string): void {
    this.#formatOffered(state);
    state.pacer.htmlFor = state.settings.format;
    this.#endSwaps(state, working);
  }

  #endSwaps(state: KeepState, working?: string): void {
    state.queue = state.queue.filter((queued) => !queued.swap || queued.workId === working || queued.workId === state.pending?.workId);
  }

  #offered(state: KeepState): void {
    this.#formatOffered(state);
    if (this.ports.ownerLists) return;
    const format = state.settings.format;
    const now = this.ports.clock.now();
    const after = state.swapAfter ?? 0;
    if (after > now && after - now <= SWAP_AGAIN_MS) return;
    const queued = new Set(state.queue.map((each) => each.workId));
    for (const work of Object.values(state.works)) {
      if (!work.copy || work.updatesOff || work.skipped || queued.has(work.workId) || !swapDue(work.copy, format, now)) continue;
      if (work.restricted && !(state.settings.locked && state.user && !state.signedOutSeen)) continue;
      state.queue.push({ workId: work.workId, pace: "reader", swap: true });
    }
  }

  #swaps(copy: Copy | null, version: string, format: CopyFormat): boolean {
    return !this.ports.ownerLists && copy !== null && copy.updatedAt === version && swapDue(copy, format, this.ports.clock.now());
  }

  #swapMissed(state: KeepState, item: QueueItem, work: KeptWork): boolean {
    const copy = work.copy;
    if (!item.swap || !copy || !standsIn(copy, state.settings.format)) return false;
    const now = this.ports.clock.now();
    work.copy = { ...copy, swap: { tries: (copy.swap?.tries ?? 0) + 1, at: now } };
    this.#drop(state, item.workId);
    state.swapMisses = (state.swapMisses ?? 0) + 1;
    if (state.swapMisses >= SWAP_MISSES_MAX) {
      delete state.swapMisses;
      state.swapAfter = now + SWAP_AGAIN_MS;
      this.#endSwaps(state);
    }
    return true;
  }

  #htmlOf(page: WorkPageRead): DownloadLink | undefined {
    return page.downloads.html;
  }

  #formatLook(state: KeepState, waits: (queued: QueueItem) => boolean, reading: boolean): QueueItem | null {
    const open = (queued: QueueItem) => state.works[queued.workId]?.restricted !== true && !waits(queued);
    const waiting = state.queue.find(open);
    if (waiting || reading || this.ports.ownerLists || !state.queue.some((queued) => !waits(queued))) return waiting ?? null;
    const copied = Object.values(state.works).find((work) => !work.restricted && !work.updatesOff && work.copy !== null && !work.skipped);
    if (!copied) return null;
    this.#enqueue(state, { workId: copied.workId, pace: "check" });
    return state.queue.find((queued) => queued.workId === copied.workId) ?? null;
  }

  #saveFailed(state: KeepState, workId: string, now: number): Verdict | null {
    const item = state.queue.find((queued) => queued.workId === workId);
    if (item) item.lastFailure = "save";
    state.pacer.dueAt = Math.max(state.pacer.dueAt, now + backoff(item?.attempts ?? 1));
    state.pacer.failedSaves = (state.pacer.failedSaves ?? 0) + 1;
    return state.pacer.failedSaves >= SAVE_FAILS_MAX ? { kind: "stop", code: "save_failed", waitMs: null } : null;
  }

  #miss(state: KeepState): Verdict | null {
    state.pacer.misses += 1;
    return state.pacer.misses >= MISSES_MAX ? { kind: "stop", code: "unreadable", waitMs: null } : null;
  }

  async #workStep(state: KeepState, item: QueueItem): Promise<Verdict> {
    const work = this.#keep(state, item.workId);
    const format = state.settings.format;
    const skip = this.#skipper(state, item, work);
    if (work.restricted) {
      if (!state.settings.locked) return this.#leftLocked(state, item, work);
      if (item.link && item.linkLocked && this.#fresh(item, readDownloadLink(item.link.url)?.format, this.#lockedFormat(state))) {
        const verdict = await this.#fileStep(state, item, work, item.link, "omit", item.listed);
        if (verdict.kind === "retry" && verdict.lost) this.#forget(item);
        return verdict;
      }
      this.#forget(item);
      return this.#lockedStep(state, item, work);
    }
    if (item.link && (item.linkLocked || !this.#fresh(item, item.linkFor ?? readDownloadLink(item.link.url)?.format, format))) this.#forget(item);
    if (!item.link) {
      const chapter = item.chapter;
      const answer = chapter
        ? await this.#fetch(`${AO3_ORIGIN}/works/${item.workId}/chapters/${chapter}?view_adult=true`, "page", "omit")
        : await this.#fetch(`${AO3_ORIGIN}/works/${item.workId}?view_adult=true`, "page", "omit");
      const verdict = classifyAnswer(answer, "page", this.ports.clock.now());
      if (verdict.kind === "ok") delete item.chapter;
      const notice = verdict.kind === "ok" && !chapter ? adultNoticeChapter(answer, item.workId) : null;
      if (notice) {
        item.chapter = notice;
        item.attempts = 0;
        return verdict;
      }
      if (chapter && verdict.kind === "skip" && verdict.code === "gone") return skip("no_download");
      const page = answer.kind === "response" && verdict.kind === "ok" ? readWorkPage(answer.text ?? "") : null;
      if ((verdict.kind === "skip" && verdict.code === "needs_sign_in") || (verdict.kind === "ok" && (page ? page.restricted : isRestrictedPage(answer.kind === "response" ? answer.text ?? "" : "")))) {
        return this.#nowLocked(item, work, verdict);
      }
      if (verdict.kind === "skip") return skip(verdict.code);
      if (verdict.kind !== "ok") return verdict;
      const mine = page?.workId === item.workId ? page : null;
      const chosen = mine?.downloads[format];
      const named = chosen !== undefined || mine?.unread?.includes(format) === true;
      const html = mine && !named ? this.#htmlOf(mine) : undefined;
      if (mine && !named && !html) return { kind: "stop", code: "format_off", waitMs: null };
      if (mine && named) this.#offered(state);
      else if (mine) this.#htmlInstead(state, item.workId);
      const link = chosen ?? html;
      if (!mine || !link) return skip("no_download");
      this.#keep(state, item.workId, mine);
      const copy = work.copy;
      const swap = link === chosen && this.#swaps(copy, link.updatedAt, format);
      if (swap) item.swap = true;
      else if (copy?.updatedAt !== link.updatedAt) delete item.swap;
      else if (this.#swapMissed(state, item, work)) return verdict;
      if (!swap && copy?.updatedAt === link.updatedAt && (serves(copy, format) || (link === html && copy.format === "html"))) {
        if (link === html && copy.inPlaceOf !== format) work.copy = { ...copy, inPlaceOf: format };
        this.#wantDone(work);
        this.#drop(state, item.workId);
        return verdict;
      }
      item.link = link;
      item.linkAt = this.ports.clock.now();
      if (link === html) item.linkFor = format;
      else delete item.linkFor;
      item.attempts = 0;
      return verdict;
    }
    return this.#fileStep(state, item, work, item.link, "omit");
  }

  #fresh(item: QueueItem, format: CopyFormat | undefined, wanted: CopyFormat): boolean {
    return format === wanted && this.ports.clock.now() - (item.linkAt ?? 0) <= LINK_MAX_AGE_MS;
  }

  #forget(item: QueueItem): void {
    delete item.link;
    delete item.linkAt;
    delete item.linkFor;
    delete item.linkLocked;
  }

  #lockedFormat(state: KeepState): CopyFormat {
    return state.pacer.htmlFor === state.settings.format ? "html" : state.settings.format;
  }

  #skipper(state: KeepState, item: QueueItem, work: KeptWork): (code: SkipCode) => Verdict {
    return (code) => {
      if (code !== "gone" && this.#swapMissed(state, item, work)) return { kind: "skip", code };
      work.skipped = code;
      this.#wantDone(work);
      this.ports.skipped?.(work.workId, code);
      this.#drop(state, item.workId);
      return code === "gone" || code === "needs_sign_in" || code === "locked" ? { kind: "skip", code } : this.#miss(state) ?? { kind: "skip", code };
    };
  }

  #leftLocked(state: KeepState, item: QueueItem | null, work: KeptWork): Verdict {
    this.#dirty.add(work.workId);
    this.#wantDone(work);
    if (!work.copy) {
      work.skipped = "locked";
      this.ports.skipped?.(work.workId, "locked");
    }
    this.#drop(state, work.workId);
    if (item) this.#forget(item);
    return { kind: "skip", code: "locked" };
  }

  #nowLocked(item: QueueItem, work: KeptWork, verdict: Verdict): Verdict {
    work.restricted = true;
    delete item.chapter;
    this.#forget(item);
    item.attempts = 0;
    return verdict;
  }

  async #lockedStep(state: KeepState, item: QueueItem, work: KeptWork): Promise<Verdict> {
    const format = this.#lockedFormat(state);
    const skip = this.#skipper(state, item, work);
    const indexURL = `${AO3_ORIGIN}/works/${work.workId}/navigate`;
    const answer = await this.#fetch(indexURL, "page", "include");
    const verdict = classifyAnswer(answer, "session", this.ports.clock.now());
    if (verdict.kind === "skip") return skip(verdict.code);
    // Sent on elsewhere on AO3 (a story it hides, or signed out): as a redirect was, the story waits for sign-in.
    if (verdict.kind === "ok" && answer.kind === "response" && answer.url.split(/[?#]/)[0] !== indexURL) return skip("needs_sign_in");
    if (verdict.kind !== "ok" || answer.kind !== "response") return verdict;
    const index = readChapterIndex(answer.text ?? "");
    if (index?.workId === work.workId && index.signedIn === false) return skip("needs_sign_in");
    if (index?.workId !== work.workId || index.signedIn !== true) return skip("no_download");
    this.#keep(state, work.workId, { title: index.title, author: index.author });
    const version = lockedVersion(index);
    const swap = format === state.settings.format && this.#swaps(work.copy, version, format);
    if (swap) item.swap = true;
    else delete item.swap;
    if (!swap && work.copy?.updatedAt === version && (serves(work.copy, state.settings.format) || work.copy.format === format)) {
      if (!serves(work.copy, state.settings.format)) work.copy = { ...work.copy, inPlaceOf: state.settings.format };
      if (item.listed !== undefined) work.listed = item.listed;
      this.#wantDone(work);
      this.#drop(state, item.workId);
      return verdict;
    }
    item.link = { url: lockedFileURL(work.workId, index.title, format, version), updatedAt: version };
    item.linkAt = this.ports.clock.now();
    item.linkLocked = true;
    item.attempts = 0;
    return verdict;
  }

  async #fileStep(state: KeepState, item: QueueItem, work: KeptWork, link: DownloadLink, credentials: "omit" | "include", listed?: string): Promise<Verdict> {
    const format = readDownloadLink(link.url)?.format ?? state.settings.format;
    const skip = this.#skipper(state, item, work);
    const answer = await this.#fetch(link.url, "file", credentials);
    let verdict = classifyAnswer(answer, format, this.ports.clock.now());
    if (format === "html" && answer.kind === "response" && (verdict.kind === "ok" || (verdict.kind === "skip" && verdict.code === "not_a_file"))) {
      const size = answer.size ?? answer.bytes?.length ?? 0;
      if (size > MAX_HTML_BYTES) verdict = { kind: "skip", code: "too_large" };
      else if (answer.htmlWork !== item.workId) verdict = { kind: "skip", code: "not_a_file" };
    }
    const handle = answer.kind === "response" ? answer.handle : undefined;
    if (verdict.kind !== "ok" && handle) this.ports.release?.(handle);
    if (item.linkLocked && verdict.kind === "skip" && answer.kind === "response" && /^\/users\/login\b/i.test(new URL(answer.url).pathname)) return skip("no_download");
    if (verdict.kind === "skip" && verdict.code === "needs_sign_in" && credentials === "omit") return this.#nowLocked(item, work, verdict);
    if (verdict.kind === "skip") return skip(verdict.code);
    if (verdict.kind !== "ok" || answer.kind !== "response") return verdict;
    if (!handle) return this.#saveFailed(state, item.workId, this.ports.clock.now()) ?? verdict;
    const size = answer.size ?? answer.bytes?.length ?? 0;
    const old = work.copy;
    const shrank = old !== null && old.format === format && size < old.bytes * SHRINK_KEEP_RATIO;
    const canonical = copyFilename(work, format);
    let filename = canonical;
    const scoped = this.#scope !== "";
    const own = scoped && old !== null && old.format === format && (old.canonical ?? old.filename) === canonical ? ownName(old) : null;
    if (own) filename = own;
    const dated = shrank || work.setAside.includes(filename);
    if (dated) {
      const stamp = new Date(this.ports.clock.now()).toISOString();
      const label = `updated ${stamp.slice(0, 10)} ${stamp.slice(11, 13)}${stamp.slice(14, 16)}`;
      const taken = new Set([...work.setAside, old?.filename]);
      filename = copyFilename(work, format, label);
      for (let n = 2; taken.has(filename); n += 1) filename = copyFilename(work, format, `${label}-${n}`);
    }
    const conflict = dated || (scoped && !own) ? "uniquify" : "overwrite";
    try {
      this.#setQuiet(true);
      const downloadId = await this.ports.save({ workId: item.workId, updatedAt: link.updatedAt, filename, format, handle, conflict });
      state.pending = {
        workId: item.workId, downloadId, filename, bytes: size, format, updatedAt: link.updatedAt, setAside: shrank, handle, startedAt: this.ports.clock.now(),
        ...(scoped && !dated ? { canonical } : {}),
        ...(listed !== undefined ? { listed } : {}),
        ...(format !== state.settings.format ? { inPlaceOf: state.settings.format } : {}),
      };
    } catch {
      this.ports.release?.(handle);
      return this.#saveFailed(state, item.workId, this.ports.clock.now()) ?? verdict;
    }
    return verdict;
  }

  async #settle(state: KeepState, pending: PendingSave): Promise<number> {
    const result = await this.ports.settle(pending.downloadId, pending.handle).catch((): SaveState => ({ state: "interrupted", filename: null }));
    const now = this.ports.clock.now();
    if (result.state === "in_progress" && now - Math.max(pending.startedAt, result.progressAt ?? 0) < SETTLE_MAX_MS) return SETTLE_RECHECK_MS;
    state.pending = null;
    if (result.state !== "complete") await this.ports.cancel?.(pending.downloadId, pending.handle).catch(() => undefined);
    this.ports.release?.(pending.handle);
    if (result.state !== "complete") {
      const stop = this.#saveFailed(state, pending.workId, now);
      if (stop?.kind === "stop") this.#stop(state, stop.code, null, now);
      return Math.max(0, (state.pacer.stopped?.until ?? state.pacer.dueAt) - now);
    }
    state.pacer.misses = 0;
    state.pacer.failedSaves = 0;
    delete state.swapMisses;
    const work = this.#keep(state, pending.workId);
    const old = work.copy;
    const downloadId = result.downloadId ?? pending.downloadId;
    if (old && pending.setAside) {
      work.setAside.push(old.filename);
    } else if (old && old.downloadId !== downloadId && old.filename !== pending.filename && ownName(old) !== pending.filename) {
      await this.ports.remove(old.downloadId, old.path ?? old.filename, old.url).catch(() => undefined);
    }
    work.copy = {
      downloadId, filename: pending.filename, path: result.filename, bytes: pending.bytes,
      format: pending.format, updatedAt: pending.updatedAt, savedAt: now, url: pending.handle,
      ...(pending.canonical ? { canonical: pending.canonical } : {}),
      ...(pending.inPlaceOf ? { inPlaceOf: pending.inPlaceOf } : {}),
    };
    if (pending.listed !== undefined) work.listed = pending.listed;
    work.skipped = null;
    this.#wantDone(work);
    const queued = state.queue.find((each) => each.workId === pending.workId);
    const newer = queued?.link !== undefined && queued.link.updatedAt !== pending.updatedAt;
    if (queued && (newer || queued.again)) {
      if (!newer) delete queued.link;
      queued.attempts = 0;
      delete queued.lastFailure;
      delete queued.again;
    } else {
      this.#drop(state, pending.workId);
    }
    return Math.max(0, state.pacer.dueAt - now);
  }

  async #listStep(state: KeepState, run: ListRun): Promise<Verdict> {
    const list = run.lists[run.list];
    if (!list) {
      run.status = "finished";
      return { kind: "ok" };
    }
    const signedOut = this.#signedOutOf(state, run);
    if (state.user !== run.user) {
      this.#endRun(state, run, false);
      return { kind: "ok" };
    }
    if (run.confirm) return this.#confirmList(state, run);
    // A read of the subscriptions is as of when its first page is asked, not when it was queued.
    if (run.purpose === "subscriptions" && run.page === 1) run.startedAt = this.ports.clock.now();
    const answer = await this.#fetch(listPageURL(run.user, list, run.page), "page", "include");
    if (answer.kind === "redirect" && onAO3(answer.url)) {
      if (state.signedOutSeen) {
        delete run.errors;
        return signedOut();
      }
      delete run.errors;
      run.confirm = true;
      return { kind: "ok" };
    }
    const verdict = classifyAnswer(answer, "session", this.ports.clock.now());
    if (verdict.kind === "skip") {
      if (verdict.code === "needs_sign_in") {
        delete run.errors;
        return signedOut();
      }
      run.errors = verdict.code === "gone" ? MAX_ATTEMPTS : (run.errors ?? 0) + 1;
      if (run.errors >= MAX_ATTEMPTS) this.#nextList(state, run, false);
      return verdict;
    }
    if (verdict.kind !== "ok" || answer.kind !== "response") return verdict;
    const greeted = greetedUser(answer.text ?? "");
    if (greeted !== undefined && greeted !== run.user) return this.#contradicted(state, run, greeted, verdict);
    if (greeted === run.user) delete state.contradicted?.[run.user];
    if (run.purpose === "subscriptions") return this.#subscriptionsStep(state, run, answer.text ?? "", verdict);
    delete run.errors;
    const read = readListPage(answer.text ?? "", list);
    for (const listed of read.works) {
      const known = state.works[listed.workId];
      if (known?.updatesOff) continue;
      const stale = (work: KeptWork) => !work.copy || (listed.updatedAt !== null && listed.updatedAt !== (work.restricted ? work.listed : work.copy.updatedAt));
      const seen = listed.updatedAt === null ? {} : { listed: listed.updatedAt };
      if (run.purpose === "backup") {
        const fandom = listed.fandom && (known?.fandom ?? "Unknown fandom") === "Unknown fandom" ? { fandom: listed.fandom } : {};
        const work = this.#keep(state, listed.workId, list === "subscriptions" ? {} : { complete: listed.complete, restricted: listed.restricted, ...fandom });
        if (work.restricted && !state.settings.locked) this.#leftLocked(state, null, work);
        else if (stale(work)) this.#enqueue(state, { workId: listed.workId, pace: "reader", batch: true, ...seen });
      } else if (known?.copy && !listed.complete) {
        if (listed.restricted && !known.restricted) {
          known.restricted = true;
          this.#dirty.add(known.workId);
        }
        if (!stale(known)) continue;
        this.#dirty.add(known.workId);
        known.complete = listed.complete;
        this.#enqueue(state, { workId: listed.workId, pace: "check", ...seen }, true);
      }
    }
    if (run.purpose === "backup") {
      const seen = new Set(run.seen ?? []);
      for (const listed of read.works) seen.add(listed.workId);
      run.seen = [...seen];
      run.found = seen.size;
    } else {
      run.found += read.works.length;
    }
    if (read.next && run.page < MAX_LIST_PAGES) run.page += 1;
    else this.#nextList(state, run, !read.next);
    return verdict;
  }

  /** A page of the reader's AO3 work subscriptions: its ids, and nothing else. */
  #subscriptionsStep(state: KeepState, run: ListRun, html: string, verdict: Verdict): Verdict {
    // Not the Subscriptions page: tried again, three times in all, then the read is cut short.
    if (!isSubscriptionsPage(html)) {
      run.errors = (run.errors ?? 0) + 1;
      if (run.errors >= MAX_ATTEMPTS) this.#nextList(state, run, false);
      return { kind: "skip", code: "http_error" };
    }
    delete run.errors;
    const read = readListPage(html, "subscriptions");
    const seen = new Set(run.seen ?? []);
    for (const listed of read.works) seen.add(listed.workId);
    run.seen = [...seen];
    run.found = seen.size;
    // More than Trace takes: never sent, and not read again until the next day's read is due.
    if (seen.size > SUBSCRIPTIONS_MAX_WORKS || (read.next && run.page >= SUBSCRIPTIONS_MAX_PAGES)) {
      run.tooMany = true;
      this.#nextList(state, run, false);
    } else if (read.next) run.page += 1;
    else this.#nextList(state, run, true);
    return verdict;
  }

  async #confirmList(state: KeepState, run: ListRun): Promise<Verdict> {
    const answer = await this.#fetch(listPageURL(run.user, "bookmarks", 1), "page", "include");
    const verdict: Verdict = answer.kind === "redirect" && onAO3(answer.url) ? { kind: "skip", code: "no_download" } : classifyAnswer(answer, "session", this.ports.clock.now());
    if (verdict.kind === "retry" || verdict.kind === "stop") return verdict;
    if (verdict.kind === "skip" && verdict.code === "needs_sign_in") {
      delete run.confirm;
      delete run.errors;
      return this.#signedOutOf(state, run)();
    }
    const text = answer.kind === "response" ? answer.text ?? "" : "";
    const greeted = greetedUser(text);
    if (verdict.kind === "ok" && greeted !== undefined && greeted !== run.user) return this.#contradicted(state, run, greeted, verdict);
    if (verdict.kind === "ok" && pageSignedIn(text) === true && greeted === run.user) {
      delete state.contradicted?.[run.user];
      delete run.confirm;
      this.#nextList(state, run, false);
      return verdict;
    }
    run.errors = (run.errors ?? 0) + 1;
    if (run.errors >= MAX_ATTEMPTS) {
      delete run.confirm;
      this.#nextList(state, run, false);
    }
    return verdict.kind === "skip" ? verdict : { kind: "skip", code: "http_error" };
  }

  /**
   * The reader signed out: the queue stops. A read of their subscriptions is
   * only cut short, and none starts until a page shows them signed in: works
   * are copied signed out all the same.
   */
  #signedOutOf(state: KeepState, run: ListRun): () => Verdict {
    return () => {
      if (run.purpose !== "subscriptions") return { kind: "stop", code: "signed_out", waitMs: null };
      state.signedOutSeen = true;
      this.#endRun(state, run, false);
      return { kind: "skip", code: "needs_sign_in" };
    };
  }

  #contradicted(state: KeepState, run: ListRun, greeted: string, verdict: Verdict): Verdict {
    const contradicted = (state.contradicted ??= {});
    contradicted[run.user] = this.ports.clock.now();
    delete contradicted[greeted];
    this.#signedIn(state, greeted);
    return verdict;
  }

  /** `whole`: the list was read to its last page. */
  #nextList(state: KeepState, run: ListRun, whole: boolean): void {
    if (!whole) run.cut = true;
    delete run.errors;
    run.list += 1;
    run.page = 1;
    if (run.list >= run.lists.length) this.#endRun(state, run, true);
  }

  #endRun(state: KeepState, run: ListRun, done: boolean): void {
    delete run.errors;
    delete run.confirm;
    run.status = "finished";
    if (run.purpose === "subscriptions") {
      const reads = (state.ao3Subscriptions ??= {});
      const now = this.ports.clock.now();
      if (done && !run.cut) {
        const readAt = run.startedAt ?? now;
        reads.lastReadAt = readAt;
        delete reads.triedAt;
        reads.unsent = { workIds: [...(run.seen ?? [])].sort(byNumber), readAt };
        this.#subscriptionsReady = true;
      } else if (run.tooMany) {
        reads.lastReadAt = run.startedAt ?? now;
        delete reads.triedAt;
      } else {
        reads.triedAt = now;
      }
      state.run = null;
      return;
    }
    if (run.purpose !== "check") return;
    if (done) (state.checkedAt ??= {})[run.user] = state.pacer.lastCheckAt = this.ports.clock.now();
    state.run = null;
  }
}
