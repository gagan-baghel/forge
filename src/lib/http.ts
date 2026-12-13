/**
 * HTTP helper for tools and connectors. On desktop it routes through the Rust
 * `http_fetch` command (no browser CORS wall); on web it falls back to `fetch`
 * (subject to CORS — fine for permissive APIs like GitHub).
 */
import { approve, nativeApproval, type ApprovalRequest } from "./approval";
import { invoke, isDesktop } from "./platform";

export class HttpApprovalError extends Error {}

export interface HttpPrompt extends ApprovalRequest {
  /** For writes whose target can change while a decision is pending. */
  revalidate?: () => Promise<boolean>;
}

export interface HttpResult {
  status: number;
  ok: boolean;
  body: string;
}

export async function httpFetch(opts: {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
  followRedirects?: boolean;
  prompt?: HttpPrompt;
  signal?: AbortSignal;
}): Promise<HttpResult> {
  const method = (opts.method ?? "GET").toUpperCase();
  const signal = opts.signal ?? opts.prompt?.signal;
  signal?.throwIfAborted();
  let approval: string | undefined;
  if (method !== "GET" && method !== "HEAD") {
    if (!opts.prompt || (await approve(opts.prompt)) !== "ok")
      throw new HttpApprovalError("Request was not approved. Nothing was sent.");
    if (opts.prompt.revalidate && !(await opts.prompt.revalidate()))
      throw new HttpApprovalError("The target or permission changed after approval. Nothing was sent.");
    if (isDesktop()) approval = await nativeApproval({ kind: "http", method, url: opts.url, body: opts.body }, signal);
    signal?.throwIfAborted();
  }
  if (isDesktop()) {
    return invoke<HttpResult>("http_fetch", {
      method,
      url: opts.url,
      headers: opts.headers ?? {},
      body: opts.body ?? null,
      ...(approval ? { approval } : {}),
      ...(opts.followRedirects === false ? { followRedirects: false } : {}),
    });
  }
  const res = await fetch(opts.url, {
    method,
    signal,
    headers: opts.headers,
    body: opts.body,
    ...(opts.followRedirects === false ? { redirect: "error" } : {}),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, body: text };
}
