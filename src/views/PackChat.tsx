import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { BotFace, BotStack } from "@/components/BotFace";
import { useGaps } from "@/stores/gaps";
import { Button, EmptyState } from "@/components/ui";
import { PageBody } from "@/components/Shell";
import { Icon } from "@/components/Icon";
import { Chat } from "./agent/Chat";

/** Talking to a whole pack: its agents answer and hand work to each other. */
export function PackChatView() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const gap = useGaps((s) => s.findGap(id));
  const requestedChat = params.get("chat");
  const viewKey = `${id}:${requestedChat ?? ""}`;
  const [selected, setSelected] = useState<{ viewKey: string; id: string }>();

  if (!gap) {
    return (
      <PageBody>
        <EmptyState
          icon="grid"
          title="Group not found"
          action={<Button onClick={() => navigate("/agents")}>Back to chats</Button>}
        />
      </PageBody>
    );
  }

  const conversationId = selected?.viewKey === viewKey ? selected.id : requestedChat;
  const groupPath = `/agents/pack/${gap.id}${conversationId ? `?chat=${encodeURIComponent(conversationId)}` : ""}`;
  return (
    <div className="flex h-screen flex-col">
      <div className="border-b border-border bg-bg/85 px-6 backdrop-blur" data-tauri-drag-region>
        <div className="flex min-h-[80px] items-center gap-3 py-3">
          <Link to="/agents" className="btn-ghost h-7 w-7 px-0" aria-label="Back to chats">
            <Icon name="chevron" size={16} className="rotate-180" />
          </Link>
          <span className="hidden sm:inline-flex">
            <BotStack agents={gap.agents} size={30} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold tracking-tight">{gap.name}</h1>
            <p className="text-xs text-ink-3">
              Group chat · {gap.agents.length} {gap.agents.length === 1 ? "teammate" : "teammates"}
            </p>
          </div>
          <Link to={`/gaps/${gap.id}`} className="btn-ghost shrink-0 gap-2 px-2 sm:px-4" aria-label="Customize group">
            <Icon name="settings" size={14} className="text-ink-3" />
            <span className="hidden sm:inline">Customize</span>
          </Link>
        </div>
        <nav aria-label="Chat with one teammate" className="flex items-center gap-2 overflow-x-auto pb-3">
          <span className="shrink-0 pr-1 text-xs text-ink-3">Chat one-on-one</span>
          {gap.agents.map((agent) => (
            <Link
              key={agent.id}
              to={`/agents/${agent.id}`}
              state={{ fromGroup: groupPath }}
              aria-label={`Chat with ${agent.name} one-on-one`}
              className="flex shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm hover:bg-surface-2"
            >
              <BotFace name={agent.name} size={22} />
              {agent.name}
            </Link>
          ))}
        </nav>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <Chat
          key={viewKey}
          gap={gap}
          initialConversationId={requestedChat ?? undefined}
          onConversationChange={(id) => setSelected({ viewKey, id })}
        />
      </div>
    </div>
  );
}
