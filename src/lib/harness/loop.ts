import type { ApiContent, ApiMessage, MessageResult, ToolResultBlock, ToolUse } from "../claude";
import type { ToolOutput } from "../tools";
import type { TurnState } from "../approval";
import { steerMessage, type SteerQueue } from "../steer";

const PARALLEL_TOOLS = new Set(["ask_teammate"]);

/** A tool's output as Messages API tool_result content. */
function toResultContent(out: ToolOutput): string | ToolResultBlock[] {
  if (typeof out === "string") return out;
  return [
    { type: "text", text: out.text },
    ...out.images.map((i) => ({
      type: "image" as const,
      source: { type: "base64" as const, media_type: i.mediaType, data: i.data },
    })),
  ];
}

/**
 * Every step resends the whole loop, so each screenshot would be re-billed on
 * every later step. Keep the newest few; older ones become a placeholder.
 *
 * Replacing a screenshot edits history, and a thinking block is only valid
 * while everything before it is unchanged — replaying one after an edit is a
 * 400 on newer accounts. So thinking from the first edited message onward is
 * dropped too (removing a suffix of blocks is allowed; the middle is not).
 */
export function pruneImages(messages: ApiMessage[], keep = 2): void {
  let seen = 0;
  let firstEdited = -1;
  for (let m = messages.length - 1; m >= 0; m--) {
    const content = messages[m].content;
    if (typeof content === "string") continue;
    for (const block of content) {
      if (block.type !== "tool_result" || typeof block.content === "string") continue;
      block.content = block.content.map((b) => {
        if (b.type !== "image") return b;
        seen += 1;
        if (seen <= keep) return b;
        firstEdited = m;
        return { type: "text" as const, text: "[older screenshot removed]" };
      });
    }
  }
  if (firstEdited < 0) return;
  for (let m = firstEdited; m < messages.length; m++) {
    const content = messages[m].content;
    if (messages[m].role !== "assistant" || typeof content === "string") continue;
    messages[m].content = content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking");
  }
}

/** The loop owns protocol order and budgets. Adapters own I/O, policy and storage. */
export interface LoopPorts {
  complete: (messages: ApiMessage[], container?: string) => Promise<MessageResult>;
  execute: (call: ToolUse, step: number) => Promise<ToolOutput>;
  record: (messages: ApiMessage[], offset: number) => Promise<number>;
}

export async function runLoop(
  messages: ApiMessage[],
  ports: LoopPorts,
  turn: TurnState,
  opts: { maxSteps?: number; steer?: SteerQueue; signal?: AbortSignal },
) {
  const { signal, steer, maxSteps = 20 } = opts;
  if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error("Invalid step limit.");
  let recorded = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let text = "";
  let container: string | undefined;
  let incomplete: string | undefined;
  const seen = new Set<string>();
  for (let step = 0; step < maxSteps; step++) {
    signal?.throwIfAborted();
    const correction = steerMessage(steer?.drain() ?? []);
    if (correction) messages.push({ role: "user", content: correction });
    recorded = await ports.record(messages, recorded);
    signal?.throwIfAborted();
    const reply = await ports.complete(messages, container);
    signal?.throwIfAborted();
    inputTokens += reply.inputTokens;
    outputTokens += reply.outputTokens;
    container = reply.container ?? container;
    text += reply.text;
    if (reply.content.some((b) => b.type === "web_fetch_tool_result" || b.type === "web_search_tool_result"))
      turn.untrusted = true;
    if (reply.stopReason === "max_tokens") {
      incomplete = "Stopped at the output token limit before finishing.";
      break;
    }
    if (reply.stopReason !== "tool_use" && reply.stopReason !== "pause_turn") break;
    if (step === maxSteps - 1) {
      incomplete = `Stopped after ${maxSteps} steps before finishing. Ask me to continue where I left off.`;
      break;
    }
    messages.push({ role: "assistant", content: reply.content });
    if (reply.stopReason === "pause_turn") continue;
    if (!reply.toolUses.length) throw new Error("The model requested a tool without a call.");
    for (const call of reply.toolUses) {
      if (!call.id || !call.name || seen.has(call.id)) throw new Error("Missing or repeated tool call ID.");
      seen.add(call.id);
    }
    const execute = async (call: ToolUse): Promise<ApiContent> => {
      signal?.throwIfAborted();
      const out = await ports.execute(call, step);
      signal?.throwIfAborted();
      const failed = typeof out === "string" && out.startsWith("Error");
      return {
        type: "tool_result",
        tool_use_id: call.id,
        content: toResultContent(out),
        ...(failed ? { is_error: true } : {}),
      };
    };
    const results: ApiContent[] = [];
    if (reply.toolUses.every((t) => PARALLEL_TOOLS.has(t.name)))
      results.push(...(await Promise.all(reply.toolUses.map(execute))));
    else for (const call of reply.toolUses) results.push(await execute(call));
    messages.push({ role: "user", content: results });
    pruneImages(messages);
  }
  if (incomplete) text += (text ? "\n\n" : "") + incomplete;
  return { text, inputTokens, outputTokens, incomplete, untrusted: turn.untrusted };
}
