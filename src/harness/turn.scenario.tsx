import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { runAgentTurn } from "@/lib/agentRun";
import { runConversationTurn } from "@/lib/conversationTurn";
import { useConversations } from "@/stores/conversations";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";
import { useRuns } from "@/stores/runs";
import { useChat } from "@/hooks/useChat";
import { Markdown } from "@/components/Markdown";
import { recordHref } from "@/lib/recordLink";
import { retrieve } from "@/lib/knowledge";
import { createSteerQueue } from "@/lib/steer";
import type { Agent } from "@/types/domain";

let agent: Agent;
let chat: string;
const question = (content: string, id = "q") => ({ role: "user" as const, content, id, createdAt: 1 });
const onText = () => {};
const begin = { type: "message_start", message: { usage: { input_tokens: 9 } } };
const end = (stop_reason = "end_turn") => [
  { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 3 } },
  { type: "message_stop" },
];
const words = (text: string) => [
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
  { type: "content_block_stop", index: 0 },
];
const call = (index: number, name: string, id: string, args = "{}") => [
  { type: "content_block_start", index, content_block: { type: "tool_use", name, id, input: {} } },
  { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: args } },
  { type: "content_block_stop", index },
];
function response(events: unknown[], newline = "\n") {
  const wire = events.map((e) => "data: " + JSON.stringify(e) + newline + newline).join("");
  const bytes = new TextEncoder().encode(wire);
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }),
  );
}
function provider(...responses: Response[]) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent.push(String(init.body));
    return responses.shift() ?? new Response("Unexpected request", { status: 400 });
  });
  return sent;
}
beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response("No network in scenarios", { status: 400 }));
  useSettings.setState({ runtime: "api", apiKey: "fixture" });
  const pack = useGaps.getState().createGap({ name: "Local", description: "" });
  agent = useGaps.getState().addAgent(pack.id, { name: "Test", role: "Assistant" });
  chat = useConversations.getState().newConversation(agent.id);
});
afterEach(cleanup);
const run = () => runConversationTurn(agent, chat, "start", { trigger: "chat" });

it("decodes split UTF-8 and CRLF frames", async () => {
  provider(response([begin, ...words("गति 🎯"), ...end()], "\r\n"));
  expect((await run()).text).toBe("गति 🎯");
});
it.each(["truncation", "provider error"])("records %s as a failed run and retains partial text", async (kind) => {
  provider(
    response([
      begin,
      ...words("partial"),
      ...(kind === "truncation" ? [] : [{ type: "error", error: { message: "busy" } }]),
    ]),
  );
  await expect(run()).rejects.toThrow();
  expect(useRuns.getState().runs[0].status).toBe("error");
  expect(useConversations.getState().get(chat)?.messages.slice(-1)[0]).toMatchObject({
    pending: false,
    content: "partial",
  });
});
it("Stop interrupts a pending body read even after the fetch resolved", async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  let stop!: () => void;
  const started = new Promise<void>((r) => (stop = r));
  provider(
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode('data: {"type":"ping"}\n\n'));
        },
        pull() {
          stop();
        },
        cancel,
      }),
    ),
  );
  const pending = runConversationTurn(agent, chat, "stop", { trigger: "chat", signal: controller.signal });
  await started;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(cancel).toHaveBeenCalledOnce();
  expect(useRuns.getState().runs[0].status).toBe("cancelled");
}, 1200);
it("refuses malformed tool input before dispatch", async () => {
  const ran = vi.fn(async () => "done");
  provider(
    response([begin, ...call(0, "probe", "one", "{"), ...end("tool_use")]),
    response([begin, ...words("ok"), ...end()]),
  );
  await runAgentTurn(agent, [question("go")], {
    onText,
    extraTools: [{ def: { name: "probe", description: "", input_schema: {} }, run: ran }],
  }).catch(() => {});
  expect(ran).not.toHaveBeenCalled();
});
it("pairs every tool request with a receipt, including an unavailable tool", async () => {
  const sent = provider(
    response([begin, ...call(0, "missing", "one"), ...call(1, "probe", "two"), ...end("tool_use")]),
    response([begin, ...words("ok"), ...end()]),
  );
  await runAgentTurn(agent, [question("go")], {
    onText,
    extraTools: [{ def: { name: "probe", description: "", input_schema: {} }, run: async () => "done" }],
  });
  expect(JSON.parse(sent[1]).messages.slice(-1)[0].content).toMatchObject([
    { tool_use_id: "one", is_error: true },
    { tool_use_id: "two" },
  ]);
});
it("persists the step warning when text streamed before a pause", async () => {
  provider(...Array.from({ length: 20 }, () => response([begin, ...words("partial "), ...end("pause_turn")])));
  const result = await run();
  expect(result.text).toContain("Stopped after 20 steps");
  expect(useConversations.getState().get(chat)?.messages.slice(-1)[0]?.content).toContain("Stopped after 20 steps");
  expect(useRuns.getState().runs[0].status).not.toBe("success");
});
it("preserves older evidence when history exceeds the model budget", async () => {
  const sent = provider(response([begin, ...words("ok"), ...end()]));
  const history = [
    question("early requirement", "first"),
    { ...question("x".repeat(121000), "answer"), role: "assistant" as const },
    question("current"),
  ];
  await runAgentTurn(agent, history, { onText, conversationId: chat });
  expect(sent[0]).toContain("early requirement");
  expect(sent[0].length).toBeLessThan(120000);
});
it("retains a correction on subsequent steps without duplicating it", async () => {
  const steer = createSteerQueue();
  steer.push("prefer green");
  const sent = provider(
    response([begin, ...call(0, "probe", "one"), ...end("tool_use")]),
    response([begin, ...words("ok"), ...end()]),
  );
  await runAgentTurn(agent, [question("go")], {
    onText,
    steer,
    extraTools: [{ def: { name: "probe", description: "", input_schema: {} }, run: async () => "done" }],
  });
  expect(sent.map((body) => body.split("prefer green").length - 1)).toEqual([1, 1]);
});
it("a correction arriving after the last request survives the chat hook", async () => {
  const sent = provider(
    response([begin, ...words("first"), ...end()]),
    response([begin, ...words("second"), ...end()]),
  );
  const { result } = renderHook(() => useChat({ agent }, chat));
  const original = fetch;
  let once = true;
  vi.stubGlobal("fetch", (...args: Parameters<typeof fetch>) => {
    if (once) {
      once = false;
      result.current.steer("actually blue");
    }
    return original(...args);
  });
  await act(() => result.current.send("start"));
  expect(sent[1]).toContain("actually blue");
});
it("bounds retrieval even for one huge unbroken paragraph", () => {
  const doc = { id: "d", title: "Note", addedAt: 1, bytes: 100000, content: "word ".repeat(20000) + "needle" };
  const result = retrieve([doc], "needle");
  expect(result).toContain("needle");
  expect(result.length).toBeLessThan(2000);
});
it("opens the record through the actual Markdown renderer", async () => {
  const href = recordHref(chat, "rec-1234567890abcdef");
  const view = render(<Markdown conversationId={chat} content={"[evidence](" + href + ")"} />);
  const link = view.getByRole("link");
  expect(link.getAttribute("href")).toBe(href);
  fireEvent.click(link);
  expect(await view.findByRole("dialog")).toBeTruthy();
});
