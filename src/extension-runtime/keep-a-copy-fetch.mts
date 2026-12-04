import { MAX_HTML_BYTES, ao3HtmlDownload, isBusyStatus, isChapterIndex, onAO3, type Fetched } from "./keep-a-copy.mjs";

export const HEAD_BYTES = 8_192;

async function readCapped(response: Response, limit: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function requestAO3(url: string, as: "text" | "file", timeoutMs: number, limit: number, credentials: "omit" | "include" = "omit"): Promise<Fetched> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let busy: Fetched | null = null;
  try {
    // A Chapter Index read signed in is followed wherever AO3 sends it, so AO3's refusal of a story it hides is shown
    // to this request, not left in the session for the reader's next page (`keepCopyFetchInTab`).
    const redirect = credentials === "include" && !isChapterIndex(url) ? "manual" : "follow";
    const response = await fetch(url, { credentials, redirect, signal: controller.signal });
    if (response.type === "opaqueredirect") return { kind: "redirect", url };
    if (response.url && !onAO3(response.url)) {
      await response.body?.cancel().catch(() => undefined);
      return { kind: "redirect", url: response.url };
    }
    const facts = {
      status: response.status,
      url: response.url || url,
      contentType: response.headers.get("content-type"),
      retryAfter: response.headers.get("retry-after"),
      cfMitigated: response.headers.get("cf-mitigated"),
    };
    if (isBusyStatus(facts.status)) busy = { kind: "response", ...facts, ...(as === "text" ? { text: "" } : {}) };
    const bytes = await readCapped(response, limit);
    if (!bytes) return busy ?? { kind: "failed", code: "too_large" };
    if (as === "text") return { kind: "response", ...facts, text: new TextDecoder().decode(bytes) };
    const handle = URL.createObjectURL(new Blob([bytes as BlobPart], { type: facts.contentType ?? "application/octet-stream" }));
    const html = /text\/html/i.test(facts.contentType ?? "") || /\.html?(?:[?#]|$)/i.test(url);
    const htmlWork = !html ? undefined : bytes.length > MAX_HTML_BYTES ? null : ao3HtmlDownload(new TextDecoder().decode(bytes));
    return { kind: "response", ...facts, bytes: bytes.slice(0, HEAD_BYTES), size: bytes.length, handle, ...(htmlWork === undefined ? {} : { htmlWork }) };
  } catch {
    return busy ?? { kind: "failed", code: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

export const OFFSCREEN_TARGET = "keep-a-copy-offscreen";

export type OffscreenAnswer = Exclude<Fetched, { kind: "response" }> | (Omit<Extract<Fetched, { kind: "response" }>, "bytes"> & { head: number[] });

export function toOffscreenAnswer(fetched: Fetched): OffscreenAnswer {
  if (fetched.kind !== "response") return fetched;
  const { bytes, ...rest } = fetched;
  return { ...rest, head: Array.from(bytes ?? []) };
}

export function fromOffscreenAnswer(answer: OffscreenAnswer): Fetched {
  if (answer.kind !== "response") return answer;
  const { head, ...rest } = answer;
  return { ...rest, bytes: Uint8Array.from(head) };
}

export const KEEP_ALIVE_PORT = "keep-a-copy-fetching";
export const KEEP_ALIVE_PING_MS = 20_000;
export const CLAIM_MS = 60_000;

export interface OffscreenFetcherDeps {
  fetchFile(url: string): Promise<Fetched>;
  revoke(handle: string): void;
  keepAlive(): () => void;
  setTimer(run: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export function offscreenFetcher(deps: OffscreenFetcherDeps) {
  let current: { url: string; answer: Promise<OffscreenAnswer> } | null = null;
  const unclaimed = new Map<string, unknown>();
  const claim = (handle: string) => {
    if (!unclaimed.has(handle)) return;
    deps.clearTimer(unclaimed.get(handle));
    unclaimed.delete(handle);
  };
  return {
    fetch(url: string): Promise<OffscreenAnswer> {
      if (current) return current.url === url ? current.answer : Promise.resolve({ kind: "failed", code: "busy" });
      const stop = deps.keepAlive();
      const answer = deps.fetchFile(url)
        .then((fetched): OffscreenAnswer => {
          const handle = fetched.kind === "response" ? fetched.handle : undefined;
          if (handle) {
            unclaimed.set(handle, deps.setTimer(() => {
              unclaimed.delete(handle);
              deps.revoke(handle);
            }, CLAIM_MS));
          }
          return toOffscreenAnswer(fetched);
        })
        .catch((): OffscreenAnswer => ({ kind: "failed", code: "network" }))
        .finally(() => {
          stop();
          current = null;
        });
      current = { url, answer };
      return answer;
    },
    claim,
    release(handle: string) {
      claim(handle);
      deps.revoke(handle);
    },
  };
}
