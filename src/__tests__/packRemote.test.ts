import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Gap } from "@/types/domain";
import { handleInbound, ownerChannelRef, remoteApprove, startPairing, type InboundMessage } from "@/lib/channelRuntime";
import { chatKeyOf } from "@/lib/channelRuntime/send";
import { exportGap, parseGapFile } from "@/lib/gapfile";
import { useChannelRuntime, channelKey } from "@/stores/channelRuntime";
import { useGaps } from "@/stores/gaps";
import { useConversations } from "@/stores/conversations";
import { resetStores } from "@/test/reset";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

// The pack chat is real; only the agent turn at the bottom is stubbed.
const runTurn = vi.hoisted(() =>
  vi.fn(async (_agent: unknown, _conv: string, _text: string, _opts: unknown) => ({
    text: "done",
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
  })),
);
vi.mock("@/lib/conversationTurn", () => ({ runConversationTurn: runTurn }));

const OWNER = "u1";
const CHAT = "100";
let gap: Gap;
let key: string;

const msg = (text: string, over: Partial<InboundMessage> = {}): InboundMessage => ({
  channel_id: key,
  chat_id: CHAT,
  sender_id: OWNER,
  from: "Ada",
  text,
  kind: "message",
  files: [],
  ...over,
});
const sent = () => invoke.mock.calls.filter(([c]) => c === "telegram_send").map(([, a]) => (a as any).text as string);
const answeredBy = () => (runTurn.mock.calls[runTurn.mock.calls.length - 1][0] as { name: string }).name;

beforeEach(() => {
  (window as any).__TAURI_INTERNALS__ = {};
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) => (cmd === "telegram_send" ? 42 : undefined));
  runTurn.mockClear();
  resetStores();
  useChannelRuntime.setState({ pairing: {}, trustUntil: {}, busy: {}, approvals: [], activity: [], running: {} });

  const g = useGaps.getState().createGap({ name: "Research Lab", description: "" });
  useGaps.getState().addAgent(g.id, { name: "Scout", role: "Research" });
  useGaps.getState().addAgent(g.id, { name: "Writer", role: "Prose" });
  useGaps.getState().upsertChannel(g.id, {
    id: "telegram",
    kind: "telegram",
    label: "Telegram",
    status: "active",
    token: "secret-token",
    remoteControl: true,
    owners: [{ id: OWNER, name: "Ada", chatId: CHAT, pairedAt: 1 }],
  });
  gap = useGaps.getState().findGap(g.id)!;
  key = channelKey(gap.id, "telegram");
});

afterEach(() => {
  delete (window as any).__TAURI_INTERNALS__;
});

describe("a pack's phone bot", () => {
  it("cancels a remote approval even when its message is still being delivered", async () => {
    let delivered!: (id: number) => void;
    invoke.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          delivered = resolve;
        }),
    );
    const result = remoteApprove({
      title: "Run this action?",
      body: "Review the request",
      channel: { kind: "telegram", key, chatId: CHAT, senderId: OWNER, token: "test-token", remote: true },
    });
    expect(useChannelRuntime.getState().approvals).toHaveLength(1);
    await handleInbound(msg("/stop"));
    await expect(result).resolves.toBe("denied");
    delivered(42);
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("telegram_edit", expect.objectContaining({ messageId: 42 })),
    );
    expect(useChannelRuntime.getState().approvals).toHaveLength(0);
  });

  it("a message goes to the pack chat: the first agent answers, in a pack conversation for that phone", async () => {
    await handleInbound(msg("find me something"));
    await vi.waitFor(() => expect(runTurn).toHaveBeenCalled());
    expect(answeredBy()).toBe("Scout");
    const conv = useConversations.getState().get(runTurn.mock.calls[0][1] as string)!;
    expect(conv.gapId).toBe(gap.id);
    expect(conv.origin?.kind).toBe("telegram");
    await vi.waitFor(() => expect(sent()).toContain("done"));
  });

  it("@Name from the phone picks the agent", async () => {
    await handleInbound(msg("@Writer tidy this up"));
    await vi.waitFor(() => expect(runTurn).toHaveBeenCalled());
    expect(answeredBy()).toBe("Writer");
  });

  it("strangers are blocked and pairing a phone adds an owner to the pack's bot", async () => {
    await handleInbound(msg("hi", { sender_id: "stranger", chat_id: "9" }));
    expect(runTurn).not.toHaveBeenCalled();
    const code = startPairing(gap, gap.channels![0]);
    await handleInbound(msg(`/pair ${code}`, { sender_id: "bob", chat_id: "9", from: "Bob" }));
    expect(
      useGaps
        .getState()
        .findGap(gap.id)!
        .channels![0].owners!.map((o) => o.id),
    ).toEqual([OWNER, "bob"]);
    await vi.waitFor(() => expect(sent().some((t) => t.startsWith("✅ Paired with Research Lab"))).toBe(true));
  });

  it("a pack whose agents are all paused says so instead of running", async () => {
    for (const a of gap.agents) useGaps.getState().updateAgent(a.id, { status: "paused" });
    await handleInbound(msg("anyone?"));
    await vi.waitFor(() => expect(sent().some((t) => /paused/.test(t))).toBe(true));
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("schedules on an agent without its own bot report to the pack's phone", () => {
    useChannelRuntime.setState({ running: { [key]: true } });
    expect(ownerChannelRef(gap.agents[0])?.key).toBe(key);
  });

  it("exported packs never carry the bot's token, paired phones or remote control", () => {
    const shared = parseGapFile(exportGap(useGaps.getState().findGap(gap.id)!));
    const bot = shared.channels![0];
    expect(bot.kind).toBe("telegram");
    expect(bot.token).toBeFalsy();
    expect(bot.owners ?? []).toEqual([]);
    expect(bot.remoteControl).toBeFalsy();
    expect(bot.status).toBe("inactive");
    expect(JSON.stringify(shared)).not.toContain("secret-token");
  });
});

describe("Discord approval routing", () => {
  const connectDiscord = (trigger = "mention") => {
    useGaps.getState().upsertChannel(gap.id, {
      id: "discord",
      kind: "discord",
      label: "Discord",
      status: "active",
      token: "test-discord",
      config: { trigger },
      owners: [
        { id: OWNER, name: "Ada", chatId: CHAT, pairedAt: 1 },
        { id: "other", name: "Other", chatId: CHAT, pairedAt: 2 },
      ],
    });
    key = channelKey(gap.id, "discord");
  };

  it("accepts an explicit approval from the paired requester without a mention, even in mention-only mode", async () => {
    connectDiscord();
    const ref = { kind: "discord" as const, key, chatId: CHAT, senderId: OWNER, token: "test-discord", remote: true };
    invoke.mockImplementation(async () => "message");
    useChannelRuntime.getState().setTrust(chatKeyOf(ref), Date.now() + 60_000);
    const result = remoteApprove({ title: "Open draft?", body: "acme/notes", channel: ref, fresh: true });
    await vi.waitFor(() => expect(useChannelRuntime.getState().approvals).toHaveLength(1));
    const approval = useChannelRuntime.getState().approvals[0];
    expect(invoke).toHaveBeenCalledWith(
      "discord_send_bot",
      expect.objectContaining({ text: expect.stringContaining(`approve ${approval.id}`) }),
    );
    await handleInbound(msg(`/trust ${approval.id}`, { mentioned: false }));
    await handleInbound(msg(`/deny ${approval.id}`, { mentioned: false, sender_id: "other" }));
    await handleInbound(msg("yes", { mentioned: false }));
    expect(useChannelRuntime.getState().approvals).toHaveLength(1);
    await handleInbound(msg(`approve ${approval.id}`, { mentioned: false }));
    await expect(result).resolves.toBe("ok");
    expect(runTurn).not.toHaveBeenCalled();
  });

  it("uses the updated reply setting without restarting the bot and ignores a paired sender in a different chat", async () => {
    connectDiscord();
    await handleInbound(msg("please reply", { mentioned: false }));
    expect(runTurn).not.toHaveBeenCalled();
    const channel = useGaps
      .getState()
      .findGap(gap.id)!
      .channels!.find((item) => item.kind === "discord")!;
    useGaps.getState().upsertChannel(gap.id, { ...channel, config: { trigger: "all" } });
    await handleInbound(msg("wrong chat", { mentioned: false, chat_id: "other-chat" }));
    expect(runTurn).not.toHaveBeenCalled();
    await handleInbound(msg("please reply", { mentioned: false }));
    await vi.waitFor(() => expect(runTurn).toHaveBeenCalledTimes(1));
    expect(invoke.mock.calls.some(([command]) => command === "discord_start")).toBe(false);
  });
});

describe("a pack with no agents yet", () => {
  it("tells the phone so, instead of claiming it's paused", async () => {
    for (const a of gap.agents) useGaps.getState().deleteAgent(a.id);
    await handleInbound(msg("hello?"));
    await vi.waitFor(() => expect(sent().some((t) => /no agents yet/.test(t))).toBe(true));
    expect(sent().some((t) => /paused/.test(t))).toBe(false);
  });
});
