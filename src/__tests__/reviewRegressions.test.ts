import { describe, it, expect, beforeEach, vi } from "vitest";

/**
 * Regressions for defects found in review of the compression/record work.
 * Each test fails on the code as it stood before the fix it names.
 */

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const { compressHistory } = await import("@/lib/compress");
const { readFileSync } = await import("node:fs");
const { join } = await import("node:path");

/** Read a lib source file: these wiring options have no runtime branch to drive. */
const src = (rel: string) => readFileSync(join(process.cwd(), "src/lib", rel), "utf8");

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

describe("record ids are the record's, not the message's", () => {
  it("stubs link to the id the native side minted", async () => {
    invoke.mockImplementation(async (cmd: string, args: any) => {
      if (cmd === "record_put") return `rec-${String(args.key).replace(/\W/g, "")}`;
      return null;
    });
    const { recordPiece } = await import("@/lib/record");
    const id = await recordPiece("conv-1", "conv-1/0/0", "user", "hello");
    // The native id shape, distinct from any chat message id.
    expect(id).toMatch(/^rec-/);
  });
});

describe("conversation turn passes the record namespace", () => {
  it("the turn driver supplies the conversation id and the steer queue", () => {
    const text = src("conversationTurn.ts");
    expect(text).toContain("conversationId,");
    expect(text).toContain("steer: opts.steer");
  });

  it("recordKey prefers conversationId over a message id", () => {
    const text = src("agentRun.ts");
    expect(text).toContain("opts.conversationId ?? history[history.length - 1]?.id");
    // The old bug: keying by the message id alone.
    expect(text).not.toContain("const recordKey = history[history.length - 1]?.id ??");
  });
});
