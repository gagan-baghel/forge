import { describe, it, expect } from "vitest";
import { createSteerQueue, steerMessage, MAX_STEERS, MAX_STEER_CHARS } from "@/lib/steer";

describe("steer queue", () => {
  it("delivers each note exactly once", () => {
    const q = createSteerQueue();
    q.push("don't touch the schema");
    expect(q.drain()).toEqual(["don't touch the schema"]);
    expect(q.drain()).toEqual([]);
    expect(q.delivered).toBe(1);
  });

  it("keeps notes typed after the last model call for the caller", () => {
    const q = createSteerQueue();
    q.push("first");
    q.drain();
    q.push("too late for this turn");
    expect(q.pending()).toEqual(["too late for this turn"]);
    // Still deliverable: nothing is silently swallowed.
    expect(q.drain()).toEqual(["too late for this turn"]);
  });

  it("ignores blank notes and trims whitespace", () => {
    const q = createSteerQueue();
    q.push("   ");
    q.push("  real  ");
    expect(q.drain()).toEqual(["real"]);
  });

  it("caps the queue so steering cannot become a second conversation", () => {
    const q = createSteerQueue();
    for (let i = 0; i < MAX_STEERS + 5; i++) q.push(`note ${i}`);
    expect(q.drain()).toHaveLength(MAX_STEERS);
  });

  it("caps one oversized note without splitting a surrogate pair", () => {
    const q = createSteerQueue();
    q.push("😀".repeat(MAX_STEER_CHARS));
    const [note] = q.drain();
    expect(note.length).toBeLessThanOrEqual(MAX_STEER_CHARS);
    expect(note.includes("\uFFFD")).toBe(false);
  });

  it("keeps two queues independent — concurrent turns must not share notes", () => {
    const a = createSteerQueue();
    const b = createSteerQueue();
    a.push("for a");
    b.push("for b");
    expect(a.drain()).toEqual(["for a"]);
    expect(b.drain()).toEqual(["for b"]);
  });
});

describe("steerMessage", () => {
  it("returns null when there is nothing to say", () => {
    expect(steerMessage([])).toBeNull();
  });

  it("marks the note as superseding the plan, and lists every note", () => {
    const text = steerMessage(["use the existing column", "skip the migration"])!;
    expect(text).toContain("supersedes");
    expect(text).toContain("- use the existing column");
    expect(text).toContain("- skip the migration");
  });
});
