/**
 * Machine actions approved from the phone: each prompt arrives with Approve /
 * Allow 15 min / Deny. "Allow 15 min" opens a trust window for that chat —
 * actions then run without asking but are still announced, and anything
 * proposed after the turn read outside content asks again regardless.
 */
import { nanoid } from "nanoid";
import { UNTRUSTED_WARNING, type ApprovalRequest, type ApprovalResult, type ChannelRef } from "../approval";
import { errorMessage } from "../runError";
import { chatKeyOf, quiet, rt, sendText, updateText } from "./send";

export const TRUST_MS = 15 * 60_000;
/** A phone approval waits longer than a desktop one: the owner may be busy. */
export const REMOTE_APPROVAL_TIMEOUT_MS = 10 * 60_000;
const AUTO_APPROVED_BODY_CHARS = 600;

export type Decision = "ok" | "trust" | "no" | "timeout";

interface PendingApproval {
  ref: ChannelRef;
  title: string;
  messageId: string;
  decision?: Decision;
  fresh?: boolean;
  resolve: (r: ApprovalResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingApproval>();

/** A shared Discord channel may have several paired users. Trust belongs to one. */
export const trustKey = (ref: ChannelRef) => (ref.senderId ? chatKeyOf(ref) + ":" + ref.senderId : chatKeyOf(ref));

export function revokeChannel(key: string) {
  settleWhere((ref) => ref.key === key, "no");
  for (const saved of Object.keys(rt().trustUntil)) {
    if (saved.startsWith(key + ":")) rt().setTrust(saved, null);
  }
}

export function pendingActions(ref: ChannelRef) {
  return [...pending]
    .filter(([, p]) => matchesRecipient(p.ref, ref))
    .map(([id, p]) => `${p.title} — approve ${id} or deny ${id}`);
}

const LABELS: Record<Decision, string> = {
  ok: "✅ Approved",
  trust: "⏱ Approved — actions run without asking for 15 min (/lock to end)",
  no: "✖ Denied",
  timeout: "⌛ Timed out — not done",
};

const RESULTS: Record<Decision, ApprovalResult> = { ok: "ok", trust: "ok", no: "denied", timeout: "timeout" };

export function settle(id: string, decision: Decision): boolean {
  const p = pending.get(id);
  if (!p) return false;
  if (p.fresh && decision === "trust") return false;
  p.decision = decision;
  pending.delete(id);
  clearTimeout(p.timer);
  rt().removeApproval(id);
  if (decision === "trust") rt().setTrust(trustKey(p.ref), Date.now() + TRUST_MS);
  const label = LABELS[decision];
  if (p.messageId) quiet(updateText(p.ref, p.messageId, `${label}: ${p.title}`));
  rt().log(p.ref.key, "approval", `${label}: ${p.title}`);
  p.resolve(RESULTS[decision]);
  return true;
}

/** Settle every open prompt matching `match` the same way. */
export function settleWhere(match: (ref: ChannelRef) => boolean, decision: Decision): void {
  for (const [id, p] of pending) if (match(p.ref)) settle(id, decision);
}

export function hasPendingFor(chatKey: string): boolean {
  return [...pending.values()].some((p) => chatKeyOf(p.ref) === chatKey);
}

/** Settle a button press, but only for a prompt sent to this very chat. */
export function settleFromChat(ref: ChannelRef, id: string, decision: Decision): void {
  const p = pending.get(id);
  if (p && matchesRecipient(p.ref, ref)) settle(id, decision);
}

const matchesRecipient = (expected: ChannelRef, actual: ChannelRef) =>
  chatKeyOf(expected) === chatKeyOf(actual) && (!expected.senderId || expected.senderId === actual.senderId);

/** Ask the owner's phone. Registered as the remote approver on init. */
export async function remoteApprove(req: ApprovalRequest & { channel: ChannelRef }): Promise<ApprovalResult> {
  if (req.signal?.aborted) return "denied";
  const ref = req.channel;
  const until = rt().trustUntil[trustKey(ref)] ?? 0;

  // Inside a trust window: run, but say what ran. Outside content in this
  // turn voids the window — that is exactly when an injected instruction
  // would try to ride it.
  if (until > Date.now() && !req.turn?.untrusted && !req.fresh) {
    const note = `▶ ${req.title.replace(/\?$/, "")}\n${req.body.slice(0, AUTO_APPROVED_BODY_CHARS)}`;
    try {
      await sendText(ref, note);
    } catch {
      rt().setError(ref.key, "Could not announce this action. Check the bot’s channel permissions.");
      return "denied";
    }
    if (req.signal?.aborted || (rt().trustUntil[trustKey(ref)] ?? 0) <= Date.now() || req.turn?.untrusted)
      return "denied";
    rt().log(ref.key, "approval", `Auto-approved (trust window): ${req.title}`);
    return "ok";
  }

  const id = nanoid(8);
  const warning = req.turn?.untrusted ? `\n\n${UNTRUSTED_WARNING}` : "";
  const howTo =
    ref.kind === "discord"
      ? `\n\nSend approve ${id} or deny ${id}.${req.fresh ? "" : ` For 15 minutes of approval, send trust ${id}.`}`
      : "";
  const text = `🔐 ${req.title}\n\n${req.body}${warning}${howTo}`;
  const buttons: [string, string][] = [
    ["Approve", `fa:ok:${id}`],
    ["Deny", `fa:no:${id}`],
  ];
  if (!req.fresh) buttons.splice(1, 0, ["Allow 15 min", `fa:trust:${id}`]);

  return new Promise<ApprovalResult>((resolve) => {
    const timer = setTimeout(() => settle(id, "timeout"), REMOTE_APPROVAL_TIMEOUT_MS);
    const cancel = () => settle(id, "no");
    const request: PendingApproval = {
      ref,
      title: req.title,
      messageId: "",
      resolve: (result) => {
        req.signal?.removeEventListener("abort", cancel);
        resolve(result);
      },
      timer,
      fresh: req.fresh,
    };
    req.signal?.addEventListener("abort", cancel, { once: true });
    pending.set(id, request);

    rt().addApproval({
      id,
      key: ref.key,
      chatId: ref.chatId,
      title: req.title,
      body: req.body,
      createdAt: Date.now(),
      fresh: req.fresh,
    });
    rt().log(ref.key, "approval", `Asked: ${req.title}`);
    void sendText(ref, text, buttons).then(
      (messageId) => {
        rt().setError(ref.key, "");
        request.messageId = messageId;
        if (request.decision) quiet(updateText(ref, messageId, `${LABELS[request.decision]}: ${req.title}`));
      },
      (error) => {
        if (request.decision) return;
        const problem = `Could not deliver the approval request. Check the bot’s channel permissions. ${errorMessage(error)}`;
        rt().setError(ref.key, problem);
        rt().log(ref.key, "system", problem);
        settle(id, "no");
      },
    );
  });
}

/** Answer a pending approval from the desktop (the Remote view). */
export function answerApproval(id: string, decision: "ok" | "trust" | "no"): boolean {
  return settle(id, decision);
}

const YES = /^(y|yes|ok|okay|approve|approved|go|run it)$/i;
const TRUST = /^(trust|allow|allow 15( min)?|always)$/i;
const NO = /^(n|no|deny|denied|cancel|nope)$/i;

/** A typed answer ("yes"/"trust"/"no") to this chat's newest open prompt. */
export function typedAnswer(ref: ChannelRef, text: string): boolean {
  const explicit = /^\/?(approve|deny|trust)\s+([\w-]{8})$/i.exec(text);
  if (explicit) {
    const action = explicit[1].toLowerCase();
    settleFromChat(ref, explicit[2], action === "approve" ? "ok" : action === "trust" ? "trust" : "no");
    return true;
  }
  const decision: Decision | null = YES.test(text) ? "ok" : TRUST.test(text) ? "trust" : NO.test(text) ? "no" : null;
  if (!decision) return false;
  const mine = [...pending.entries()].filter(([, p]) => matchesRecipient(p.ref, ref));
  const newest = mine[mine.length - 1];
  if (!newest) return false;
  // Explicit IDs keep unrelated Discord messages from authorizing work.
  if (ref.kind === "discord" || newest[1].fresh) return true;
  return settle(newest[0], decision);
}
