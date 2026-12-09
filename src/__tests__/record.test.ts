import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { recordPiece, readPiece, clearRecord, recordRequest, noteTrim } from "@/lib/record";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const put = (a: { conversation: string; key: string; kind: string; text: string }) => {
  const store = memory.get(a.conversation) ?? new Map<string, string>();
  memory.set(a.conversation, store);
  store.set(a.key, a.text);
  return `rec-${a.key}`;
};
const memory = new Map<string, Map<string, string>>();

beforeEach(() => {
  memory.clear();
  (window as any).__TAURI_INTERNALS__ = {};
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: any) => {
    if (cmd === "record_put") return put(args);
    if (cmd === "record_get") {
      const text = memory.get(args.conversation)?.get(args.id.slice(4));
      return text === undefined ? null : { id: args.id, kind: "user", bytes: text.length, text };
    }
    if (cmd === "record_clear") {
      memory.delete(args.conversation);
      return null;
    }
    return null;
  });
});

afterEach(() => {
  delete (window as any).__TAURI_INTERNALS__;
});

describe("conversation record", () => {
  it("stores a piece once per key and reads it back", async () => {
    const id = await recordPiece("chat-1", "chat-1/0/0", "user", "hello");
    expect(id).toBe("rec-chat-1/0/0");
    const again = await recordPiece("chat-1", "chat-1/0/0", "user", "hello");
    expect(again).toBe(id);
    expect((await readPiece("chat-1", id!))?.text).toBe("hello");
  });

  it("never breaks a turn when the native side fails", async () => {
    invoke.mockRejectedValue(new Error("disk full"));
    await expect(recordPiece("c", "k", "user", "x")).resolves.toBeUndefined();
    await expect(readPiece("c", "rec-1")).resolves.toBeNull();
    await expect(clearRecord("c")).resolves.toBeUndefined();
  });

  it("does nothing in the web build", async () => {
    delete (window as any).__TAURI_INTERNALS__;
    await expect(recordPiece("c", "k", "user", "x")).resolves.toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("records only what earlier steps have not, flattening blocks", async () => {
    const messages = [
      { role: "user" as const, content: "hi" },
      {
        role: "assistant" as const,
        content: [{ type: "tool_use" as const, id: "t1", name: "run_shell", input: { command: "ls" } }],
      },
      {
        role: "user" as const,
        content: [
          { type: "tool_result" as const, tool_use_id: "t1", content: [{ type: "text" as const, text: "a.txt" }] },
        ],
      },
    ];
    const done = await recordRequest("chat-2", 0, messages, 0);
    expect(done).toBe(3);
    expect(putCalls()).toEqual(["chat-2/0/0", "chat-2/0/1", "chat-2/0/2"]);
    expect(memory.get("chat-2")!.get("chat-2/0/1")).toContain("[tool_use run_shell]");
    expect(memory.get("chat-2")!.get("chat-2/0/2")).toBe("[tool_result] a.txt");

    // A second step resends the same prefix: it is not written again.
    const next = [...messages, { role: "assistant" as const, content: "done" }];
    expect(await recordRequest("chat-2", 0, next, done)).toBe(4);
    expect(putCalls().slice(3)).toEqual(["chat-2/0/3"]);
  });

  it("names an image instead of storing its bytes", async () => {
    const messages = [
      {
        role: "user" as const,
        content: [
          { type: "text" as const, text: "look" },
          {
            type: "tool_result" as const,
            tool_use_id: "t1",
            content: [
              { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: "AAAA" } },
            ],
          },
        ],
      },
    ];
    await recordRequest("chat-img", 0, messages, 0);
    const stored = memory.get("chat-img")!.get("chat-img/0/0")!;
    expect(stored).toContain("[image image/png]");
    expect(stored).not.toContain("AAAA");
  });

  it("marks an errored tool result so it is not read as a success", async () => {
    const messages = [
      {
        role: "user" as const,
        content: [{ type: "tool_result" as const, tool_use_id: "t1", is_error: true, content: "boom" }],
      },
    ];
    await recordRequest("chat-err", 0, messages, 0);
    expect(memory.get("chat-err")!.get("chat-err/0/0")).toBe("[tool_result error] boom");
  });

  it("notes a trim only when it actually shortened the history", async () => {
    await noteTrim("chat-3", 0, 1, 40_000, 15_000);
    expect(invoke).toHaveBeenCalledWith("record_trim", {
      conversation: "chat-3",
      turn: 0,
      step: 1,
      beforeTokens: 40_000,
      afterTokens: 15_000,
    });

    invoke.mockClear();
    // Not shortened: nothing to say.
    await noteTrim("chat-3", 0, 1, 10_000, 10_000);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("a failed trim note never reaches the caller", async () => {
    invoke.mockRejectedValue(new Error("locked"));
    await expect(noteTrim("c", 0, 1, 20, 10)).resolves.toBeUndefined();
  });

  it("trim notes are skipped in the web build", async () => {
    delete (window as any).__TAURI_INTERNALS__;
    await noteTrim("c", 0, 1, 20, 10);
    expect(invoke).not.toHaveBeenCalled();
  });
});

function putCalls(): string[] {
  return invoke.mock.calls.filter(([cmd]) => cmd === "record_put").map(([, args]) => args.key);
}
