import { useMemo } from "react";
import { Link } from "react-router-dom";
import { BotFace, BotStack } from "@/components/BotFace";
import { Icon } from "@/components/Icon";
import { CreateAssistant } from "@/components/CreateAssistant";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";
import { useConversations } from "@/stores/conversations";
import { useChannelRuntime } from "@/stores/channelRuntime";
import { chatPath, conversationPath } from "@/lib/destinations";
import { relativeTime } from "@/lib/format";

export function HomeView() {
  const gaps = useGaps((s) => s.gaps);
  const conversations = useConversations((s) => s.conversations);
  const name = useSettings((s) => s.userName);
  const approvals = useChannelRuntime((s) => s.approvals.length);
  const recent = useMemo(
    () =>
      conversations
        .filter(
          (c) =>
            c.messages.length > 0 &&
            gaps.some((g) => (c.gapId ? g.id === c.gapId : g.agents.some((a) => a.id === c.agentId))),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5),
    [conversations, gaps],
  );
  const assistants = gaps.filter((g) => g.agents.length > 0).slice(0, 6);

  return (
    <div className="mx-auto max-w-5xl px-6 py-10 lg:px-12 lg:py-14">
      <div className="welcome-panel mb-8 flex flex-wrap items-center justify-between gap-5 rounded-3xl px-6 py-7 sm:px-8">
        <div className="min-w-0">
          <h1 className="break-words text-3xl font-semibold tracking-tight lg:text-4xl">
            {name ? `Hi, ${name}` : "What can we help with?"}
          </h1>
          <p className="mt-2 text-[15px] text-ink-2">Choose someone to write, plan, or figure things out with you.</p>
        </div>
        <Link to="/marketplace" className="btn-primary shrink-0">
          <Icon name="spark" size={16} /> Explore assistants
        </Link>
      </div>
      {approvals > 0 && (
        <Link
          to="/remote"
          className="mb-8 flex items-center gap-3 rounded-2xl border border-warn/30 bg-warn/10 p-4 text-sm text-warn"
        >
          <Icon name="shield" size={20} />
          <span className="flex-1">
            {approvals} action{approvals === 1 ? " needs" : "s need"} your OK to continue.
          </span>
          <Icon name="chevron" size={16} />
        </Link>
      )}
      {recent.length > 0 && (
        <section className="mb-8" aria-label="Recent conversations">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">Pick up where you left off</h2>

            <Link to="/agents" className="text-sm text-ink-2 hover:text-ink">
              All chats →
            </Link>
          </div>

          <div className="divide-y divide-border">
            {recent.map((c) => {
              const g = gaps.find((g) => (c.gapId ? g.id === c.gapId : g.agents.some((a) => a.id === c.agentId)))!;
              const who = c.gapId ? g.name : g.agents.find((a) => a.id === c.agentId)!.name;
              return (
                <Link
                  key={c.id}
                  to={conversationPath(c)}
                  className="flex items-center gap-4 rounded-xl px-2 py-4 hover:bg-surface-2/50"
                >
                  {c.gapId ? <BotStack agents={g.agents} size={34} max={2} /> : <BotFace name={who} size={34} />}
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-sm font-medium">{c.title}</h3>
                    <p className="mt-1 truncate text-xs text-ink-3">
                      {who} · {relativeTime(c.updatedAt)}
                    </p>
                  </div>
                  <Icon name="chevron" size={15} className="text-ink-3" />
                </Link>
              );
            })}
          </div>
        </section>
      )}
      <section aria-label="Your assistants">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Who can help?</h2>
          <Link to="/agents" className="text-sm text-ink-2 hover:text-ink">
            See all →
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {assistants.map((g) => (
            <Link key={g.id} to={chatPath(g)} className="assistant-card group">
              <div className="mb-5 flex items-center justify-between">
                {g.agents.length === 1 ? (
                  <BotFace name={g.agents[0].name} size={60} />
                ) : (
                  <BotStack agents={g.agents} size={44} />
                )}
                <Icon name="message" size={19} className="text-ink-3 group-hover:text-brand" />
              </div>
              <h3 className="text-base font-semibold">{g.agents.length === 1 ? g.agents[0].name : g.name}</h3>
              <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-ink-2">
                {g.agents.length === 1 ? g.agents[0].role : `Group chat · ${g.agents.length} teammates`}
              </p>
              <span className="mt-5 inline-flex items-center gap-2 text-sm font-medium text-brand">
                {g.agents.length === 1 ? "Start a chat" : "Open group chat"} <span aria-hidden>↗</span>
              </span>
            </Link>
          ))}
        </div>
      </section>
      <div className="mt-10 flex flex-wrap items-center justify-between gap-4 border-t border-border pt-6">
        <div>
          <h2 className="text-sm font-medium">Have something specific in mind?</h2>
          <p className="mt-1 text-sm text-ink-3">Make an assistant that works your way.</p>
        </div>
        <CreateAssistant />
      </div>
    </div>
  );
}
