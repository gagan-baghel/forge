import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Regressions for defects found in review of the compression/record work.
 * Each test fails on the code as it stood before the fix it names.
 */

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const { compressHistory } = await import("@/lib/compress");
beforeEach(() => {
  invoke.mockReset();
  (window as any).__TAURI_INTERNALS__ = {};
});

describe("condense is code-point safe", () => {
  it("never splits a surrogate pair when capping a work-log line", async () => {
    // 200 emoji, far past LOG_LINE_CHARS (160 UTF-16 units). A UTF-16 slice
    // would cut one pair in half and emit a lone surrogate.
    const out = compressHistory(
      [
        { role: "user", text: "😀".repeat(200) },
        ...Array.from({ length: 6 }, () => ({ role: "user" as const, text: "pad ".repeat(400) })),
      ],
      800,
    );
    const text = out.pieces.map((p) => p.text).join("\n");
    expect(text.includes("\uFFFD"), "a lone surrogate leaked into the prompt").toBe(false);
  });
});

it("two turns append distinct pieces under one conversation and replay a steer once", async () => {
  const { useConversations } = await import("@/stores/conversations");
  const { useSettings } = await import("@/stores/settings");
  const { useGaps } = await import("@/stores/gaps");
  const { createSteerQueue } = await import("@/lib/steer");
  const { runConversationTurn } = await import("@/lib/conversationTurn");
  const { mockStreamingFetch, textTurn } = await import("@/test/mockClaude");
  const gap = useGaps.getState().createGap({ name: "P", description: "" });
  const agent = useGaps.getState().addAgent(gap.id, { name: "A", role: "Helper" });
  const conversation = useConversations.getState().newConversation(agent.id);
  useSettings.setState({ runtime: "api", apiKey: "fixture" });
  const sent = mockStreamingFetch([textTurn("answer one"), textTurn("answer two")]);
  const steer = createSteerQueue();
  steer.push("correction");
  const pieces = new Map<string, string>();
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd !== "record_put") throw new Error("unexpected command");
    if (!pieces.has(args.key)) pieces.set(args.key, args.text);
    return "rec-" + pieces.size;
  });
  await runConversationTurn(agent, conversation, "one", { trigger: "chat", steer });
  await runConversationTurn(agent, conversation, "two", { trigger: "chat" });
  expect(sent.mock.calls[0][1].body).toContain("correction");
  expect([...pieces.values()]).toEqual([
    "one",
    expect.stringContaining("correction"),
    "answer one",
    "two",
    "answer two",
  ]);
  expect(invoke).toHaveBeenCalledTimes(5);
  for (const [, args] of invoke.mock.calls) expect(args.conversation).toBe(conversation);
  vi.unstubAllGlobals();
});
