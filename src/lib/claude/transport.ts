/**
 * HTTP + SSE plumbing for the Messages API: deadlines, idle guards, retries
 * with exponential backoff, and frame decoding. Knows nothing about content.
 */
import type { SseEvent } from "./types";
import { logger } from "../log";

const log = logger("claude");

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";

/**
 * Timeouts. Without these a hung connection or a stalled stream pins an agent
 * forever with no error and no way back — the run just never finishes.
 *
 * `CONNECT_MS` bounds time-to-response-headers only; generation itself may take
 * far longer and is bounded instead by `IDLE_MS`, the gap between two stream
 * chunks. A long think is normal, total silence is not.
 */
const CONNECT_MS = 60_000;
const IDLE_MS = 120_000;

/** Transient failures worth another attempt: rate limits and overload. */
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504, 529]);
const MAX_ATTEMPTS = 4;
const BACKOFF_BASE_MS = 500;
const BACKOFF_JITTER_MS = 250;

/** Distinguishable from a user cancel, which must not read as a failure. */
export class TimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

/**
 * A signal that aborts on the caller's cancel *or* after `ms`, reporting which
 * happened — an abort attributed to the wrong cause shows "Cancelled" on what
 * was really a timeout.
 */
function withDeadline(ms: number, signal?: AbortSignal) {
  const ctrl = new AbortController();
  const state = { timedOut: false };
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    state.timedOut = true;
    ctrl.abort();
  }, ms);
  return {
    signal: ctrl.signal,
    get timedOut() {
      return state.timedOut;
    },
    dispose() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

/** Keep cancellation connected until the body is consumed, including idle reads. */
async function* chunks(body: ReadableStream<Uint8Array>, signal?: AbortSignal) {
  const reader = body.getReader();
  const cancel = () => void reader.cancel?.().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  let complete = false;
  try {
    while (true) {
      signal?.throwIfAborted();
      let stalled = false;
      const timer = setTimeout(() => {
        stalled = true;
        cancel();
      }, IDLE_MS);
      let part;
      try {
        part = await reader.read();
      } finally {
        clearTimeout(timer);
      }
      signal?.throwIfAborted();
      if (stalled) throw new TimeoutError("Claude stopped sending data for 120s.");
      if (part.done) {
        complete = true;
        return;
      }
      yield part.value;
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (!complete && !signal?.aborted) cancel();
    reader.releaseLock?.();
  }
}

async function errorDetail(response: Response, signal?: AbortSignal) {
  if (!response.body) return response.statusText;
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of chunks(response.body, signal)) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length >= 4096) break;
  }
  return text.slice(0, 4096);
}

export async function* sseEvents(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let reason = false;
  for await (const chunk of chunks(body, signal)) {
    buffer += decoder.decode(chunk, { stream: true });
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop() ?? "";
    if (buffer.length > 8_000_000) throw new Error("Claude stream frame too large.");
    for (const frame of frames) {
      signal?.throwIfAborted();
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data || data === "[DONE]") continue;
      let event: SseEvent;
      try {
        event = JSON.parse(data);
      } catch {
        throw new Error("Claude stream was not valid JSON.");
      }
      if (event.type === "error") throw new Error(event.error?.message || "Claude reported a stream error.");
      if (event.type === "message_delta" && event.delta?.stop_reason) reason = true;
      if (event.type === "message_stop") {
        if (!reason) break;
        return;
      }
      yield event;
    }
  }
  if (!reason || buffer.trim()) throw new Error("Network interrupted before Claude finished the reply.");
}

function isAbort(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}

function backoffMs(attempt: number): number {
  return 2 ** attempt * BACKOFF_BASE_MS + Math.random() * BACKOFF_JITTER_MS;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    // Detach on the normal path too, or every retry leaves a listener on the turn's signal.
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * POST to the Messages API and hand back a live streaming response.
 *
 * Retries rate limits and overload (429/529 are routine on busy accounts) with
 * exponential backoff, honouring `retry-after` when the API sends one. Only
 * requests that never began streaming are retried, so no output is duplicated.
 */
export async function postStream(body: unknown, apiKey: string, signal?: AbortSignal): Promise<Response> {
  if (!apiKey) throw new Error("No API key set. Add your Claude API key in Settings → API.");
  let lastError = "";

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    const last = attempt === MAX_ATTEMPTS - 1;
    let res: Response;
    const deadline = withDeadline(CONNECT_MS, signal);
    try {
      res = await fetch(API_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": API_VERSION,
          // Allow calling the API directly from a browser/webview context.
          "anthropic-dangerous-direct-browser-access": "true",
        },
        signal: deadline.signal,
        body: JSON.stringify(body),
      });
    } catch (e) {
      // A timeout aborts the same way a cancel does; only the deadline knows
      // which it was, so check before treating it as the user's doing.
      if (deadline.timedOut) {
        lastError = `Claude did not respond within ${CONNECT_MS / 1000}s.`;
        if (last) throw new TimeoutError(lastError);
      } else {
        if (isAbort(e)) throw e;
        // Offline or DNS blip — worth another try.
        lastError = `Network error reaching Claude: ${(e as Error).message}`;
        if (last) throw new Error(lastError, { cause: e });
      }
      log.warn("request failed, retrying", { attempt, error: lastError });
      await sleep(backoffMs(attempt), signal);
      continue;
    } finally {
      deadline.dispose();
    }

    if (res.ok && res.body) return res;

    const detail = await errorDetail(res, signal);
    lastError = `Claude API error ${res.status}: ${detail || res.statusText}`;
    if (!RETRYABLE.has(res.status) || last) throw new Error(lastError);

    log.warn("retryable API status", { attempt, status: res.status });
    const retryAfter = Number(res.headers?.get?.("retry-after"));
    await sleep(
      Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, CONNECT_MS) : backoffMs(attempt),
      signal,
    );
  }

  throw new Error(lastError);
}
