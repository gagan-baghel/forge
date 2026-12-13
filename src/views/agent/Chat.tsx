import { useEffect, useMemo, useRef, useState } from "react";
import { BotFace, BotStack } from "@/components/BotFace";
import { ConnectChat } from "@/components/ConnectChat";
import clsx from "clsx";
import type { Agent, ChatMessage, RuntimeKind, ToolCall } from "@/types/domain";
import { useChat, type ChatTarget } from "@/hooks/useChat";
import { pickAgent } from "@/lib/pack";
import { useConversations } from "@/stores/conversations";
import { useSettings } from "@/stores/settings";
import { useGaps } from "@/stores/gaps";
import { Markdown } from "@/components/Markdown";
import { Icon } from "@/components/Icon";
import { Button, Modal, Spinner } from "@/components/ui";
import { AddDocumentDialog, AddMemoryDialog } from "@/components/AddKnowledge";
import RoutineDialog from "@/components/RoutineDialog";
import { fmtUsd, fmtTokens, relativeTime } from "@/lib/format";
import { describeStep, elapsed } from "@/lib/activity";
import { useNow } from "@/hooks/useNow";
import { useChatConnections } from "@/hooks/useChatConnections";
import { classifyError, recoveryMessage } from "@/lib/runError";
import { isRestricted, runtimeFor } from "@/lib/agentPermissions";
import { useGitHubPermissions } from "@/stores/githubPermissions";
import { failedTurn } from "@/lib/conversationTurn";

/**
 * The chat thread, with one agent or with a whole pack. In a pack chat each
 * reply carries its author, and the composer shows who will answer next.
 */
export function Chat(
  target: ChatTarget & { initialConversationId?: string; onConversationChange?: (id: string) => void },
) {
  const { gap } = target;
  const newConversation = useConversations((s) => s.newConversation);
  const newPackConversation = useConversations((s) => s.newPackConversation);
  const conversations = useConversations((s) => s.conversations);
  const defaultRuntime = useSettings((s) => s.runtime);

  const fresh = () => (gap ? newPackConversation(gap.id) : newConversation(target.agent.id));
  // Open on the latest desk chat, without creating one: creating while the
  // screen draws updates the store mid-render, and merely visiting left empty
  // "New chat" entries behind. The first send creates it instead.
  const [convId, setConvId] = useState(
    () =>
      useConversations
        .getState()
        .conversations.find(
          (c) => c.id === target.initialConversationId && (gap ? c.gapId === gap.id : c.agentId === target.agent.id),
        )?.id ??
      useConversations
        .getState()
        .conversations.filter((c) => !c.origin && (gap ? c.gapId === gap.id : c.agentId === target.agent.id))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ??
      "",
  );
  const conv = useConversations((s) => s.get(convId));
  const ownerId = gap ? gap.id : target.agent.id;
  const agentConvs = useMemo(
    () =>
      conversations
        .filter((c) => (gap ? c.gapId === ownerId : c.agentId === ownerId))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations, ownerId, gap],
  );

  const { send, stop, steer, streaming, runningElsewhere } = useChat(target, convId);
  const [draft, setDraft] = useState("");
  const [action, setAction] = useState<"menu" | "document" | "memory" | "routine" | null>(null);
  const [saved, setSaved] = useState("");
  const [connection, setConnection] = useState<{ agent?: Agent; repair: boolean }>();
  const [reconnected, setReconnected] = useState<string>();
  const [collaborate, setCollaborate] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(60);
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const followRef = useRef(true);
  const messages = conv?.messages ?? [];
  // Who answers the message being typed: the agent itself, or the pack's pick.
  const agent: Agent | undefined = gap ? pickAgent(gap, messages, draft.trim()) : target.agent;
  const author = (m: ChatMessage) => (m.agentId && gap ? gap.agents.find((a) => a.id === m.agentId) : agent);
  const restricted = isRestricted(agent);
  const githubGrant = useGitHubPermissions((state) => (agent ? state.grants[agent.id] : undefined));
  const runtime = runtimeFor(agent, defaultRuntime);
  const connections = useChatConnections(runtime);
  const availability = connections.availability(runtime);
  const lastMessage = messages[messages.length - 1];
  const failure = failedTurn(messages);
  const retryAgent = gap && failure ? pickAgent(gap, messages, failure.request.content) : agent;
  const retryAuth = !!failure && failure.reply.id !== reconnected && classifyError(failure.reply.error) === "auth";
  const retryNeedsConnection =
    retryAuth || connections.availability(runtimeFor(retryAgent, defaultRuntime)) !== "ready";
  const needsReconnect =
    !!lastMessage?.error &&
    lastMessage.id !== reconnected &&
    (!lastMessage.agentId || lastMessage.agentId === agent?.id) &&
    classifyError(lastMessage.error) === "auth";
  const needsConnection = availability !== "ready" || needsReconnect;
  const title = gap ? gap.name : (agent?.name ?? "");
  const knowledgeTarget = gap
    ? { gapId: gap.id, audience: `everyone in ${gap.name}` }
    : { agentId: target.agent.id, audience: target.agent.name };
  const actionButton = useRef<HTMLButtonElement>(null);
  const closeAction = () => {
    setAction(null);
    requestAnimationFrame(() => actionButton.current?.focus());
  };
  const starterPrompts = restricted
    ? githubGrant
      ? ["Compare a GitHub branch", ...(githubGrant.allowDrafts ? ["Open a draft pull request"] : [])]
      : []
    : agent?.skills.some((skill) => skill.kind === "schedules" && skill.enabled)
      ? ["Help me plan my day", "Remember a preference for me", "Set up a weekday morning briefing"]
      : ["What can you help me with?", "Help me get started with an idea", "Help me make a plan"];

  const pending = [...messages].reverse().find((m) => m.pending);
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const openConnection = () => {
    if (needsReconnect && !failure?.retryable && !draft.trim()) {
      const unsent = messages[messages.length - 2];
      if (unsent?.role === "user") setDraft(unsent.content);
    }
    setConnection({ agent, repair: needsReconnect });
  };
  const connect = (next: RuntimeKind, key?: string) => {
    const settings = useSettings.getState();
    if (key) settings.setApiKey(key);
    if (!isRestricted(connection?.agent)) {
      if (connection?.agent?.runtime) useGaps.getState().updateAgent(connection.agent.id, { runtime: next });
      else settings.setRuntime(next);
    }
    if (connection?.repair) setReconnected(lastMessage?.id);
    setConnection(undefined);
    requestAnimationFrame(() => taRef.current?.focus());
  };

  // Follow the newest message as it grows while streaming.
  const lastContent = conv?.messages[conv.messages.length - 1]?.content;
  const messageCount = conv?.messages.length;
  // A new step (a tool, a teammate asked) grows the reply as surely as text does.
  const lastSteps = conv?.messages[conv.messages.length - 1]?.toolCalls?.length;
  useEffect(() => {
    if (followRef.current && messageCount)
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "instant" });
  }, [convId, messageCount, lastContent, lastSteps]);

  // A reply still running in this chat — maybe started before you navigated
  // away and back — must finish first, or two replies interleave in one thread.
  const busy = streaming || runningElsewhere || !!pending;
  // A pack with no agents has nobody to answer.
  const nobody = !!gap && !agent;
  const switchChat = (id: string) => {
    setConvId(id);
    target.onConversationChange?.(id);
    setHistoryOpen(false);
    setSaved("");
    setVisibleCount(60);
    setCollaborate(false);
    followRef.current = true;
    setAwayFromBottom(false);
  };
  const submit = () => {
    if (!draft.trim() || nobody || runningElsewhere) return;
    // Mid-turn, this line goes to the running agent rather than starting a new
    // turn: a correction at the next model call, not a second conversation.
    if (busy) {
      if (streaming && steer(draft) === "steered") {
        setDraft("");
        if (taRef.current) taRef.current.style.height = "auto";
        return;
      }
      // `/btw` must not interrupt: hold it and send it when the turn settles.
      if (/^\/btw\s+\S/i.test(draft.trim()) && !afterTurnRef.current) {
        // The conversation already exists while a turn is running, so `convId`
        // is set here; nothing is created or stored from the effect below.
        afterTurnRef.current = {
          question: draft
            .trim()
            .replace(/^\/btw\b/i, "")
            .trim(),
          into: convId,
        };
        setDraft("");
        if (taRef.current) taRef.current.style.height = "auto";
      }
      return;
    }
    if (needsConnection) {
      openConnection();
      return;
    }
    followRef.current = true;
    setAwayFromBottom(false);
    let into = convId;
    if (!into) {
      into = fresh();
      setConvId(into);
      target.onConversationChange?.(into);
    }
    void send(draft, into, collaborate);
    setCollaborate(false);
    setDraft("");
    if (taRef.current) taRef.current.style.height = "auto";
  };
  // A `/btw` typed mid-turn is answered as soon as that turn settles: queued in
  // `submit` (which also resolves the conversation) and fired here. No state is
  // written synchronously in this effect.
  const afterTurnRef = useRef<{ question: string; into: string } | null>(null);
  useEffect(() => {
    if (busy || !afterTurnRef.current || nobody) return;
    const { question, into } = afterTurnRef.current;
    afterTurnRef.current = null;
    void send(question, into, false);
  }, [busy, nobody, send]);

  const retry = () => {
    if (!failure?.retryable || busy || nobody) return;
    if (retryNeedsConnection) {
      setConnection({ agent: retryAgent, repair: retryAuth });
      return;
    }
    followRef.current = true;
    setAwayFromBottom(false);
    void send(failure.request.content, convId, false, failure.reply.id);
  };

  return (
    <div className="relative flex h-full">
      {/* Conversation list */}
      {historyOpen && (
        <div className="absolute inset-y-0 left-0 z-20 flex w-64 flex-col border-r border-border bg-bg shadow-xl">
          <div className="p-3">
            <Button variant="outline" icon="plus" className="w-full" onClick={() => switchChat("")}>
              New chat
            </Button>
          </div>
          <div className="px-3 pb-3">
            <input
              aria-label="Search conversation history"
              className="input"
              placeholder="Search history…"
              value={historyQuery}
              onChange={(e) => setHistoryQuery(e.target.value)}
            />
          </div>
          <div className="flex-1 space-y-px overflow-y-auto px-2 pb-2">
            {agentConvs
              .filter((c) => c.title.toLowerCase().includes(historyQuery.toLowerCase()))
              .slice(0, 100)
              .map((c) => (
                <button
                  key={c.id}
                  onClick={() => switchChat(c.id)}
                  className={clsx(
                    "block w-full rounded-md px-2.5 py-1.5 text-left transition-colors",
                    c.id === convId ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2/50 hover:text-ink",
                  )}
                >
                  <div className="truncate text-[13px]">{c.title || "New chat"}</div>
                  <div className="flex items-center gap-1 truncate text-[11px] text-ink-3">
                    {c.origin ? (
                      <>
                        <Icon name="phone" size={11} className="shrink-0" />
                        <span className="truncate">
                          {c.origin.kind === "telegram" ? "Telegram" : "Discord"} · {c.origin.from}
                        </span>
                      </>
                    ) : (
                      relativeTime(c.updatedAt)
                    )}
                  </div>
                </button>
              ))}
          </div>
          <Button variant="ghost" className="m-3" onClick={() => setHistoryOpen(false)}>
            Close history
          </Button>
        </div>
      )}

      {/* Thread */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-5 py-2">
          <Button variant="ghost" icon="clock" aria-expanded={historyOpen} onClick={() => setHistoryOpen(!historyOpen)}>
            History
          </Button>
          <Button variant="ghost" icon="plus" onClick={() => switchChat("")}>
            New chat
          </Button>
        </div>
        {/* Announce streamed replies to screen readers. "polite" so it waits
            for a pause rather than interrupting on every token. */}
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            const away = el.scrollHeight - el.scrollTop - el.clientHeight > 100;
            followRef.current = !away;
            setAwayFromBottom(away);
          }}
          role="log"
          aria-live="polite"
          aria-label={`Conversation with ${title}`}
          className={clsx("min-h-0 flex-1 overflow-y-auto px-6 pt-6", messages.length > 0 ? "pb-8" : "pb-6")}
        >
          {messages.length === 0 ? (
            <div className="mx-auto mt-5 flex max-w-md flex-col items-center text-center">
              <div className="flex justify-center">
                {gap ? <BotStack agents={gap.agents} size={58} max={3} /> : <BotFace name={title} size={92} />}
              </div>
              <h3 className="mt-4 text-2xl font-semibold tracking-tight">{title}</h3>
              {gap ? (
                <p className="mt-3 text-sm text-ink-2">
                  {agent
                    ? `Message the group, or pick a teammate above to chat one-on-one.`
                    : "Add a teammate to start chatting."}
                </p>
              ) : (
                <p className="mt-0.5 text-[13px] text-ink-3">{agent?.role}</p>
              )}
              {conv?.origin && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-xs text-ink-3">
                  <Icon name="phone" size={12} /> {conv.origin.kind === "telegram" ? "Telegram" : "Discord"} ·{" "}
                  {conv.origin.from}
                </p>
              )}
              {!nobody && (
                <div className="mt-5 flex w-full flex-wrap justify-center gap-2">
                  {starterPrompts.map((prompt) => (
                    <button
                      key={prompt}
                      onClick={() => {
                        setDraft(prompt);
                        taRef.current?.focus();
                      }}
                      className="rounded-full border border-border bg-surface px-4 py-2 text-sm text-ink-2 transition-colors hover:border-border-strong hover:text-ink"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-6">
              {messages.length > visibleCount && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    followRef.current = false;
                    setVisibleCount((n) => n + 60);
                  }}
                >
                  Show earlier messages
                </Button>
              )}
              {messages.slice(-visibleCount).map((m) =>
                m.role === "user" ? (
                  <div key={m.id} className="anim-rise flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm border border-brand/15 bg-brand/10 px-4 py-3 text-[15px] leading-relaxed text-ink">
                      {m.content}
                    </div>
                  </div>
                ) : (
                  <div key={m.id} className="anim-rise flex gap-3">
                    <BotFace name={author(m)?.name ?? title} size={26} className="mt-0.5" />
                    <div className="min-w-0 flex-1 text-[13px] leading-relaxed">
                      {gap && (
                        <div className="mb-0.5 text-xs font-medium text-ink-2">
                          {author(m)?.name ?? "Removed agent"}
                        </div>
                      )}
                      {m.toolCalls && m.toolCalls.length > 0 && (
                        <details className="mb-3 overflow-hidden rounded-xl border border-border">
                          <summary className="cursor-pointer px-3 py-2 text-xs text-ink-3">
                            {m.toolCalls.length} step{m.toolCalls.length === 1 ? "" : "s"} · View details
                          </summary>
                          {m.toolCalls.map((tc) => (
                            <ToolRow key={tc.id} call={tc} />
                          ))}
                        </details>
                      )}
                      {m.content && <Markdown content={m.content} conversationId={convId} />}
                      {m.pending && <LiveStatus calls={m.toolCalls} since={m.createdAt} writing={!!m.content} />}
                      {m.error && (
                        <div className="mt-2 space-y-2 rounded-xl border border-warn/25 bg-warn/5 p-3">
                          <p className="text-sm text-ink">
                            {recoveryMessage(m.error === "Stopped." ? "cancelled" : classifyError(m.error))}
                          </p>
                          {failure?.reply.id === m.id && !busy && (
                            <div className="flex flex-wrap gap-2">
                              {failure.retryable && (
                                <Button variant="primary" onClick={retry}>
                                  {retryNeedsConnection ? "Connect to retry" : "Try again"}
                                </Button>
                              )}
                              {!draft.trim() && (
                                <Button
                                  variant="ghost"
                                  onClick={() => {
                                    setDraft(failure.request.content);
                                    taRef.current?.focus();
                                  }}
                                >
                                  {failure.retryable ? "Edit message" : "Copy request to draft"}
                                </Button>
                              )}
                            </div>
                          )}
                          {m.error !== "Stopped." && (
                            <details className="text-xs text-ink-3">
                              <summary className="cursor-pointer">Error details</summary>
                              <p className="mt-1 whitespace-pre-wrap break-words">{m.error}</p>
                            </details>
                          )}
                        </div>
                      )}
                      {m.usage && (
                        <details className="mt-2 text-xs text-ink-3">
                          <summary className="cursor-pointer">Usage</summary>
                          <div className="mt-1 flex gap-2">
                            <span>{fmtTokens(m.usage.inputTokens + m.usage.outputTokens)} tok</span>
                            {m.usage.costUsd > 0 && <span>{fmtUsd(m.usage.costUsd)}</span>}
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                ),
              )}
            </div>
          )}
        </div>

        {awayFromBottom && messages.length > 0 && (
          <div className="flex justify-center py-2">
            <Button
              onClick={() => {
                followRef.current = true;
                setAwayFromBottom(false);
                scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "instant" });
              }}
            >
              Jump to latest ↓
            </Button>
          </div>
        )}
        {/* Composer */}
        <div className="px-6 pb-4">
          <div className="relative mx-auto max-w-3xl">
            <div className="relative flex items-end gap-2 rounded-2xl border border-border bg-surface p-2 transition-colors focus-within:border-border-strong">
              {!restricted && (
                <button
                  type="button"
                  ref={actionButton}
                  className="btn-ghost h-8 w-8 shrink-0 px-0"
                  aria-label="Chat actions"
                  title="Add a document, memory, or routine"
                  disabled={nobody}
                  onClick={() => {
                    setSaved("");
                    setAction("menu");
                  }}
                >
                  <Icon name="plus" size={17} />
                </button>
              )}
              <textarea
                aria-label="Message"
                ref={taRef}
                value={draft}
                rows={1}
                placeholder={
                  nobody
                    ? "Add an agent to this pack first (Pack settings → Agents)"
                    : streaming
                      ? "Steer the running agent, or /btw to ask without interrupting…"
                      : gap
                        ? `Message ${gap.name}…`
                        : `Message ${title}…`
                }
                disabled={nobody}
                className="max-h-40 min-w-0 flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none placeholder:text-ink-3"
                onChange={(e) => {
                  setDraft(e.target.value);
                  e.target.style.height = "auto";
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              {streaming && draft.trim() && (
                <button className="btn-primary h-8 w-8 px-0" onClick={submit} aria-label="Send while running">
                  <Icon name="send" size={14} />
                </button>
              )}
              {streaming ? (
                <button className="btn-outline h-8 w-8 px-0 text-danger" onClick={stop} title="Stop" aria-label="Stop">
                  <Icon name="stop" size={14} />
                </button>
              ) : (
                <button
                  className="btn-primary h-8 w-8 px-0"
                  onClick={submit}
                  disabled={!draft.trim() || busy || nobody}
                  title="Send (Enter)"
                  aria-label="Send"
                >
                  <Icon name="send" size={14} />
                </button>
              )}
            </div>
            {runningElsewhere && <p role="status">Finish or stop the running reply in your other chat first.</p>}
            {saved && (
              <p role="status" className="mt-2 px-1 text-xs text-success">
                {saved}
              </p>
            )}
            {!nobody && needsConnection && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 px-1">
                <span className="text-xs text-ink-3">
                  {needsReconnect
                    ? "Your connection needs attention."
                    : availability === "checking"
                      ? "Checking your connection…"
                      : "Connect once to send messages."}
                </span>
                <Button variant="ghost" onClick={openConnection} className="text-brand">
                  {needsReconnect ? "Reconnect" : "Connect to chat"}
                </Button>
              </div>
            )}
            {gap && agent && !restricted && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-ink-3">
                <span>{collaborate ? `${agent.name} leads this reply` : `${agent.name} replies`}</span>
                <label
                  className="flex cursor-pointer items-center gap-2"
                  title="Allow up to three additional teammate runs for this message"
                >
                  <input
                    type="checkbox"
                    className="accent-brand"
                    checked={collaborate}
                    onChange={(e) => setCollaborate(e.target.checked)}
                  />
                  Ask the team <span className="hidden sm:inline">· uses more allowance</span>
                </label>
              </div>
            )}
          </div>
        </div>
      </div>
      {action === "menu" && (
        <Modal open onClose={closeAction} title="Chat actions" width={400}>
          <div className="grid gap-2">
            <Button icon="book" className="justify-start" onClick={() => setAction("document")}>
              Add a document
            </Button>
            <Button icon="plus" className="justify-start" onClick={() => setAction("memory")}>
              Remember something
            </Button>
            {!restricted && (
              <Button icon="clock" className="justify-start" onClick={() => setAction("routine")}>
                Schedule a routine
              </Button>
            )}
          </div>
        </Modal>
      )}
      {action === "document" && (
        <AddDocumentDialog {...knowledgeTarget} onSave={() => setSaved("Document added.")} onClose={closeAction} />
      )}
      {action === "memory" && (
        <AddMemoryDialog {...knowledgeTarget} onSave={() => setSaved("Memory saved.")} onClose={closeAction} />
      )}
      {action === "routine" && (
        <RoutineDialog
          agentId={agent?.id}
          gapId={gap?.id}
          onSave={() => setSaved("Routine scheduled.")}
          onClose={closeAction}
        />
      )}
      {connection && (
        <ConnectChat
          connections={connections}
          runtime={runtimeFor(connection.agent, defaultRuntime)}
          apiOnly={isRestricted(connection.agent)}
          forceSetup={connection.repair}
          assistant={connection.agent?.runtime ? connection.agent.name : undefined}
          onClose={() => setConnection(undefined)}
          onConnect={connect}
        />
      )}
    </div>
  );
}

/**
 * What a reply is doing right now, in words, with how long it has taken:
 * "Searching the web: history of Greece · 0:12". Replaces a bare spinner,
 * which on a long research run looked exactly like a hang.
 */
function LiveStatus({ calls = [], since, writing }: { calls?: ToolCall[]; since: number; writing: boolean }) {
  const now = useNow(1000);
  const running = [...calls].reverse().find((c) => c.status === "running");
  let label = writing ? "Writing" : calls.length ? "Thinking about what it found" : "Thinking";
  if (running) {
    const step = describeStep(running.name, running.input);
    label = step.showDetailWhileRunning && step.detail ? `${step.active}: ${step.detail}` : step.active;
  }
  return (
    <div className="mt-1.5 flex min-w-0 items-center gap-2 text-xs text-ink-3">
      <span aria-hidden className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-brand" />
      <span role="status" aria-live="polite" className="min-w-0 truncate">
        {label}…
      </span>
      <span aria-hidden className="num shrink-0">
        {elapsed(now - since)}
      </span>
    </div>
  );
}

function ToolRow({ call }: { call: ToolCall }) {
  const step = describeStep(call.name, call.input, call.output);
  // The detail appears once the call settles if the step is a machine action:
  // while it runs, an approval dialog shows the very same command.
  const detail = call.status !== "running" || step.showDetailWhileRunning ? step.detail : "";
  const icon =
    call.status === "running" ? (
      <Spinner size={12} />
    ) : (
      <Icon
        name={call.status === "error" ? "x" : "check"}
        size={12}
        className={call.status === "error" ? "text-danger" : "text-success"}
      />
    );
  const head = (
    <>
      <span className="grid w-3 shrink-0 place-items-center">{icon}</span>
      <span className="shrink-0 text-ink-2" title={call.name}>
        {call.status === "running" ? step.active : step.done}
      </span>
      {detail && <span className="min-w-0 truncate text-ink-3">{detail.slice(0, 200)}</span>}
    </>
  );
  if (!call.output) {
    return (
      <div className="flex items-center gap-2 border-b border-border px-2.5 py-1.5 text-xs last:border-b-0">{head}</div>
    );
  }
  return (
    <details className="group border-b border-border text-xs last:border-b-0">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 hover:bg-surface-2/50 [&::-webkit-details-marker]:hidden">
        {head}
        <Icon
          name="chevron"
          size={12}
          className="ml-auto shrink-0 text-ink-3 transition-transform group-open:rotate-90"
        />
      </summary>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap border-t border-border bg-bg/60 px-2.5 py-2 font-mono text-[11px] text-ink-3">
        {call.output.slice(0, 1500)}
      </pre>
    </details>
  );
}
