/**
 * One conversation turn, end to end: append the user message and a pending
 * assistant message, run the agent (streaming text and tool activity into the
 * store), record the run, and settle the assistant message.
 *
 * The in-app chat and remote channels both go through here, so a conversation
 * held from a phone is the same kind of thing as one held at the desk — it
 * shows up in the agent's chat list, live, and can be continued from either.
 */

import { nanoid } from "nanoid";
import type { Agent, ChatMessage, Run } from "@/types/domain";
import { useConversations } from "@/stores/conversations";
import { runAgentTurn, type AgentTurnResult, type ToolEvent } from "./agentRun";
import { errorMessage, isAbortError } from "./runError";
import { recordPiece } from "./record";
import { recordRun } from "./runner";
import type { ChannelRef } from "./approval";
import type { ClientTool } from "./tools";
import type { SteerQueue } from "./steer";

export interface ConversationTurnOpts {
  trigger: Run["trigger"];
  signal?: AbortSignal;
  channel?: ChannelRef;
  headless?: boolean;
  onTool?: (event: ToolEvent) => void;
  /** Log line for the run. Defaults to the head of the reply. */
  summary?: (result: AgentTurnResult) => string;
  /** Pack chats: the team tool and roster for this turn. */
  extraTools?: ClientTool[];
  extraSystem?: string;
  /** Pack chats: the message's run group (see Run.group); also routes saved memories to the pack. */
  group?: string;
  retryMessageId?: string;
  /** Live steering: lines typed while the turn runs, delivered at its next model call. */
  steer?: SteerQueue;
}

export function failedTurn(messages: ChatMessage[]) {
  const reply = messages[messages.length - 1];
  const request = messages[messages.length - 2];
  if (reply?.role !== "assistant" || !reply.error || reply.pending || request?.role !== "user") return undefined;
  return { reply, request, retryable: !reply.content && !reply.toolCalls?.length };
}

export async function runConversationTurn(
  agent: Agent,
  conversationId: string,
  text: string,
  opts: ConversationTurnOpts,
): Promise<AgentTurnResult> {
  const convs = useConversations.getState();

  const existing = convs.get(conversationId);
  if (!existing) throw new Error("This chat no longer exists.");
  if (existing.messages.some((m) => m.pending)) throw new Error("A reply is already running in this chat.");
  const assistantId = opts.retryMessageId ?? nanoid(8);
  const assistant: ChatMessage = {
    id: assistantId,
    role: "assistant",
    content: "",
    createdAt: Date.now(),
    pending: true,
    agentId: agent.id,
  };
  if (opts.retryMessageId) {
    const failure = failedTurn(convs.get(conversationId)?.messages ?? []);
    if (!failure?.retryable || failure.reply.id !== opts.retryMessageId || failure.request.content.trim() !== text) {
      throw new Error("Only the last unanswered message can be retried.");
    }
    convs.updateMessage(conversationId, assistantId, { ...assistant, error: undefined });
  } else {
    convs.appendMessage(conversationId, { id: nanoid(8), role: "user", content: text, createdAt: Date.now() });
    convs.appendMessage(conversationId, assistant);
  }

  const conv = convs.get(conversationId);
  // A pack chat holds one Claude Code session per agent; a session is one agent's.
  const resumeSessionId = conv?.gapId ? conv.ccSessions?.[agent.id] : conv?.ccSessionId;
  const history = conv?.messages.filter((m) => m.id !== assistantId) ?? [];
  const current = () =>
    useConversations
      .getState()
      .get(conversationId)
      ?.messages.find((m) => m.id === assistantId);
  const patch = (p: Partial<ChatMessage>) => useConversations.getState().updateMessage(conversationId, assistantId, p);

  const onText = (delta: string) => patch({ content: (current()?.content ?? "") + delta });
  const onTool = (ev: ToolEvent) => {
    const calls = [...(current()?.toolCalls ?? [])];
    const idx = calls.findIndex((c) => c.id === ev.id);
    // A result event carries no input; don't let its undefined fields wipe
    // what the start event recorded (the command shown in the chat).
    const defined = Object.fromEntries(Object.entries(ev).filter(([, v]) => v !== undefined && v !== ""));
    if (idx >= 0) calls[idx] = { ...calls[idx], ...defined };
    else calls.push(ev);
    patch({ toolCalls: calls });
    opts.onTool?.(ev);
  };

  try {
    const request = history[history.length - 1];
    if (request && !request.recordId) {
      const recordId = await recordPiece(
        conversationId,
        `${conversationId}/message/${request.id}`,
        "user",
        request.content,
      );
      if (recordId) convs.updateMessage(conversationId, request.id, { recordId });
    }
    const result = await recordRun(
      agent,
      opts.trigger,
      () =>
        runAgentTurn(agent, history, {
          onText,
          onTool,
          signal: opts.signal,
          resumeSessionId,
          conversationId,
          steer: opts.steer,
          channel: opts.channel,
          headless: opts.headless,
          pairedRequest: opts.trigger === "channel",
          extraTools: opts.extraTools,
          extraSystem: opts.extraSystem,
          packChat: !!opts.group,
        }),
      { summary: opts.summary, group: opts.group },
    );

    if (result.sessionId) {
      if (conv?.gapId) useConversations.getState().setAgentSession(conversationId, agent.id, result.sessionId);
      else useConversations.getState().setSessionId(conversationId, result.sessionId);
    }
    const content = result.incomplete ? result.text : current()?.content || result.text;
    const recordId = await recordPiece(
      conversationId,
      `${conversationId}/message/${assistantId}`,
      "assistant",
      content,
    );
    patch({
      content,
      recordId,
      pending: false,
      usage: { inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: result.costUsd },
    });
    return result;
  } catch (err) {
    patch({ pending: false, error: isAbortError(err) ? "Stopped." : errorMessage(err) });
    throw err;
  }
}
