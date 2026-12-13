import { describe, it, expect, vi, beforeEach } from "vitest";

/** Steering from the composer: what a mid-turn line does to the running turn. */

const runTurn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/conversationTurn", () => ({ runConversationTurn: runTurn, failedTurn: () => undefined }));
vi.mock("@/lib/pack", () => ({ runPackTurn: runTurn, pickAgent: () => undefined }));

const { classifyMidRun } = await import("@/hooks/useChat");

describe("classifyMidRun", () => {
  it("treats a plain line as a steer", () => {
    expect(classifyMidRun("use the existing column")).toEqual({ steer: "use the existing column", note: null });
  });

  it("/btw is a question, never a steer", () => {
    const out = classifyMidRun("/btw what does this table store?");
    expect(out.steer).toBeNull();
    expect(out.note).toBe("what does this table store?");
  });

  it("recognises /btw at the start only, and case-insensitively", () => {
    expect(classifyMidRun("/BTW status?").note).toBe("status?");
    // Mid-sentence "/btw" is ordinary text, not a command.
    expect(classifyMidRun("ask it /btw later").steer).toBe("ask it /btw later");
    expect(classifyMidRun("btw I like this").steer).toBe("btw I like this");
  });

  it("a bare /btw has nothing to ask", () => {
    expect(classifyMidRun("/btw")).toEqual({ steer: null, note: null });
    expect(classifyMidRun("   ")).toEqual({ steer: null, note: null });
  });

  it("trims what it returns", () => {
    expect(classifyMidRun("  stop and explain  ").steer).toBe("stop and explain");
  });
});

describe("useChat steering queue lifecycle", () => {
  beforeEach(() => {
    runTurn.mockReset();
  });

  it("a steer typed mid-turn reaches the running turn once", async () => {
    const { renderHook, act } = await import("@testing-library/react");
    const { useChat } = await import("@/hooks/useChat");

    let release: () => void = () => {};
    runTurn.mockImplementation(
      (_a: unknown, _c: unknown, _t: unknown, opts: { steer?: { drain(): string[] } }) =>
        new Promise((resolve) => {
          release = () => resolve({ text: "", inputTokens: 0, outputTokens: 0, costUsd: 0 });
          // The engine would drain per model call; do it here to observe.
          (globalThis as any).__lastOpts = opts;
        }),
    );

    const agent = { id: "a1", name: "A", skills: [], connectors: [] } as never;
    const { result } = renderHook(() => useChat({ agent }, "conv-1"));

    let pending: Promise<void>;
    await act(async () => {
      pending = result.current.send("build it");
    });

    // While the turn runs, a correction is queued, not sent as a new turn.
    await act(async () => {
      expect(result.current.steer("use the existing column")).toBe("steered");
      // `/btw` must not touch the running turn.
      expect(result.current.steer("/btw what is this file?")).toBe("idle");
    });

    const opts = (globalThis as any).__lastOpts;
    expect(opts.steer.drain()).toEqual(["use the existing column"]);
    // One-shot: draining again yields nothing.
    expect(opts.steer.drain()).toEqual([]);

    await act(async () => {
      release();
      await pending;
    });
    expect(runTurn).toHaveBeenCalledTimes(1);
  });
});
