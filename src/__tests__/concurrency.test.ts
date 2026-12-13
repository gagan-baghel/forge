import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { resetStores } from "@/test/reset";
import { runAgentTurn, runAgentHeadless } from "@/lib/agentRun";
import { createSteerQueue } from "@/lib/steer";
import { sseResponse, textTurn, toolTurn } from "@/test/mockClaude";
import { useSettings } from "@/stores/settings";
import { useGaps } from "@/stores/gaps";

/**
 * Concurrency and recovery: two turns in flight at once, cancellation mid-run,
 * steering that reaches only its own turn, and a network failure that must
 * surface as an error rather than hang or silently return empty.
 */

beforeEach(() => {
  resetStores();
  useSettings.setState({ apiKey: "test-key" });
});
afterEach(() => vi.unstubAllGlobals());

function agent(name: string) {
  const gap = useGaps.getState().createGap({ name: "Pack", description: "" });
  return useGaps.getState().addAgent(gap.id, { name, role: "Helper" });
}

const history = (text: string) => [{ id: "u", role: "user" as const, content: text, createdAt: 1 }];

describe("concurrent turns", () => {
  it("answers each conversation with its own reply, in any order", async () => {
    // Route by the prompt text so interleaving cannot cross the two answers.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        const asked = JSON.stringify(body.messages);
        const reply = asked.includes("alpha") ? "reply to alpha" : "reply to beta";
        // The second finisher is deliberately slower, so ordering must not matter.
        await new Promise((r) => setTimeout(r, asked.includes("alpha") ? 20 : 1));
        return sseResponse(textTurn(reply));
      }),
    );

    const a = runAgentTurn(agent("A"), history("alpha"), { onText: () => {} });
    const b = runAgentTurn(agent("B"), history("beta"), { onText: () => {} });
    const [ra, rb] = await Promise.all([a, b]);

    expect(ra.text).toBe("reply to alpha");
    expect(rb.text).toBe("reply to beta");
  });

  it("keeps steering notes with the turn they were typed into", async () => {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
        seen.push(String(init.body));
        return sseResponse(textTurn("ok"));
      }),
    );

    const sa = createSteerQueue();
    const sb = createSteerQueue();
    sa.push("note for A");
    sb.push("note for B");
    await Promise.all([
      runAgentTurn(agent("A"), history("a"), { onText: () => {}, steer: sa }),
      runAgentTurn(agent("B"), history("b"), { onText: () => {}, steer: sb }),
    ]);

    const withA = seen.find((s) => s.includes("note for A"))!;
    const withB = seen.find((s) => s.includes("note for B"))!;
    expect(withA).not.toContain("note for B");
    expect(withB).not.toContain("note for A");
  });
});

describe("cancellation", () => {
  it("stops before the model answers when already aborted", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }))),
    );
    const ctl = new AbortController();
    ctl.abort();

    await expect(
      runAgentTurn(agent("A"), history("go"), { onText: () => {}, signal: ctl.signal }),
    ).rejects.toBeTruthy();
  });

  it("an abort mid-turn fails the turn instead of returning a half answer", async () => {
    const ctl = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => {
        ctl.abort();
        return Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      }),
    );

    await expect(
      runAgentTurn(agent("A"), history("go"), { onText: () => {}, signal: ctl.signal }),
    ).rejects.toBeTruthy();
  });
});

describe("failure recovery", () => {
  it("surfaces a network failure instead of returning empty text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(runAgentHeadless(agent("A"), "go")).rejects.toBeTruthy();
  });

  it("retries once when the first request fails with a retriable status", async () => {
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        call++;
        if (call === 1) {
          return new Response(JSON.stringify({ error: { type: "overloaded_error", message: "busy" } }), {
            status: 529,
            headers: { "content-type": "application/json" },
          });
        }
        return sseResponse(textTurn("second time lucky"));
      }),
    );

    const res = await runAgentHeadless(agent("A"), "go");
    expect(res.text).toBe("second time lucky");
    expect(call).toBe(2);
  });

  it("does not run a tool twice when the model repeats the same call in one turn", async () => {
    // Two identical tool_use blocks in one step: each id must be executed exactly
    // once, and the result list must keep both, so nothing is silently merged.
    const turns = [
      // Two tool_use blocks need two content indices; repeating toolTurn would
      // reuse index 0 and the parser would (correctly) read it as one block.
      [
        { type: "message_start", message: { usage: { input_tokens: 8 } } },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id: "call_1", name: "remember", input: {} },
        },
        { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"text":"x"}' } },
        { type: "content_block_stop", index: 0 },
        {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "call_2", name: "remember", input: {} },
        },
        { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"text":"x"}' } },
        { type: "content_block_stop", index: 1 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 3 } },
        { type: "message_stop" },
      ],
      textTurn("done"),
    ];
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => sseResponse(turns[Math.min(call++, turns.length - 1)])),
    );

    const gap = useGaps.getState().createGap({ name: "Pack", description: "" });
    const withMemory = useGaps.getState().addAgent(gap.id, {
      name: "M",
      role: "Helper",
      skills: [{ id: "memory", name: "memory", kind: "memory", description: "", enabled: true } as any],
    });
    const fresh = useGaps
      .getState()
      .gaps.flatMap((g) => g.agents)
      .find((a) => a.id === withMemory.id)!;

    const events: string[] = [];
    await runAgentTurn(fresh, history("remember x"), {
      onText: () => {},
      onTool: (e) => {
        if (e.status === "done") events.push(e.id);
      },
    });

    expect(events.sort()).toEqual(["call_1", "call_2"]);
  });
});

describe("runaway delegation", () => {
  it("stops an agent that keeps asking for another tool", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => sseResponse(toolTurn("list_files", { path: "." }, `c${Math.random()}`))),
    );
    const gap = useGaps.getState().createGap({ name: "Pack", description: "" });
    const a = useGaps.getState().addAgent(gap.id, {
      name: "Loop",
      role: "Helper",
      skills: [{ id: "files", name: "files", kind: "files", description: "", enabled: true } as any],
    });
    const loop = useGaps
      .getState()
      .gaps.flatMap((g) => g.agents)
      .find((x) => x.id === a.id)!;

    const res = await runAgentTurn(loop, history("go"), { onText: () => {}, maxSteps: 3 });
    expect(res.text).toContain("Stopped after 3 steps");
  }, 20000);
});
