export type TabAnswer =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly url: string;
      readonly contentType: string | null;
      readonly retryAfter: string | null;
      readonly cfMitigated: string | null;
      readonly text?: string;
      readonly head?: number[];
      readonly size?: number;
      readonly handle?: string;
      readonly sha256?: string;
      readonly htmlWork?: string | null;
    }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "failed"; readonly code: "network" | "timeout" | "too_large" | "busy" | "lost" };

export function ao3HtmlDownloadOf(head: string, tail: string): string | null {
  if (!/<\/html>\s*$/i.test(tail)) return null;
  const at: Record<string, number> = {};
  for (const tag of head.matchAll(/<[a-z][a-z0-9]*\b([^<>]*)>/gi)) {
    const id = /\sid\s*=\s*"([^"<>]*)"/i.exec(` ${tag[1] ?? ""}`)?.[1];
    if ((id === "preface" || id === "chapters" || id === "outer") && at[id] === undefined) at[id] = (tag.index ?? 0) + tag[0].length;
  }
  const preface = at.preface;
  const chapters = at.chapters;
  if (preface === undefined || chapters === undefined || chapters < preface || at.outer !== undefined) return null;
  const opening = head.slice(preface, Math.min(chapters, preface + 8_192));
  const message = /<p\b[^<>]{0,512}\bclass\s*=\s*"[^"<>]*\bmessage\b[^"<>]*"[^<>]{0,512}>([\s\S]{0,4096}?)<\/p>/i.exec(opening)?.[1] ?? "";
  if (!/Posted originally on the/i.test(message.replace(/<[^<>]{0,512}>/g, " ").replace(/\s+/g, " "))) return null;
  if (!/<[a-z][a-z0-9]*\b[^<>]*\sclass\s*=\s*"[^"<>]*\buserstuff\b/i.test(head.slice(chapters, chapters + 65_536))) return null;
  const works = new Set(Array.from(message.replace(/<b\b[^<>]{0,512}>[\s\S]{0,4096}?<\/b>/gi, "").matchAll(/https?:\/\/(?:www\.)?archiveofourown\.org\/works\/([1-9][0-9]{0,19})(?![0-9])/gi), (match) => match[1] ?? ""));
  return works.size === 1 ? [...works][0] ?? null : null;
}

export async function keepCopyFetchInTab(url: string, as: "text" | "file", timeoutMs: number, limit: number, handle: string, credentials: "omit" | "include"): Promise<TabAnswer> {
  const scope = globalThis as unknown as { __traceKeepCopyFilesV1?: Map<string, { blob: Blob; timer: ReturnType<typeof setTimeout> }> };
  const files = (scope.__traceKeepCopyFilesV1 ??= new Map());
  if (!/^https:\/\/(?:download\.)?archiveofourown\.org\//.test(url)) return { kind: "failed", code: "network" };
  if (as === "file") {
    for (const [old, kept] of files) {
      clearTimeout(kept.timer);
      files.delete(old);
    }
  }

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  const block = new Uint8Array(64);
  let blockLength = 0;
  let total = 0;
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  const compress = (data: Uint8Array, at: number) => {
    for (let i = 0; i < 16; i += 1) {
      W[i] = (data[at + 4 * i]! << 24) | (data[at + 4 * i + 1]! << 16) | (data[at + 4 * i + 2]! << 8) | data[at + 4 * i + 3]!;
    }
    for (let i = 16; i < 64; i += 1) {
      const a = W[i - 15]!;
      const b = W[i - 2]!;
      W[i] = (W[i - 16]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + W[i - 7]! + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) | 0;
    }
    let [a, b, c, d, e, f, g, h] = [H[0]!, H[1]!, H[2]!, H[3]!, H[4]!, H[5]!, H[6]!, H[7]!];
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + W[i]!) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = H[0]! + a; H[1] = H[1]! + b; H[2] = H[2]! + c; H[3] = H[3]! + d;
    H[4] = H[4]! + e; H[5] = H[5]! + f; H[6] = H[6]! + g; H[7] = H[7]! + h;
  };
  const hash = (chunk: Uint8Array) => {
    total += chunk.length;
    let i = 0;
    if (blockLength > 0) {
      i = Math.min(64 - blockLength, chunk.length);
      block.set(chunk.subarray(0, i), blockLength);
      blockLength += i;
      if (blockLength < 64) return;
      compress(block, 0);
      blockLength = 0;
    }
    for (; i + 64 <= chunk.length; i += 64) compress(chunk, i);
    if (i < chunk.length) {
      block.set(chunk.subarray(i), 0);
      blockLength = chunk.length - i;
    }
  };
  const digest = () => {
    const bits = total * 8;
    block[blockLength] = 0x80;
    block.fill(0, blockLength + 1);
    if (blockLength >= 56) {
      compress(block, 0);
      block.fill(0);
    }
    const high = Math.floor(bits / 0x1_0000_0000);
    for (let i = 0; i < 4; i += 1) {
      block[56 + i] = (high >>> (24 - 8 * i)) & 0xff;
      block[60 + i] = (bits >>> (24 - 8 * i)) & 0xff;
    }
    compress(block, 0);
    return Array.from(H, (word) => word.toString(16).padStart(8, "0")).join("");
  };

  function ao3HtmlDownloadOf(head: string, tail: string): string | null {
    if (!/<\/html>\s*$/i.test(tail)) return null;
    const at: Record<string, number> = {};
    for (const tag of head.matchAll(/<[a-z][a-z0-9]*\b([^<>]*)>/gi)) {
      const id = /\sid\s*=\s*"([^"<>]*)"/i.exec(` ${tag[1] ?? ""}`)?.[1];
      if ((id === "preface" || id === "chapters" || id === "outer") && at[id] === undefined) at[id] = (tag.index ?? 0) + tag[0].length;
    }
    const preface = at.preface;
    const chapters = at.chapters;
    if (preface === undefined || chapters === undefined || chapters < preface || at.outer !== undefined) return null;
    const opening = head.slice(preface, Math.min(chapters, preface + 8_192));
    const message = /<p\b[^<>]{0,512}\bclass\s*=\s*"[^"<>]*\bmessage\b[^"<>]*"[^<>]{0,512}>([\s\S]{0,4096}?)<\/p>/i.exec(opening)?.[1] ?? "";
    if (!/Posted originally on the/i.test(message.replace(/<[^<>]{0,512}>/g, " ").replace(/\s+/g, " "))) return null;
    if (!/<[a-z][a-z0-9]*\b[^<>]*\sclass\s*=\s*"[^"<>]*\buserstuff\b/i.test(head.slice(chapters, chapters + 65_536))) return null;
    const works = new Set(Array.from(message.replace(/<b\b[^<>]{0,512}>[\s\S]{0,4096}?<\/b>/gi, "").matchAll(/https?:\/\/(?:www\.)?archiveofourown\.org\/works\/([1-9][0-9]{0,19})(?![0-9])/gi), (match) => match[1] ?? ""));
    return works.size === 1 ? [...works][0] ?? null : null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let busy: TabAnswer | null = null;
  try {
    const signedIn = credentials === "include";
    // A Chapter Index read signed in is followed wherever AO3 sends it: AO3 keeps its refusal of a story it hides
    // ("Sorry, you don't have permission…") in the session for the next page it shows, the reader's otherwise.
    const chapterIndex = /^https:\/\/archiveofourown\.org\/works\/[1-9][0-9]*\/navigate$/.test(url);
    const response = await fetch(url, { credentials: signedIn ? "include" : "omit", redirect: signedIn && !chapterIndex ? "manual" : "follow", signal: controller.signal });
    if (response.type === "opaqueredirect") return { kind: "redirect", url };
    if (response.url && !/^https:\/\/(?:download\.)?archiveofourown\.org\//.test(response.url)) {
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
    const status = facts.status;
    if (status === 429 || status === 445 || [502, 503, 504].includes(status) || (status >= 520 && status <= 526)) {
      busy = { kind: "response", ...facts, ...(as === "text" ? { text: "" } : {}) };
    }
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limit) {
      await response.body?.cancel().catch(() => undefined);
      return busy ?? { kind: "failed", code: "too_large" };
    }
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const head: number[] = [];
    const html = as === "file" && (/\.html?(?:[?#]|$)/i.test(url) || /text\/html/i.test(facts.contentType ?? ""));
    const htmlHead: Uint8Array[] = [];
    let htmlHeadLength = 0;
    let tail = new Uint8Array(0);
    const blobs: Blob[] = [];
    let batch: Uint8Array[] = [];
    let batchLength = 0;
    let length = 0;
    for (;;) {
      if (!reader) break;
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        return busy ?? { kind: "failed", code: "too_large" };
      }
      if (as === "text") {
        text += decoder.decode(value, { stream: true });
        continue;
      }
      hash(value);
      if (head.length < 8_192) head.push(...value.subarray(0, 8_192 - head.length));
      if (html) {
        if (htmlHeadLength < 262_144) {
          htmlHead.push(value.slice(0, 262_144 - htmlHeadLength));
          htmlHeadLength += Math.min(value.length, 262_144 - htmlHeadLength);
        }
        const last = value.subarray(Math.max(0, value.length - 1_024));
        const joined = new Uint8Array(tail.length + last.length);
        joined.set(tail);
        joined.set(last, tail.length);
        tail = joined.slice(Math.max(0, joined.length - 1_024));
      }
      batch.push(value);
      batchLength += value.length;
      if (batchLength >= 4 * 1_024 * 1_024) {
        blobs.push(new Blob(batch as BlobPart[]));
        batch = [];
        batchLength = 0;
      }
    }
    if (as === "text") return { kind: "response", ...facts, text: text + decoder.decode() };
    if (batch.length > 0) blobs.push(new Blob(batch as BlobPart[]));
    batch = [];
    files.set(handle, { blob: new Blob(blobs), timer: setTimeout(() => files.delete(handle), 10 * 60_000) });
    blobs.length = 0;
    let htmlWork: string | null | undefined;
    if (html && length <= 33_554_432) {
      const start = new Uint8Array(htmlHeadLength);
      let at = 0;
      for (const part of htmlHead) {
        start.set(part, at);
        at += part.length;
      }
      htmlWork = ao3HtmlDownloadOf(new TextDecoder().decode(start), new TextDecoder().decode(tail));
    } else if (html) {
      htmlWork = null;
    }
    return { kind: "response", ...facts, head, size: length, handle, sha256: digest(), ...(htmlWork === undefined ? {} : { htmlWork }) };
  } catch {
    return busy ?? { kind: "failed", code: controller.signal.aborted ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

export async function keepCopyPartInTab(handle: string, index: number, partBytes: number): Promise<string | null> {
  const scope = globalThis as unknown as { __traceKeepCopyFilesV1?: Map<string, { blob: Blob; timer: ReturnType<typeof setTimeout> }> };
  const kept = scope.__traceKeepCopyFilesV1?.get(handle);
  if (!kept || !Number.isSafeInteger(index) || index < 0 || index * partBytes >= kept.blob.size) return null;
  clearTimeout(kept.timer);
  kept.timer = setTimeout(() => scope.__traceKeepCopyFilesV1?.delete(handle), 10 * 60_000);
  const bytes = new Uint8Array(await kept.blob.slice(index * partBytes, (index + 1) * partBytes).arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 32_768) binary += String.fromCharCode(...bytes.subarray(at, at + 32_768));
  return btoa(binary);
}

export function signedInInTab(): boolean | null {
  const classes = document.body?.classList;
  return classes?.contains("logged-in") ? true : classes?.contains("logged-out") ? false : null;
}

/** AO3's header in the reader's tab, where it greets the signed-in reader by name. */
export function ao3HeaderInTab(): string | null {
  const header = document.getElementById("header");
  return header ? header.outerHTML.slice(0, 64_000) : null;
}

export function keepCopyReleaseInTab(handle: string): boolean {
  const scope = globalThis as unknown as { __traceKeepCopyFilesV1?: Map<string, { blob: Blob; timer: ReturnType<typeof setTimeout> }> };
  const kept = scope.__traceKeepCopyFilesV1?.get(handle);
  if (kept) clearTimeout(kept.timer);
  return scope.__traceKeepCopyFilesV1?.delete(handle) ?? false;
}
