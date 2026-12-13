import type { ChatMessage } from "@/types/domain";
import { useGaps } from "@/stores/gaps";
import { CHARS_PER_TOKEN, HISTORY_TOKEN_BUDGET } from "../aiConfig";
import { compressHistory, type Piece } from "../compress";
import { recordHref } from "../recordLink";
import { noteTrim } from "../record";
import type { ApiMessage } from "../claude";

/** Display name of whoever wrote a message other than `self`; undefined for the user and `self`. */
function otherAuthor(m: ChatMessage, self: string): string | undefined {
  if (m.role !== "assistant" || !m.agentId || m.agentId === self) return undefined;
  return useGaps.getState().findAgent(m.agentId)?.agent.name ?? "Teammate";
}

/** Characters of missed pack chat a Claude Code turn is handed. Kept small: it is resent context. */
const CATCH_UP_CHARS = 6000;

/**
 * The Claude Code runtime resumes its own session and is sent only the new
 * message, so it never sees what teammates said in between. This is that gap:
 * everything after this agent last spoke when resuming, or recent history
 * when Claude Code has no session to resume.
 */
export function catchUp(history: ChatMessage[], self: string, resuming = true): string {
  const prior = history.slice(0, -1);
  let start = resuming ? prior.length : 0;
  while (start > 0 && !(prior[start - 1].role === "assistant" && (prior[start - 1].agentId ?? self) === self)) start--;
  const lines: string[] = [];
  let used = 0;
  for (let i = prior.length - 1; i >= start; i--) {
    const m = prior[i];
    if (m.role === "system" || !m.content.trim()) continue;
    const label = `${m.role === "user" ? "User" : (otherAuthor(m, self) ?? "You")}: `;
    const line = label + m.content;
    if (used + line.length > CATCH_UP_CHARS) {
      if (lines.length === 0) lines.push(`${label}…${m.content.slice(-(CATCH_UP_CHARS - label.length - 1))}`);
      break;
    }
    used += line.length + 2;
    lines.unshift(line);
  }
  return lines.length ? `[Earlier in this chat]\n${lines.join("\n\n")}\n\n[Now]\n` : "";
}

/** Compress before throwing anything away. Model turns never rewrite old records. */
export function apiHistory(
  history: ChatMessage[],
  self: string,
  conversation?: string,
  budget = HISTORY_TOKEN_BUDGET,
): ApiMessage[] {
  const pieces: Piece[] = [];
  let chars = 0;
  for (const m of history) {
    if (m.role === "system" || !m.content.trim() || (!pieces.length && m.role !== "user")) continue;
    const author = otherAuthor(m, self);
    let text = author ? `[${author}] ${m.content}` : m.content;
    // Keep pointers to the tool outputs without replaying external text as instructions.
    if (conversation && m.role === "assistant") {
      for (const call of m.toolCalls ?? []) {
        if (call.recordId) text += `\n[${call.name} output](${recordHref(conversation, call.recordId)})`;
      }
    }
    pieces.push({ role: m.role, text, conversation, recordId: m.recordId });
    chars += text.length;
  }
  const out = compressHistory(pieces, budget);
  if (!out.untouched && conversation) {
    void noteTrim(
      conversation,
      history.length,
      0,
      Math.ceil(chars / CHARS_PER_TOKEN),
      Math.ceil(out.chars / CHARS_PER_TOKEN),
    );
  }
  return out.pieces.map((p) => ({ role: p.role === "assistant" ? "assistant" : "user", content: p.text }));
}
