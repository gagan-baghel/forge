import { useState } from "react";
import { Link } from "react-router-dom";
import { PageBody, PageHeader } from "@/components/Shell";
import { TABS } from "@/components/navTabs";
import { Card, EmptyState, Modal } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { AddDocumentButton } from "@/components/AddKnowledge";
import { useGaps } from "@/stores/gaps";
import type { KnowledgeDoc } from "@/types/domain";

type DocumentRow = { key: string; doc: KnowledgeDoc; audience: string; team: string; manage: string };

export function KnowledgeView() {
  const gaps = useGaps((s) => s.gaps);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string>();
  const documents: DocumentRow[] = gaps.flatMap((gap) => [
    ...(gap.knowledge ?? []).map((doc) => ({
      key: `team:${gap.id}:${doc.id}`,
      doc,
      audience: gap.agents.length === 1 ? gap.agents[0].name : `Everyone in ${gap.name}`,
      team: gap.name,
      manage: `/gaps/${gap.id}?section=knowledge`,
    })),
    ...gap.agents.flatMap((agent) =>
      agent.knowledge.map((doc) => ({
        key: `assistant:${agent.id}:${doc.id}`,
        doc,
        audience: `${agent.name} only`,
        team: gap.name,
        manage: `/agents/${agent.id}?tab=knowledge`,
      })),
    ),
  ]);
  const query = search.trim().toLowerCase();
  const matches = documents
    .filter(({ doc, audience, team }) =>
      [doc.title, audience, team].some((value) => value.toLowerCase().includes(query)),
    )
    .sort((a, b) => b.doc.addedAt - a.doc.addedAt || a.doc.title.localeCompare(b.doc.title));
  const preview = documents.find((item) => item.key === selected);

  return (
    <div>
      <PageHeader
        title="Knowledge"
        tabs={TABS.knowledge}
        subtitle="Documents your assistants can use in chat."
        actions={<AddDocumentButton />}
      />
      <PageBody className="max-w-3xl space-y-4">
        {documents.length === 0 ? (
          <EmptyState
            icon="book"
            title="No documents yet"
            body="Add a PDF, notes, or a reference your assistant should know about."
          />
        ) : (
          <>
            <div className="relative max-w-sm">
              <Icon
                name="search"
                size={15}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
              />
              <input
                aria-label="Search documents"
                placeholder="Search documents"
                className="input pl-9"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            {matches.length ? (
              <Card className="p-0">
                <ul className="divide-y divide-border">
                  {matches.map((item) => (
                    <li key={item.key}>
                      <button
                        className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-surface-2/50 focus-visible:bg-surface-2"
                        onClick={() => setSelected(item.key)}
                      >
                        <Icon name="book" size={17} className="shrink-0 text-brand" />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words text-sm font-medium text-ink">{item.doc.title}</span>
                          <span className="mt-0.5 block text-xs text-ink-3">{item.audience}</span>
                        </span>
                        <Icon name="chevron" size={14} className="shrink-0 text-ink-3" />
                      </button>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : (
              <EmptyState icon="search" title="No matching documents" body="Try a document, assistant, or team name." />
            )}
          </>
        )}
      </PageBody>
      {preview && (
        <Modal open title={preview.doc.title} onClose={() => setSelected(undefined)} width={700}>
          <p className="mb-4 text-xs text-ink-3">Who can use it? {preview.audience}</p>
          <div className="whitespace-pre-wrap break-words rounded-lg bg-bg p-4 text-sm leading-relaxed text-ink-2">
            {preview.doc.content || "This document has no text to preview."}
          </div>
          <Link to={preview.manage} className="btn-ghost mt-3">
            Manage documents
          </Link>
        </Modal>
      )}
    </div>
  );
}
