/**
 * Deterministic context compression.
 *
 * History is resent in full on every turn, so a long chat bills quadratically.
 * `windowHistory` (agentRun.ts) drops the oldest turns outright; that is honest
 * but lossy — once dropped, the model can never learn what happened. This module
 * keeps the *shape* of the dropped prefix instead:
 *
 *   1. Under budget: pass through untouched (no rewriting, keeps the prompt cache).
 *   2. Over budget: cut to HALF the budget, so the next few turns do not re-trim
 *      and invalidate the cache every single turn.
 *   3. Newest 3 turns are always kept whole.
 *   4. Long tool results are replaced by a stub naming what it was and the record
 *      id to fetch it back with.
 *   5. Older turns collapse into a work log: the user's words, the model's last
 *      words, and one line per tool call.
 *   6. If logs alone overflow, the oldest are elided with a count.
 *
 * Standing instructions (system messages) are never touched. No model is called.
 */
import { recordHref } from "./recordLink";

export const CHARS_PER_TOKEN = 4;

/** Below this a request fits comfortably; above it we compress. */
export const DEFAULT_BUDGET_TOKENS = 40_000;
/** Newest turns that are never summarised away. */
export const KEEP_RECENT = 3;
/** A tool result longer than this is replaced by a stub once it is out of the recent window. */
export const TOOL_STUB_CHARS = 400;
/** Per-message cap inside a work log line. */
const LOG_LINE_CHARS = 160;

export interface Piece {
  role: "user" | "assistant" | "system" | "tool";
  text: string;
  /** Stable id in the conversation record; lets the model fetch the full text back. */
  recordId?: string;
  /** Conversation the record id belongs to, for `record://` links. */
  conversation?: string;
  /** Tool name, for `role: "tool"`. */
  tool?: string;
}

export interface CompressResult {
  pieces: Piece[];
  /** True when the input came back unchanged. */
  untouched: boolean;
  /** Pieces that were shortened to a stub, with the record ids to fetch them from. */
  stubs: { recordId: string; conversation?: string; tool?: string; bytes: number }[];
  /** Work-log lines elided because even they overflowed. */
  elided: number;
  /** Characters of the output. */
  chars: number;
}

const size = (p: Piece): number => p.text.length;

function total(pieces: Piece[]): number {
  let n = 0;
  for (const p of pieces) n += size(p);
  return n;
}

/** First and last non-empty line, each capped, joined with an ellipsis. */
function condense(text: string, cap = LOG_LINE_CHARS): string {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";
  const first = lines[0];
  const last = lines[lines.length - 1];
  const joined = first === last ? first : `${first} … ${last}`;
  // Slice by code point, not UTF-16 unit: cutting an emoji in half leaves a
  // lone surrogate, which serializes as a replacement char.
  if (joined.length <= cap) return joined;
  return `${Array.from(joined)
    .slice(0, cap - 1)
    .join("")}…`;
}

/** A tool result shortened to name, size and a clickable record link. */
function stub(p: Piece): Piece {
  const what = p.tool ? `Tool result (${p.tool})` : "Tool result";
  // A markdown link, so the person can open the full text in one click.
  const where = p.recordId ? ` [open the full output](${recordHref(p.conversation ?? "", p.recordId)})` : "";
  return {
    ...p,
    text: `[${what}: ${p.text.length} chars, shortened.${where}]`,
  };
}

/** One line of the work log for a dropped turn. */
function logLine(p: Piece): string {
  if (p.role === "system") return "";
  if (p.role === "tool") {
    const detail = condense(p.text);
    const link = p.recordId ? ` [open](${recordHref(p.conversation ?? "", p.recordId)})` : "";
    const sizeNote = p.text.length > LOG_LINE_CHARS ? ` [${p.text.length} chars]` : "";
    return `- ran ${p.tool ?? "tool"}: ${detail}${sizeNote}${link}`;
  }
  const who = p.role === "user" ? "User" : "You";
  return `${who}: ${condense(p.text)}`;
}

/**
 * Compress a history to roughly `budgetTokens`, deterministically.
 *
 * Pure: same input always gives the same output, and every record id in a stub
 * is one the caller supplied. Never returns fewer than the newest turn.
 */
export function compressHistory(history: Piece[], budgetTokens = DEFAULT_BUDGET_TOKENS): CompressResult {
  const budget = Math.max(budgetTokens, 1) * CHARS_PER_TOKEN;
  const stubs: CompressResult["stubs"] = [];
  let elided = 0;

  if (history.length === 0) {
    return { pieces: [], untouched: true, stubs, elided, chars: 0 };
  }

  // System messages are standing instructions: always kept, never counted
  // against the window, never rewritten.
  const system = history.filter((p) => p.role === "system");
  const body = history.filter((p) => p.role !== "system");
  const systemChars = total(system);

  if (total(body) + systemChars <= budget) {
    return { pieces: history.slice(), untouched: true, stubs, elided, chars: total(history) };
  }

  // Cut well below the budget so the next turns do not re-trim (and miss the
  // prompt cache) on every single request.
  const target = Math.floor(budget / 2) - systemChars;
  const fixed = system.slice();

  // Step 1: keep the newest turns whole. `recent[i]` always corresponds to
  // `body[start + i]`; index arithmetic, never object identity, because stubs
  // replace objects.
  const start = Math.max(0, body.length - KEEP_RECENT);
  const recent = body.slice(start);
  let recentChars = total(recent);

  // If the recent tail alone blows the target, shorten its tool results first,
  // then drop from the oldest end of it. The newest piece always survives.
  if (recentChars > target) {
    for (let i = 0; i < recent.length; i++) {
      const p = recent[i];
      if (p.role === "tool" && p.text.length > TOOL_STUB_CHARS) {
        const s = stub(p);
        recentChars -= size(p) - size(s);
        recent[i] = s;
        stubs.push({ recordId: p.recordId ?? "", conversation: p.conversation, tool: p.tool, bytes: p.text.length });
      }
    }
  }
  // Trim from the oldest end of the recent tail. The newest piece is never
  // dropped: the current question is the one thing the model cannot infer.
  let firstKept = 0;
  while (recentChars > target && recent.length - firstKept > 1) {
    recentChars -= size(recent[firstKept]);
    firstKept++;
  }

  // Step 2: turn everything older into work-log lines. The boundary is where
  // the kept window starts, so nothing is both logged and kept, and a stubbed
  // recent piece is never re-logged from its original (unstubbed) text.
  // Pierces still present in `recent` but dropped below are logged after, so a
  // result that lost its place in the window still has a link.
  const older = body.slice(0, start + firstKept);
  const logs: Piece[] = [];
  const logInto = (p: Piece) => {
    if (p.role === "tool" && p.text.length > TOOL_STUB_CHARS && p.recordId) {
      stubs.push({ recordId: p.recordId, conversation: p.conversation, tool: p.tool, bytes: p.text.length });
    }
    const line = logLine(p);
    if (!line) return;
    logs.push({ role: "user", text: line, recordId: p.recordId });
  };
  for (const p of older) logInto(p);

  // Step 3: if the log itself overflows, drop its oldest lines and say how many.
  let logChars = total(logs);
  const roomForLog = Math.max(0, target - recentChars);
  // Ids of elided entries survive as a manifest: the line goes, the handle stays
  // so the model can still fetch the full text back with the record tool.
  const elidedIds: string[] = [];
  while (logs.length > 1 && logChars > roomForLog) {
    logChars -= size(logs[0]);
    const gone = logs.shift();
    if (gone?.recordId) elidedIds.push(gone.recordId);
    elided++;
  }

  const pieces: Piece[] = [...fixed];
  if (logs.length > 0) {
    const header =
      elided > 0
        ? `[Earlier in this conversation: ${elided} earlier entries elided; here is the work log]`
        : "[Earlier in this conversation, condensed: work log]";
    // Every stubbed result gets a handle, elided or not: a result the window
    // could not hold is exactly the one a person may need to open.
    const conv =
      stubs.find((s) => s.conversation)?.conversation ?? history.find((p) => p.conversation)?.conversation ?? "";
    // A conversation key can hold spaces or slashes; recordHref percent-encodes
    // it so the link is one Markdown token and parses back exactly.
    const handles = [
      ...new Set([
        ...elidedIds.map((id) => recordHref(conv, id)),
        ...stubs.filter((s) => s.recordId).map((s) => recordHref(s.conversation ?? conv, s.recordId)),
      ]),
    ];
    const manifest =
      handles.length > 0
        ? `\n[Recorded outputs still available: ${handles.slice(0, 20).join(", ")}${handles.length > 20 ? `, +${handles.length - 20} more` : ""}]`
        : "";
    pieces.push({
      role: "user",
      text: `${header}\n${logs.map((l) => l.text).join("\n")}${manifest}`,
    });
  }
  // The API rejects a window that does not open on a user turn, and a
  // tool_result with no tool_use before it is a 400. Stubs are user-role text,
  // so they lead the window rather than being discarded with a bare tool result.
  const kept = recent.slice(firstKept);
  const trimmedRecent: Piece[] = [];
  let sawUser = false;
  for (const p of kept) {
    if (!sawUser && (p.role === "assistant" || p.role === "tool")) {
      // It cannot open the window, but its content still exists: keep a link.
      logInto(p);
      continue;
    }
    sawUser = true;
    trimmedRecent.push(p);
  }
  pieces.push(...trimmedRecent);

  return { pieces, untouched: false, stubs, elided, chars: total(pieces) };
}
