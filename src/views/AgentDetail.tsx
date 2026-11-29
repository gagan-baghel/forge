import { lazy, Suspense, useState, type ComponentType } from "react";
import { BotFace } from "@/components/BotFace";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useGaps } from "@/stores/gaps";
import type { Agent } from "@/types/domain";
import { Button, EmptyState, Spinner, Tabs } from "@/components/ui";
import { PageBody } from "@/components/Shell";
import { Icon } from "@/components/Icon";
import { isRestricted } from "@/lib/agentPermissions";
import { Chat } from "./agent/Chat";

const ConfigTab = lazy(() => import("./agent/ConfigTab").then((m) => ({ default: m.ConfigTab })));
const SkillsTab = lazy(() => import("./agent/SkillsTab").then((m) => ({ default: m.SkillsTab })));
const KnowledgeTab = lazy(() => import("./agent/KnowledgeTab").then((m) => ({ default: m.KnowledgeTab })));
const LogsTab = lazy(() => import("./agent/LogsTab").then((m) => ({ default: m.LogsTab })));
const PermissionsTab = lazy(() => import("./agent/PermissionsTab").then((m) => ({ default: m.PermissionsTab })));
type Tab = "config" | "skills" | "permissions" | "knowledge" | "logs";
const TABS: { id: Tab; label: string; icon: string; Body: ComponentType<{ agent: Agent }> }[] = [
  { id: "config", label: "About", icon: "settings", Body: ConfigTab },
  { id: "skills", label: "Abilities", icon: "bolt", Body: SkillsTab },
  { id: "permissions", label: "Permissions", icon: "shield", Body: PermissionsTab },
  { id: "knowledge", label: "Knowledge", icon: "book", Body: KnowledgeTab },
  { id: "logs", label: "Activity", icon: "activity", Body: LogsTab },
];

export function AgentDetailView() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const agent = useGaps((s) => s.findAgent(id)?.agent);
  const gap = useGaps((s) => s.findAgent(id)?.gap);
  const updateAgent = useGaps((s) => s.updateAgent);
  const requestedTab = TABS.find((item) => item.id === params.get("tab"))?.id;
  const [customize, setCustomize] = useState(!!requestedTab);
  const [tab, setTab] = useState<Tab>(requestedTab ?? "config");
  if (!agent || !gap)
    return (
      <PageBody>
        <EmptyState
          icon="agents"
          title="Assistant not found"
          action={<Button onClick={() => navigate("/agents")}>Back to chats</Button>}
        />
      </PageBody>
    );
  const restricted = isRestricted(agent);
  const tabs = TABS.filter((item) =>
    restricted ? item.id !== "skills" && item.id !== "knowledge" : item.id !== "permissions",
  );
  const selected = tabs.find((item) => item.id === tab) ?? tabs[0];
  const Body = selected.Body;
  const groupPath = `/agents/pack/${gap.id}`;
  const fromGroup =
    typeof state?.fromGroup === "string" &&
    (state.fromGroup === groupPath || state.fromGroup.startsWith(`${groupPath}?chat=`))
      ? state.fromGroup
      : null;
  return (
    <div className="flex h-screen flex-col">
      <div className="border-b border-border bg-bg px-5 lg:px-7" data-tauri-drag-region>
        <div className="flex min-h-[80px] items-center gap-3 py-3">
          <Link
            to={fromGroup ?? "/agents"}
            className="btn-ghost h-9 w-9 px-0"
            aria-label={fromGroup ? "Back to group chat" : "Back to chats"}
            title={fromGroup ? `Back to ${gap.name}` : "Back to chats"}
          >
            <Icon name="chevron" size={18} className="rotate-180" />
          </Link>
          <BotFace name={agent.name} size={38} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-base font-semibold">{agent.name}</h1>
            <p className="mt-0.5 truncate text-sm text-ink-3">{agent.role}</p>
            {fromGroup && (
              <Link to={fromGroup} className="inline-block max-w-full truncate text-xs text-brand hover:underline">
                Back to {gap.name}
              </Link>
            )}
          </div>
          <Button
            variant={customize ? "primary" : "ghost"}
            icon={customize ? "message" : "settings"}
            onClick={() => setCustomize(!customize)}
          >
            {customize ? "Back to chat" : "Customize"}
          </Button>
        </div>
        {customize && <Tabs tabs={tabs} value={selected.id} onChange={setTab} className="-mb-px" />}
      </div>
      <div className={customize ? "hidden" : "min-h-0 flex-1 overflow-hidden"}>
        <Chat
          key={`${agent.id}:${params.get("chat") ?? ""}`}
          agent={agent}
          initialConversationId={params.get("chat") ?? undefined}
        />
      </div>
      {customize && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl space-y-6 px-6 py-6">
            <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface p-4">
              <Link to={`/remote?agent=${agent.id}`} className="btn-outline">
                <Icon name="phone" size={15} />
                Phone access
              </Link>
              <Link to={`/gaps/${gap.id}`} className="btn-ghost">
                Manage pack
              </Link>
              <button
                role="switch"
                aria-label="Run automatically"
                aria-checked={agent.status !== "paused"}
                onClick={() => updateAgent(agent.id, { status: agent.status === "paused" ? "active" : "paused" })}
                className="btn-ghost ml-auto"
              >
                {agent.status === "paused" ? "Automation paused" : "Automation active"}
              </button>
            </div>
            <Suspense fallback={<Spinner label="Loading customization" />}>
              <Body key={`${agent.id}:${selected.id}`} agent={agent} />
            </Suspense>
          </div>
        </div>
      )}
    </div>
  );
}
