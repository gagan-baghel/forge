import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { handleInbound, initChannelListener } from "@/lib/channelRuntime";
import { searchFilesTool } from "@/lib/tools/files";
import { approve, setApprover } from "@/lib/approval";
import { useChannelRuntime, channelKey } from "@/stores/channelRuntime";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";
import { useConversations } from "@/stores/conversations";

// Replace only the Tauri boundary. Exercise the real provider, listener, bridge,
// tool registry, approval routing, state stores and response dispatch together.
type Args = Record<string, unknown>;
const calls: { cmd: string; args: Args }[] = [];
const sent: string[] = [];
const dialog = vi.fn(async () => "denied" as const);
const runtime = () => useChannelRuntime.getState();
const pack = useGaps.getState().createGap({ name: "Workspace", description: "" });
const agent = useGaps.getState().addAgent(pack.id, {
  name: "Operator",
  role: "Desktop",
  skills: [{ id: "desktop", name: "Computer", enabled: true, description: "", kind: "computer" }],
});
const key = channelKey(agent.id, "discord");
const ref = { kind: "discord" as const, key, senderId: "alice", chatId: "room", token: "fixture", remote: true };
const msg = (text: string, sender_id = "alice") =>
  handleInbound({
    text,
    sender_id,
    channel_id: key,
    chat_id: "room",
    from: sender_id,
    kind: "message",
    mentioned: text.startsWith("find"),
    files: [],
  });
const match = (cmd: string) => calls.filter((c) => c.cmd === cmd).map((c) => c.args);
let offline = false;

beforeAll(async () => {
  useSettings.setState({ runtime: "codex" });
  useGaps.getState().upsertChannel(agent.id, {
    kind: "discord",
    id: "discord",
    label: "Discord",
    status: "active",
    remoteControl: true,
    config: { trigger: "mention" },
    token: ref.token,
    owners: ["alice", "bob"].map((id) => ({ id, name: id, pairedAt: 1, chatId: "room" })),
  });
  runtime().setRunning(key, true);
  setApprover(dialog);
  mockIPC(
    (cmd, payload) => {
      const args = payload as Args;
      calls.push({ cmd, args });
      if (cmd === "discord_send_bot") {
        if (offline) throw new Error("Could not send");
        sent.push(String(args.text));
        return String(sent.length);
      }
      if (cmd === "approval_token") return "one-use";
      if (cmd === "shell_exec") return { stdout: "ok", stderr: "", code: 0 };
      if (cmd === "plugin:fs|read_dir")
        return args.path === "/fixture/Desktop"
          ? [
              { name: "Other", isDirectory: true },
              { name: "Reports", isDirectory: true },
              { name: "Archive", isSymlink: true, isDirectory: true },
            ]
          : args.path === "/fixture/Desktop/Reports"
            ? [{ name: "Invoice.pdf", isFile: true }]
            : [];
      if (cmd === "record_put") return "rec-1234567890abcdef";
    },
    { shouldMockEvents: true },
  );
  await initChannelListener();
});
afterAll(() => {
  setApprover(null);
  clearMocks();
});

it("Codex can find a desktop file from Discord, with one approval for the entire search", async () => {
  await msg("find the invoice");
  await vi.waitFor(() => expect(match("codex_cli_run")).toHaveLength(1));
  const { runId, bridgeTools } = match("codex_cli_run")[0];
  expect((bridgeTools as { name: string }[]).map((t) => t.name)).toEqual(
    expect.arrayContaining(["run_shell", "search_files", "read_file", "write_file", "screenshot", "send_file"]),
  );
  await emit("bridge://call", {
    call_id: 1,
    run_id: runId,
    name: "search_files",
    args: { path: "/fixture/Desktop", query: "invoice" },
  });
  await vi.waitFor(() => expect(runtime().approvals).toHaveLength(1));
  const id = runtime().approvals[0].id;
  expect(sent.join(" ")).toContain("approve " + id);
  await msg("approve " + id, "bob");
  expect(match("plugin:fs|read_dir")).toHaveLength(0);
  await msg("approve " + id);
  await vi.waitFor(() => expect(match("bridge_respond")).toHaveLength(1));
  expect(JSON.stringify(match("bridge_respond")[0])).toContain("/fixture/Desktop/Reports/Invoice.pdf");
  expect(match("plugin:fs|read_dir")).toHaveLength(3);
  await emit("bridge://call", { call_id: 2, run_id: runId, name: "run_shell", args: { command: "pwd" } });
  await vi.waitFor(() => expect(runtime().approvals).toHaveLength(1));
  expect(match("approval_token")).toHaveLength(0);
  await msg("approve " + runtime().approvals[0].id);
  await vi.waitFor(() => expect(match("shell_exec")).toHaveLength(1));
  expect(match("approval_token")[0].action).toMatchObject({ kind: "shell", command: "pwd" });
  expect(match("shell_exec")[0].approval).toBe("one-use");
  await emit("cc://event", {
    kind: "done",
    run_id: runId,
    session_id: "",
    text: "Found it",
    input_tokens: 5,
    output_tokens: 4,
    error: null,
  });
  await vi.waitFor(() => expect(sent).toContain("Found it"));
  expect(dialog).not.toHaveBeenCalled();
  expect(useConversations.getState().conversations[0].messages[1].pending).toBe(false);
});

it("a stopped permission request cannot be approved later", async () => {
  const controller = new AbortController();
  const result = approve({ channel: ref, title: "Open?", body: "file", signal: controller.signal });
  const id = runtime().approvals[0].id;
  controller.abort();
  await msg("approve " + id);
  expect(await result).toBe("denied");
  expect(runtime().approvals).toHaveLength(0);
});

it("an unreachable Discord channel reports failure and never dispatches a desktop prompt", async () => {
  offline = true;
  try {
    expect(await approve({ channel: ref, title: "Open?", body: "file" })).toBe("denied");
    expect(runtime().lastError[key]).toContain("Could not deliver");
    expect(runtime().approvals).toHaveLength(0);
    expect(dialog).not.toHaveBeenCalled();
  } finally {
    offline = false;
  }
});

it("recovers a missed prompt and keeps temporary trust with the paired sender", async () => {
  const request = { channel: ref, title: "List files?", body: "Desktop" };
  const first = approve(request);
  const id = runtime().approvals[0].id;
  await msg("/pending", "bob");
  await vi.waitFor(() => expect(sent[sent.length - 1]).toContain("No approval requests"));
  await msg("/pending");
  await vi.waitFor(() => expect(sent[sent.length - 1]).toContain("approve " + id));
  await msg("trust " + id);
  expect(await first).toBe("ok");
  try {
    expect(await approve(request)).toBe("ok");
    const second = approve({ ...request, channel: { ...ref, senderId: "bob" } });
    const nextId = runtime().approvals[0].id;
    await msg("approve " + nextId);
    expect(runtime().approvals).toHaveLength(1);
    await msg("deny " + nextId, "bob");
    expect(await second).toBe("denied");
    const third = approve({ ...request, turn: { untrusted: true } });
    await msg("deny " + runtime().approvals[0].id);
    expect(await third).toBe("denied");
  } finally {
    await msg("/lock");
  }
});

it("gives chat-only callers setup instructions instead of waiting at the Mac", async () => {
  expect(await approve({ channel: { ...ref, remote: false }, agentId: agent.id, title: "Run?", body: "pwd" })).toBe(
    "denied",
  );
  expect(sent[sent.length - 1]).toContain("Turn on Remote control");
  expect(dialog).not.toHaveBeenCalled();
  expect(runtime().approvals).toHaveLength(0);
});

it("prioritizes a previous hit only in the same chat, rechecking the filesystem and approval", async () => {
  const search = async (conversationId: string) => {
    const before = match("plugin:fs|read_dir").length;
    const result = searchFilesTool.run(
      { path: "/fixture/Desktop", query: "invoice", limit: 1 },
      { agent, conversationId, channel: ref },
    );
    await vi.waitFor(() => expect(runtime().approvals).toHaveLength(1));
    await msg("approve " + runtime().approvals[0].id);
    expect(await result).toContain("Reports/Invoice.pdf");
    return match("plugin:fs|read_dir").length - before;
  };
  expect(await search("one")).toBe(3);
  expect(await search("one")).toBe(2);
  expect(await search("two")).toBe(3);
});

it("honors an identical denial until the next turn without reusing an approval", async () => {
  const request = { channel: ref, title: "Run?", body: "pwd", turn: { untrusted: false } };
  const first = approve(request);
  await msg("deny " + runtime().approvals[0].id);
  expect(await first).toBe("denied");
  const count = sent.length;
  expect(await approve(request)).toBe("denied");
  expect(sent).toHaveLength(count);
  const next = { ...request, turn: { untrusted: false } };
  for (let i = 0; i < 2; i++) {
    const pending = approve(next);
    await msg("approve " + runtime().approvals[0].id);
    expect(await pending).toBe("ok");
  }
});
