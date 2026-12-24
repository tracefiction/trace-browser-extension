import type { KeptMoment } from "../extension-core/index.mjs";

export interface ReadingActivityContext {
  operationId: string;
  occurredAt: string;
  calendarDate: string;
  timeZone: { kind: "OFFSET"; value: string };
}

export const READING_ACTIVITY_CLOCK_AHEAD = "READING_ACTIVITY_CLOCK_AHEAD";
const MAX_CLOCK_LEAD_MS = 300_000;

type ReadingCommand = { readonly kind?: string; readonly kept?: KeptMoment };

export function utcOffsetAt(at: Date): number {
  // Never -0.
  return 0 - at.getTimezoneOffset();
}

export function validUtcOffset(value: unknown): value is number {
  return Number.isInteger(value) && Math.abs(value as number) <= 14 * 60;
}

export function keptMoment(entry: { readonly queuedAt: number; readonly utcOffset?: number }): KeptMoment {
  return Object.freeze({
    at: entry.queuedAt,
    utcOffset: entry.utcOffset ?? utcOffsetAt(new Date(entry.queuedAt)),
  });
}

export function readingActivityContext(
  now: Date,
  operationId: string,
  offset: number = utcOffsetAt(now),
): ReadingActivityContext {
  const absolute = Math.abs(offset);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return {
    operationId,
    occurredAt: now.toISOString(),
    calendarDate: new Date(now.getTime() + offset * 60_000).toISOString().slice(0, 10),
    timeZone: { kind: "OFFSET", value: `${offset < 0 ? "-" : "+"}${hours}:${minutes}` },
  };
}

export function readingActivityClockAheadServerTime(body: unknown): Date | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const { code, server_time: serverTime } = body as Record<string, unknown>;
  if (code !== READING_ACTIVITY_CLOCK_AHEAD || typeof serverTime !== "string") return null;
  const parsed = new Date(serverTime);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export class ReadingActivityCommands {
  readonly #contexts = new WeakMap<object, ReadingActivityContext>();
  readonly #reanchored = new WeakSet<object>();
  readonly #now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.#now = now;
  }

  context(command: ReadingCommand, operationId?: string): ReadingActivityContext {
    const previous = this.#contexts.get(command);
    if (previous) return previous;
    const context = readingActivityContext(
      command.kept ? new Date(command.kept.at) : this.#now(),
      operationId ?? crypto.randomUUID(),
      command.kept?.utcOffset,
    );
    this.#contexts.set(command, context);
    return context;
  }

  /** `?kept_for=<seconds>` for a kept save. An age, not a time, so a wrong clock doesn't matter. */
  keptFor(command: ReadingCommand): string {
    const seconds = Math.round(this.#keptMs(command) / 1_000);
    return seconds > 0 ? `?kept_for=${seconds}` : "";
  }

  #keptMs(command: ReadingCommand): number {
    return command.kept ? Math.max(0, this.#now().getTime() - command.kept.at) : 0;
  }

  reanchor(command: ReadingCommand, serverTime: Date): boolean {
    const context = this.#contexts.get(command);
    if (
      !context ||
      this.#reanchored.has(command) ||
      !(Date.parse(context.occurredAt) > serverTime.getTime() + MAX_CLOCK_LEAD_MS)
    ) {
      return false;
    }
    this.#reanchored.add(command);
    this.#contexts.set(
      command,
      readingActivityContext(
        new Date(serverTime.getTime() - this.#keptMs(command)),
        context.operationId,
        command.kept?.utcOffset,
      ),
    );
    return true;
  }

  async send(
    command: ReadingCommand,
    send: () => Promise<Response | null>,
  ): Promise<Response | null> {
    const response = await send();
    if (response?.status !== 400) return response;
    let body: unknown = null;
    try {
      body = await response.clone().json();
    } catch {
      return response;
    }
    const serverTime = readingActivityClockAheadServerTime(body);
    if (serverTime === null || !this.reanchor(command, serverTime)) return response;
    return send();
  }
}
