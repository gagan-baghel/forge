import { useState, type ComponentType } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import clsx from "clsx";
import { Button, EmptyState, Modal } from "@/components/ui";
import { PageBody, PageHeader } from "@/components/Shell";
import { usePublished } from "@/stores/published";
import { Icon } from "@/components/Icon";
import { useGaps } from "@/stores/gaps";
import type { Gap } from "@/types/domain";
import { AgentsSection } from "./sections/Agents";
import { IdentitySection } from "./sections/Identity";
import { McpSection } from "./sections/Mcp";
import { EnvironmentSection } from "./sections/Environment";
import { AdvancedSection } from "./sections/Advanced";
import { PackKnowledge } from "../agent/KnowledgeTab";
import { useExportGap } from "./useExportGap";
import { chatPath } from "@/lib/destinations";
import { encodeShareCode } from "@/lib/gapfile";

type Section = "identity" | "agents" | "knowledge" | "mcp" | "environment" | "advanced";
/** Adding a section is one entry here plus its component in ./sections. */
const SECTIONS: {
  id: Section;
  label: string;
  icon: string;
  Body: ComponentType<{ gap: Gap }>;
  count?: (g: Gap) => number;
}[] = [
  { id: "agents", label: "Agents", icon: "agents", Body: AgentsSection, count: (g) => g.agents.length },
  {
    id: "knowledge",
    label: "Knowledge",
    icon: "book",
    Body: PackKnowledge,
    count: (g) => g.knowledge?.length ?? 0,
  },
  { id: "identity", label: "Details", icon: "edit", Body: IdentitySection },
  { id: "mcp", label: "MCP servers", icon: "plug", Body: McpSection, count: (g) => g.mcpServers?.length ?? 0 },
  { id: "environment", label: "Environment", icon: "terminal", Body: EnvironmentSection },
  { id: "advanced", label: "Advanced", icon: "settings", Body: AdvancedSection },
];

/**
 * The pack page — the one place a pack is viewed and edited. Everything a
 * `.gap` file carries lives here: the agents inside, details, MCP servers,
 * environment, sharing, and a raw JSON escape hatch.
 */
export function GapEditorView() {
  const exportGap = useExportGap();
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const gap = useGaps((s) => s.findGap(id));
  // `?section=knowledge` opens a section directly (links from an agent's Knowledge tab).
  const [params, setParams] = useSearchParams();
  const section: Section = SECTIONS.find((s) => s.id === params.get("section"))?.id ?? "agents";
  const setSection = (next: Section) => setParams({ section: next }, { replace: true });
  const publish = usePublished((s) => s.publish);
  const unpublish = usePublished((s) => s.unpublish);
  const published = usePublished((s) => (gap ? s.isPublished(gap.slug) : false));
  const [share, setShare] = useState(false);
  const [copyState, setCopyState] = useState("");

  if (!gap) {
    return (
      <PageBody>
        <EmptyState
          icon="grid"
          title="Pack not found"
          action={<Button onClick={() => navigate("/gaps")}>Back to packs</Button>}
        />
      </PageBody>
    );
  }

  const Body = SECTIONS.find((s) => s.id === section)!.Body;

  return (
    <div className="pack-editor-shell flex h-screen flex-col">
      <PageHeader
        back={{ to: "/gaps", label: "Packs" }}
        title={gap.name}
        subtitle={gap.description || undefined}
        actions={
          <>
            <Button
              icon="upload"
              onClick={() => {
                setCopyState("");
                setShare(true);
              }}
            >
              Sharing
            </Button>
            {gap.agents.length > 0 && (
              <Link className="btn-primary" to={chatPath(gap)}>
                <Icon name="message" size={15} /> Open chat
              </Link>
            )}
          </>
        }
      />

      <div className="pack-editor flex min-h-0 flex-1 flex-col overflow-hidden">
        <nav
          aria-label="Pack settings"
          className="pack-editor-nav flex shrink-0 gap-1 overflow-auto border-b border-border bg-surface/50 p-3"
        >
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              onClick={() => setSection(s.id)}
              aria-current={section === s.id ? "page" : undefined}
              className={clsx(
                "flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-sm transition-colors",
                section === s.id ? "bg-brand/10 font-medium text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink",
              )}
            >
              <Icon name={s.icon} size={15} className={section === s.id ? "text-brand" : "text-ink-3"} />
              {s.label}
              {s.count && (s.id === "agents" || s.count(gap) > 0) && (
                <span className="ml-auto font-mono text-[10px] text-ink-3">{s.count(gap)}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-2xl space-y-6 px-5 py-6 lg:px-8">
            <Body gap={gap} />
          </div>
        </div>
      </div>
      {share && (
        <Modal open onClose={() => setShare(false)} title="Share this pack">
          <p className="mb-4 text-sm text-ink-2">Export a file or copy a share code to give someone this pack.</p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              icon="download"
              onClick={() => {
                setShare(false);
                void exportGap(gap);
              }}
            >
              Export pack
            </Button>
            <Button
              icon="copy"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(encodeShareCode(gap));
                  setCopyState("Share code copied.");
                } catch {
                  setCopyState("Couldn’t copy the code. You can export the pack instead.");
                }
              }}
            >
              Copy share code
            </Button>
          </div>
          {copyState && (
            <p role="status" className="mt-2 text-sm text-ink-2">
              {copyState}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="text-sm text-ink-2">
              {published ? "Listed in Explore on this device." : "Add this pack to Explore on this device."}
            </p>
            <Button onClick={() => (published ? unpublish(gap.slug) : publish(gap))}>
              {published ? "Remove listing" : "List in Explore"}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
