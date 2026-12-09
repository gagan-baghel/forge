/**
 * Live steering.
 *
 * A turn can take minutes. Without this, the only way to correct a running
 * agent is to stop it and start over — losing everything it had done. A steer
 * is a line the user types while the agent works; it is attached to the turn
 * and delivered at that turn's NEXT model call, exactly once.
 *
 * The queue is per-run, not global: a phone turn and a desktop turn steering at
 * once must not see each other's notes. Delivery is one-shot because a steer
 * that repeats every step would keep re-waking a stale instruction.
 *
 * A steer that arrives after the turn has finished is NOT lost: `drain()` keeps
 * it, and the caller sends it as its own message (see `pendingAfter`).
 */

export interface SteerQueue {
  /** Queue a line for the running turn. Returns false when the turn never took it. */
  push(text: string): void;
  /** Take every undelivered note, leaving the queue empty. */
  drain(): string[];
  /** How many notes the turn delivered. */
  readonly delivered: number;
  /** Notes still waiting (typed after the last model call). */
  pending(): string[];
}

/** Cap on queued notes: steering is a correction, not a second conversation. */
export const MAX_STEERS = 8;
/** Cap on one note; a steered instruction is resent on every later request. */
export const MAX_STEER_CHARS = 2_000;

export function createSteerQueue(): SteerQueue {
  let queued: string[] = [];
  let delivered = 0;
  return {
    push(text: string) {
      const t = text.trim();
      if (!t || queued.length >= MAX_STEERS) return;
      queued.push(t.length > MAX_STEER_CHARS ? `${t.slice(0, MAX_STEER_CHARS - 1)}…` : t);
    },
    drain() {
      const out = queued;
      queued = [];
      delivered += out.length;
      return out;
    },
    get delivered() {
      return delivered;
    },
    pending() {
      return queued.slice();
    },
  };
}

/**
 * The steering block prepended to a step's request. Framed as a correction from
 * the user mid-task, and marked so the model knows it is newer than the plan it
 * was following.
 */
export function steerMessage(notes: string[]): string | null {
  if (notes.length === 0) return null;
  const body = notes.map((n) => `- ${n}`).join("\n");
  return `[The user sent this while you were working — it supersedes what you were about to do]\n${body}`;
}
