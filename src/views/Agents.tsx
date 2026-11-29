import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { BotFace, BotStack } from "@/components/BotFace";
import { PageBody, PageHeader } from "@/components/Shell";
import { CreateAssistant } from "@/components/CreateAssistant";
import { EmptyState, Button } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { useGaps } from "@/stores/gaps";
import { useConversations } from "@/stores/conversations";
import { chatPath, conversationPath } from "@/lib/destinations";
import { relativeTime } from "@/lib/format";

export function AgentsView() {
  const gaps = useGaps((s) => s.gaps);
  const conversations = useConversations((s) => s.conversations);
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const assistants = useMemo(
    () =>
      gaps.filter(
        (g) =>
          g.agents.length &&
          `${g.name} ${g.description} ${g.agents.map((a) => `${a.name} ${a.role}`).join(" ")}`
            .toLowerCase()
            .includes(needle),
      ),
    [gaps, needle],
  );
  const history = useMemo(() => {
    const teams = new Map(gaps.map((gap) => [gap.id, gap]));
    const people = new Map(gaps.flatMap((gap) => gap.agents.map((agent) => [agent.id, agent] as const)));
    return conversations
      .flatMap((chat) => {
        if (!chat.messages.length) return [];
        const team = chat.gapId ? teams.get(chat.gapId) : undefined;
        const owner = chat.gapId ? team : people.get(chat.agentId);
        if (!owner || !`${chat.title} ${owner.name}`.toLowerCase().includes(needle)) return [];
        return [{ chat, name: owner.name, team }];
      })
      .sort((a, b) => b.chat.updatedAt - a.chat.updatedAt);
  }, [conversations, gaps, needle]);
  const [limit, setLimit] = useState(30);
  return (
    <div>
      <PageHeader title="Chats" actions={<CreateAssistant />} />
      <PageBody className="max-w-4xl space-y-8">
        <div className="relative">
          <Icon name="search" size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3" />
          <input
            aria-label="Search chats and assistants"
            className="input pl-11"
            placeholder="Find a chat or an assistant…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setLimit(30);
            }}
          />
        </div>
        {history.length > 0 && (
          <section>
            <h2 className="mb-3 text-sm font-semibold">Recent chats</h2>
            <div className="divide-y divide-border">
              {history.slice(0, limit).map(({ chat, name, team }) => (
                <Link
                  key={chat.id}
                  to={conversationPath(chat)}
                  className="flex items-center gap-3 rounded-xl px-3 py-4 hover:bg-surface-2/50"
                >
                  {team ? <BotStack agents={team.agents} size={30} max={2} /> : <BotFace name={name} size={36} />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{chat.title}</span>
                    <span className="block truncate text-xs text-ink-3">
                      {name}
                      {team ? " · Group chat" : ""}
                    </span>
                  </span>
                  {chat.origin && <Icon name="phone" size={14} className="shrink-0 text-ink-3" />}
                  <span className="shrink-0 text-xs text-ink-3">{relativeTime(chat.updatedAt)}</span>
                  <Icon name="chevron" size={14} />
                </Link>
              ))}
            </div>
            {history.length > limit && (
              <Button variant="ghost" onClick={() => setLimit((n) => n + 30)}>
                Show more chats
              </Button>
            )}
          </section>
        )}
        {assistants.length > 0 && (
          <section>
            <h2 className="mb-4 text-sm font-semibold">Start a conversation</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {assistants.map((g) => (
                <div key={g.id} className="rounded-2xl border border-border bg-surface">
                  <Link
                    to={chatPath(g)}
                    className="flex items-center gap-4 rounded-2xl p-5 transition-colors hover:bg-surface-2/50"
                  >
                    {g.agents.length === 1 ? (
                      <BotFace name={g.agents[0].name} size={48} />
                    ) : (
                      <BotStack agents={g.agents} size={34} />
                    )}
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[15px] font-semibold">
                        {g.agents.length === 1 ? g.agents[0].name : g.name}
                      </h3>
                      <p className="mt-1 line-clamp-2 text-sm text-ink-2">
                        {g.agents.length === 1 ? g.agents[0].role : `Group chat · ${g.agents.length} teammates`}
                      </p>
                    </div>
                    <Icon name="message" size={18} className="shrink-0 text-ink-3" />
                  </Link>
                  {g.agents.length > 1 && (
                    <details className="border-t border-border px-5 py-3">
                      <summary className="cursor-pointer text-xs text-ink-3">Talk to one teammate</summary>
                      <div className="mt-3 space-y-1">
                        {g.agents.map((a) => (
                          <Link
                            key={a.id}
                            to={`/agents/${a.id}`}
                            className="flex items-center gap-3 rounded-lg p-2 text-sm hover:bg-surface-2"
                          >
                            <BotFace name={a.name} size={24} />
                            <span className="min-w-0">
                              <span className="block font-medium">{a.name}</span>
                              <span className="line-clamp-1 text-xs text-ink-3">{a.role}</span>
                            </span>
                          </Link>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
        {!assistants.length && !history.length && (
          <EmptyState
            icon="message"
            title={needle ? "No matches yet" : "Your next conversation starts here"}
            body={
              needle
                ? "Try a name or a few words from a chat title."
                : "Explore ready-made assistants or create your own."
            }
            action={
              needle ? (
                <Button onClick={() => setQ("")}>Clear search</Button>
              ) : (
                <Link to="/marketplace" className="btn-primary">
                  Explore assistants
                </Link>
              )
            }
          />
        )}
      </PageBody>
    </div>
  );
}
