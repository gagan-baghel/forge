import { describe, it, expect } from "vitest";
import { compressHistory, TOOL_STUB_CHARS, KEEP_RECENT, type Piece } from "@/lib/compress";

const chars = (ps: Piece[]) => ps.reduce((n, p) => n + p.text.length, 0);

describe("compressHistory", () => {
  it("passes a conversation under budget through untouched", () => {
    const h: Piece[] = [
      { role: "system", text: "you are forge" },
      { role: "user", text: "hi" },
      { role: "assistant", text: "hello" },
    ];
    const out = compressHistory(h, 1_000);
    expect(out.untouched).toBe(true);
    expect(out.pieces).toEqual(h);
    // Same object identity: no rewriting when nothing needed to change.
    expect(out.pieces[2]).toBe(h[2]);
  });

  it("never touches system/standing instructions", () => {
    const systemCalls: Piece[] = [
      { role: "system", text: "S".repeat(5_000) },
      { role: "user", text: "u".repeat(50_000) },
      { role: "assistant", text: "a".repeat(50_000) },
      { role: "user", text: "newest" },
    ];
    const out = compressHistory(systemCalls, 1_000);
    expect(out.untouched).toBe(false);
    expect(out.pieces[0]).toEqual(systemCalls[0]);
  });

  it("keeps the newest turns whole and opens on a user turn", () => {
    const h: Piece[] = [];
    for (let i = 0; i < 60; i++) {
      h.push({ role: i % 2 === 0 ? "user" : "assistant", text: `msg ${i} ` + "x".repeat(500) });
    }
    const out = compressHistory(h, 2_000);
    expect(out.pieces[0].role).toBe("user");
    expect(out.pieces[out.pieces.length - 1]).toEqual(h[h.length - 1]);
  });

  it("cuts to half the budget when it trims, so the next turn does not re-trim", () => {
    const h: Piece[] = [];
    for (let i = 0; i < 40; i++) {
      h.push({ role: i % 2 === 0 ? "user" : "assistant", text: "y".repeat(1_000) });
    }
    const budget = 5_000; // 20_000 chars
    const first = compressHistory(h, budget);
    expect(first.chars).toBeLessThanOrEqual((budget * 4) / 2);
    // Feeding the output back must be a no-op: that is the cache win.
    const second = compressHistory(first.pieces, budget);
    expect(second.untouched).toBe(true);
  });

  it("replaces long dropped tool results with a stub carrying the record id", () => {
    const h: Piece[] = [
      { role: "user", text: "read the file" },
      { role: "tool", tool: "read_file", text: "z".repeat(TOOL_STUB_CHARS * 10), recordId: "rec-abc123" },
    ];
    for (let i = 0; i < KEEP_RECENT + 2; i++) {
      h.push({ role: i % 2 === 0 ? "user" : "assistant", text: "padding ".repeat(300) });
    }
    const out = compressHistory(h, 500);
    expect(out.stubs.length).toBeGreaterThan(0);
    const stubPiece = out.stubs.find((s) => s.recordId === "rec-abc123");
    expect(stubPiece).toBeDefined();
    // The id survives into the prompt so the model can fetch it back.
    expect(out.pieces.map((p) => p.text).join("\n")).toContain("rec-abc123");
  });

  it("counts elided work-log lines instead of silently losing them", () => {
    const h: Piece[] = [];
    for (let i = 0; i < 200; i++) {
      h.push({ role: "user", text: `entry ${i} ` + "w".repeat(200) });
    }
    const out = compressHistory(h, 200);
    expect(out.elided).toBeGreaterThan(0);
    expect(out.pieces.some((p) => p.text.includes("elided"))).toBe(true);
  });

  it("is deterministic: the same history compresses identically", () => {
    const h: Piece[] = Array.from({ length: 80 }, (_, i) => ({
      role: (i % 3 === 0 ? "tool" : i % 2 === 0 ? "user" : "assistant") as Piece["role"],
      text: `item ${i} ${"q".repeat(300)}`,
      recordId: `rec-${i}`,
      tool: "grep",
    }));
    const a = compressHistory(h, 3_000);
    const b = compressHistory(h, 3_000);
    expect(a.pieces).toEqual(b.pieces);
    expect(a.elided).toBe(b.elided);
  });

  it("holds its invariants across every budget from absurdly small to enormous", () => {
    // Real histories end on the user's current message.
    const h: Piece[] = Array.from({ length: 50 }, (_, i) => ({
      role: (i % 4 === 0 ? "tool" : i % 2 === 0 ? "user" : "assistant") as Piece["role"],
      text: `m${i} ${"k".repeat(i * 17)}`,
      recordId: `rec-${i}`,
      tool: "bash",
    }));
    h.push({ role: "user", text: "the newest question" });
    for (const budget of [1, 5, 50, 500, 5_000, 50_000, 500_000]) {
      const out = compressHistory(h, budget);
      // Never empty, never larger than the input.
      expect(out.pieces.length, `budget ${budget}`).toBeGreaterThan(0);
      expect(out.chars, `budget ${budget}`).toBeLessThanOrEqual(chars(h));
      if (out.untouched) {
        // Nothing was rewritten; the caller's ordering is preserved verbatim.
        expect(out.pieces, `budget ${budget}`).toEqual(h);
        continue;
      }
      // A compressed window must open on a user turn, or the API 400s.
      expect(out.pieces[0].role, `budget ${budget}`).toBe("user");
      // The newest message always survives.
      expect(out.pieces[out.pieces.length - 1].text, `budget ${budget}`).toBe(h[h.length - 1].text);
    }
  });

  it("never ends on an assistant turn even when the newest message is one", () => {
    // A history mid-turn: the last thing said was the assistant's tool call.
    const h: Piece[] = [
      { role: "user", text: "a".repeat(9_000) },
      { role: "assistant", text: "b".repeat(9_000) },
    ];
    const out = compressHistory(h, 100);
    expect(out.pieces[out.pieces.length - 1].role).toBe("user");
  });

  it("handles empty and single-message histories without throwing", () => {
    expect(compressHistory([], 100).pieces).toEqual([]);
    const one: Piece[] = [{ role: "user", text: "x".repeat(10_000) }];
    expect(compressHistory(one, 1).pieces).toHaveLength(1);
  });

  it("does not split a surrogate pair when stubbing", () => {
    const h: Piece[] = [
      { role: "system", text: "s" },
      { role: "tool", tool: "bash", text: "😀".repeat(5_000), recordId: "rec-emoji" },
      ...Array.from({ length: KEEP_RECENT + 1 }, () => ({ role: "user" as const, text: "pad ".repeat(400) })),
    ];
    const out = compressHistory(h, 300);
    for (const p of out.pieces) {
      // A lone surrogate renders as a replacement char; the stub must not produce one.
      expect(p.text.includes("\uFFFD"), p.text.slice(0, 40)).toBe(false);
    }
  });
});
