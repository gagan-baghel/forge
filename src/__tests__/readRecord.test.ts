import { describe, it, expect, vi, beforeEach } from "vitest";

// The store layer is a mocked IPC boundary; the tool logic itself is real.
const readPiece = vi.fn();
vi.mock("@/lib/record", () => ({ readPiece: (...a: unknown[]) => readPiece(...a) }));
vi.mock("@/lib/platform", () => ({ isDesktop: () => true, openExternal: vi.fn() }));

const { readRecordTool } = await import("@/lib/tools/files");

beforeEach(() => readPiece.mockReset());

describe("read_record", () => {
  it("returns the stored text for a known record", async () => {
    readPiece.mockResolvedValue({ id: "rec-1", kind: "tool", bytes: 5, text: "hello" });
    const out = await readRecordTool.run!({ conversation: "c1", id: "rec-1" }, { conversationId: "c1" } as never);
    expect(out).toBe("hello");
    expect(readPiece).toHaveBeenCalledWith("c1", "rec-1");
  });

  it("reports a pruned record as an error rather than empty text", async () => {
    readPiece.mockResolvedValue(null);
    const out = await readRecordTool.run!({ conversation: "c1", id: "rec-gone" }, { conversationId: "c1" } as never);
    expect(String(out)).toContain("may have been pruned");
  });

  it("rejects a call missing either id half", async () => {
    expect(String(await readRecordTool.run!({ conversation: "c1" }, { conversationId: "c1" } as never))).toContain(
      "required",
    );
    expect(String(await readRecordTool.run!({ id: "rec-1" }, { conversationId: "c1" } as never))).toContain("required");
    expect(readPiece).not.toHaveBeenCalled();
  });

  it("pages through long outputs without splitting a character", async () => {
    const input = { conversation: "chat", id: "rec-1" };
    const ctx = { conversationId: "chat" } as never;
    readPiece.mockResolvedValue({ text: "x".repeat(7999) + "🌱end" });
    expect(await readRecordTool.run(input, ctx)).toContain("offset 7999");
    expect(await readRecordTool.run({ ...input, offset: 7999 }, ctx)).toBe("🌱end");
    expect(await readRecordTool.run({ ...input, offset: -1 }, ctx)).toContain("Invalid");
  });
  it("truncates a huge record and says so", async () => {
    readPiece.mockResolvedValue({ id: "rec-2", kind: "tool", bytes: 20_000, text: "x".repeat(20_000) });
    const out = String(
      await readRecordTool.run!({ conversation: "c1", id: "rec-2" }, { conversationId: "c1" } as never),
    );
    expect(out).toContain("truncated");
    expect(out).toContain("of 20000 characters");
  });
});
