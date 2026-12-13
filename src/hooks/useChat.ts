import { useCallback, useRef, useState } from "react";
import type { Agent, Gap } from "@/types/domain";
import { runConversationTurn } from "@/lib/conversationTurn";
import { runPackTurn } from "@/lib/pack";
import { MAX_STEER_CHARS, createSteerQueue, type SteerQueue } from "@/lib/steer";

/** Who the chat is with: one agent, or a whole pack. */
export type ChatTarget = { agent: Agent; gap?: undefined } | { gap: Gap; agent?: undefined };

/**
 * A message typed while a turn runs. `/btw` asks without touching the running
 * turn at all; anything else steers it at its next model call.
 */
export function classifyMidRun(text: string): { steer: string | null; note: string | null } {
  const trimmed = text.trim();
  if (!trimmed) return { steer: null, note: null };
  const btw = /^\/btw\b/i.test(trimmed);
  if (btw) {
    const body = trimmed.replace(/^\/btw\b/i, "").trim();
    return { steer: null, note: body || null };
  }
  return { steer: trimmed, note: null };
}

/**
 * Drives the in-app chat for one conversation: the React state (streaming,
 * stop) around the shared turn engine in `lib/conversationTurn.ts`.
 */
export function useChat(target: ChatTarget, conversationId: string) {
  const [active, setActive] = useState<string>();
  const abortRef = useRef<AbortController | null>(null);
  const steerRef = useRef<SteerQueue | null>(null);
  const { agent, gap } = target;

  const send = useCallback(
    /** `into` overrides the conversation: the chat creates its first one on the first send. */
    async (text: string, into = conversationId, collaborate = false, retryMessageId?: string) => {
      const trimmed = text.trim();
      if (!trimmed || abortRef.current) return;

      setActive(into);
      const controller = new AbortController();
      abortRef.current = controller;
      const steer = createSteerQueue();
      steerRef.current = steer;
      const opts = { trigger: "chat" as const, signal: controller.signal, retryMessageId, steer };
      try {
        let next = trimmed;
        while (next && !controller.signal.aborted) {
          if (gap) await runPackTurn(gap, into, next, { ...opts, collaborate });
          else await runConversationTurn(agent, into, next, opts);
          // Missed the final model call (including CLI runs). Start a new turn in the same chat.
          next = steer.drain().join("\n");
          opts.retryMessageId = undefined;
          collaborate = false;
        }
      } catch {
        // The turn engine recorded the failure on the message and the run.
      } finally {
        setActive(undefined);
        abortRef.current = null;
        steerRef.current = null;
      }
    },
    [agent, gap, conversationId],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /**
   * Queue a line for the turn that is running. Returns what happened, so the
   * composer can say so: "steered" (delivered at the next model call), "idle"
   * (nothing running, or a `/btw` — which must not touch the running turn, so
   * the caller sends it as its own message once this turn ends).
   */
  const steer = useCallback((text: string): "steered" | "idle" => {
    const q = steerRef.current;
    const { steer: line, note } = classifyMidRun(text);
    // `/btw` asks a question; it is not a correction, so it never interrupts.
    if (note !== null) return "idle";
    if (!q || !line || line.length > MAX_STEER_CHARS || !q.push(line)) return "idle";
    return "steered";
  }, []);

  return {
    send,
    stop,
    steer,
    streaming: active === conversationId,
    runningElsewhere: active !== undefined && active !== conversationId,
  };
}
