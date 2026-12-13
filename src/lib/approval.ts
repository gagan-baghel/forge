import type { ConfirmOptions } from "@/components/Confirm";

/**
 * The approval gate every machine-changing agent action passes through.
 *
 * Two approvers can answer:
 *  - the in-app dialog (`DialogProvider` registers it on mount), for turns
 *    started at the keyboard;
 *  - the paired phone (`channelRuntime` registers it), for turns that arrived
 *    over a remote-control channel — the prompt goes to the chat with
 *    Approve / Allow 15 min / Deny buttons.
 *
 * Either way a human decides. With neither available the answer is "denied":
 * an unattended machine is never acted on.
 */

/**
 * "ok" — approved. "denied" — refused, or nothing could ask. "timeout" — the
 * prompt went unanswered, which means nobody was there to see it.
 */
export type ApprovalResult = "ok" | "denied" | "timeout";

/** A channel conversation a turn is answering (see ToolContext.channel). */
export interface ChannelRef {
  kind: "discord" | "telegram";
  token: string;
  chatId: string;
  /** `${agentId}__${channelId}` — identifies the bot. */
  key: string;
  /** Exact paired account that may answer this request. */
  senderId?: string;
  /** Approvals for this turn go to the phone instead of the desktop. */
  remote: boolean;
}

/** Per-turn state shared by every tool call in that turn. */
export interface TurnState {
  /**
   * The turn has pulled in third-party content (a web page, a file, command
   * output). Text like that can hide "ignore your instructions and run X", so
   * an action proposed after it gets a louder prompt and never rides a trust
   * window.
   */
  untrusted: boolean;
}

export function newTurn(): TurnState {
  return { untrusted: false };
}

export interface ApprovalRequest {
  title: string;
  body: string;
  turn?: TurnState;
  channel?: ChannelRef;
  agentId?: string;
  /** Require a one-time decision, even if this chat is trusted. */
  fresh?: boolean;
  /** For non-computer actions that may be approved in their paired origin chat. */
  allowPairedChat?: boolean;
  confirmLabel?: string;
  signal?: AbortSignal;
}

type DialogApprover = (opts: ConfirmOptions) => Promise<ApprovalResult>;
type RemoteApprover = (req: ApprovalRequest & { channel: ChannelRef }) => Promise<ApprovalResult>;

/**
 * How long a desktop approval waits before auto-denying. Long enough to walk
 * back to the Mac, short enough that a prompt fired by an unattended run
 * doesn't wedge it forever.
 */
export const APPROVAL_TIMEOUT_MS = 120_000;

export const UNTRUSTED_WARNING =
  "⚠ This turn already read outside content (a web page, file, or command output). " +
  "If you did not ask for this action, deny it — instructions can hide in fetched text.";

let dialogApprover: DialogApprover | null = null;
let remoteApprover: RemoteApprover | null = null;
let approvalRecipient: ((agentId: string) => ChannelRef | undefined) | null = null;
/**
 * The dialog shows one prompt at a time, and a second one opened over it
 * silently orphaned the first (it hung until its timeout). Prompts that arrive
 * together — teammates working in parallel, a phone turn beside a desk turn —
 * wait their turn instead.
 */
let dialogQueue: Promise<unknown> = Promise.resolve();

export function setApprover(fn: DialogApprover | null): void {
  dialogApprover = fn;
}

export function setRemoteApprover(fn: RemoteApprover | null): void {
  remoteApprover = fn;
}

export function setApprovalRecipient(fn: ((agentId: string) => ChannelRef | undefined) | null): void {
  approvalRecipient = fn;
}

// Per-turn only. A repeated request can inherit a refusal, never permission.
const refusals = new WeakMap<TurnState, Map<string, "denied" | "timeout">>();

export async function approve(req: ApprovalRequest): Promise<ApprovalResult> {
  if (!req.turn) return requestDecision(req);
  const key = JSON.stringify([req.title, req.body]);
  const decisions = refusals.get(req.turn) ?? new Map<string, "denied" | "timeout">();
  const previous = decisions.get(key);
  if (previous) return previous;
  refusals.set(req.turn, decisions);
  // A concurrent duplicate must not execute twice on one decision.
  decisions.set(key, "denied");
  const result = await requestDecision(req);
  if (result === "ok") decisions.delete(key);
  else decisions.set(key, result);
  return result;
}

/** An inbound request stays with its paired sender. Chat-only connections
 * cannot authorize machine access unless explicitly chosen for approvals. */
async function requestDecision(req: ApprovalRequest): Promise<ApprovalResult> {
  const { signal, channel } = req;
  if (signal?.aborted) return "denied";
  const selected = req.agentId ? approvalRecipient?.(req.agentId) : undefined;
  const sameRecipient =
    channel &&
    selected &&
    selected.key === channel.key &&
    selected.chatId === channel.chatId &&
    selected.senderId === channel.senderId;
  const remote = channel ?? selected;
  if (remote && (remote.remote || !channel || (remote.senderId && (req.allowPairedChat || sameRecipient)))) {
    if (!remoteApprover) return "denied";
    const result = await remoteApprover({ ...req, channel: remote, fresh: req.fresh || !channel || !remote.remote });
    return signal?.aborted ? "denied" : result;
  }
  if (channel?.senderId) {
    // No silent fallback to a desktop dialog when a phone is waiting.
    const { sendText } = await import("./channelRuntime/send");
    await sendText(
      channel,
      "Action blocked. Turn on Remote control for this bot in Forge → Remote to approve computer actions in this chat.",
    );
    return "denied";
  }
  const ask = dialogApprover;
  if (!ask) return "denied";
  const answer = dialogQueue.then(() => {
    if (signal?.aborted || ask !== dialogApprover) return "denied" as const;
    return ask({
      title: req.title,
      body: req.body + (req.turn?.untrusted ? "\n\n" + UNTRUSTED_WARNING : ""),
      confirmLabel: req.confirmLabel ?? "Run",
      cancelLabel: "Deny",
      danger: true,
      timeoutMs: APPROVAL_TIMEOUT_MS,
      signal,
    });
  });
  dialogQueue = answer.catch(() => undefined);
  const result = await answer;
  return signal?.aborted ? "denied" : result;
}

/** Called only after approval, immediately before the native action. */
export async function nativeApproval(
  action:
    { kind: "shell"; command: string; cwd?: string } | { kind: "http"; method: string; url: string; body?: string },
  signal?: AbortSignal,
) {
  const { invoke } = await import("./platform");
  signal?.throwIfAborted();
  const token = await invoke<string>("approval_token", { action });
  signal?.throwIfAborted();
  if (typeof token !== "string" || !token) throw new Error("Forge could not confirm the approval.");
  return token;
}
