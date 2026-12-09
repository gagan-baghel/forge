import { describe, it, expect } from "vitest";
import { compressHistory, TOOL_STUB_CHARS, KEEP_RECENT, type Piece } from "@/lib/compress";
import { parseRecordHref, isRecordHref, recordHref } from "@/lib/recordLink";
import { windowHistory } from "@/lib/agentRun";
import type { ChatMessage } from "@/types/domain";

describe("record:// links", () => {
  it("recordHref round-trips through parseRecordHref for awkward keys", () => {
    for (const key of ["chat 7", "a/b", "emoji 😀", "100% done", "tab\tkey"]) {
      expect(parseRecordHref(recordHref(key, "rec-1"))).toEqual({ conversation: key, id: "rec-1" });
    }
  });

  it("recognises only the record scheme", () => {
    expect(isRecordHref("record://conv/rec-abc")).toBe(true);
    expect(isRecordHref("https://example.com")).toBe(false);
    expect(isRecordHref("records://x/y")).toBe(false);
    expect(isRecordHref("")).toBe(false);
  });

  it("splits conversation and id at the last slash, decoding escapes", () => {
    expect(parseRecordHref("record://conv/rec-abc")).toEqual({ conversation: "conv", id: "rec-abc" });
    // A conversation key with a space or slash round-trips (encoded on emit).
    expect(parseRecordHref("record://chat%207/rec-abc")).toEqual({ conversation: "chat 7", id: "rec-abc" });
    expect(parseRecordHref("record://a%2Fb/rec-abc")).toEqual({ conversation: "a/b", id: "rec-abc" });
  });

  it("rejects malformed links instead of guessing or throwing", () => {
    expect(parseRecordHref("record://rec-abc")).toBeNull();
    expect(parseRecordHref("record:///rec-abc")).toBeNull();
    expect(parseRecordHref("record://conv/")).toBeNull();
    expect(parseRecordHref("record://")).toBeNull();
    expect(parseRecordHref("https://a/b")).toBeNull();
    // A broken percent-escape must not throw.
    expect(parseRecordHref("record://%/rec-abc")).toBeNull();
  });

  it("a compressed stub carries a link that parses back to its own record", () => {
    const h: Piece[] = [
      { role: "user", text: "read it" },
      {
        role: "tool",
        tool: "read_file",
        text: "z".repeat(TOOL_STUB_CHARS * 5),
        recordId: "rec-deadbeef",
        conversation: "chat 7",
      },
      ...Array.from({ length: KEEP_RECENT + 1 }, () => ({ role: "user" as const, text: "pad ".repeat(400) })),
    ];
    // 8407 chars of history; a 1k-token (4k-char) budget forces a real trim.
    const out = compressHistory(h, 1_000);
    expect(out.untouched).toBe(false);
    // However the window trims, the result stays reachable: either an inline
    // markdown link or the recorded-outputs manifest naming it.
    const text = out.pieces.map((p) => p.text).join("\n");
    const hrefs = [...text.matchAll(/record:\/\/([^)\s\]]+)/g)].map((m) => parseRecordHref(`record://${m[1]}`));
    expect(hrefs.length, "the trimmed output must stay reachable").toBeGreaterThan(0);
    expect(hrefs).toContainEqual({ conversation: "chat 7", id: "rec-deadbeef" });
  });

  it("links survive even when the work log is elided to its manifest", () => {
    const h: Piece[] = [
      { role: "tool", tool: "bash", text: "z".repeat(20_000), recordId: "rec-keepme", conversation: "c1" },
      ...Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, text: `pad ${i} ` + "p".repeat(500) })),
    ];
    const out = compressHistory(h, 2_000);
    const text = out.pieces.map((p) => p.text).join("\n");
    // Either the log line or the elision manifest must name the record.
    expect(text).toContain("rec-keepme");
  });
});

describe("compression leaves a short conversation byte-identical", () => {
  it("a history under budget is unchanged, so adding it cannot regress chat", () => {
    const h: ChatMessage[] = [
      { id: "m1", role: "user", content: "hi", createdAt: 1 },
      { id: "m2", role: "assistant", content: "hello", createdAt: 2 },
      { id: "m3", role: "user", content: "again", createdAt: 3 },
    ];
    const windowed = windowHistory(h);
    const pieces: Piece[] = windowed.map((m) => ({
      role: m.role as "user" | "assistant",
      text: m.content,
      recordId: m.id,
    }));
    const out = compressHistory(pieces, 40_000);
    expect(out.untouched).toBe(true);
    expect(out.pieces.map((p) => [p.role, p.text])).toEqual(windowed.map((m) => [m.role, m.content]));
  });
});
