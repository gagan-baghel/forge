import { useState } from "react";
import { Link } from "react-router-dom";
import { PageBody, PageHeader } from "@/components/Shell";
import { TABS } from "@/components/navTabs";
import { Button, Card, EmptyState, Field } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { useMemory } from "@/stores/memory";
import { useGaps } from "@/stores/gaps";
import { useDialog } from "@/hooks/useDialog";
import { AddMemoryButton } from "@/components/AddKnowledge";

export function MemoryView() {
  const { confirm } = useDialog();
  const notes = useMemory((state) => state.notes);
  const { remove, approve, reject } = useMemory.getState();
  const gaps = useGaps((state) => state.gaps);
  const [query, setQuery] = useState("");
  const [audience, setAudience] = useState("");
  const audiences = new Map<string, { label: string; path?: string }>(
    gaps.flatMap((gap) => [
      [`team:${gap.id}`, { label: `Everyone in ${gap.name}`, path: `/gaps/${gap.id}?section=knowledge` }] as const,
      ...gap.agents.map(
        (agent) =>
          [
            `assistant:${agent.id}`,
            { label: `${agent.name} only`, path: `/agents/${agent.id}?tab=knowledge` },
          ] as const,
      ),
    ]),
  );
  const rows = notes.map((note) => {
    const key = note.agentId ? `assistant:${note.agentId}` : `team:${note.gapId}`;
    return { note, key, owner: audiences.get(key) ?? { label: "Assistant or team removed" } };
  });
  const options = [...new Map(rows.map(({ key, owner }) => [key, owner])).entries()];
  const selected = options.find(([key]) => key === audience);
  const bulkOwner = selected ?? (options.length === 1 ? options[0] : undefined);
  const term = query.trim().toLowerCase();
  const visible = rows.filter(
    ({ note, key, owner }) =>
      (!selected || key === audience) && `${note.text} ${owner.label}`.toLowerCase().includes(term),
  );
  const pending = visible.filter(({ note }) => note.status === "pending");
  const saved = visible.filter(({ note }) => note.status !== "pending");

  const forget = async (ids: string[]) => {
    if (
      await confirm({
        title: ids.length === 1 ? "Forget this memory?" : `Forget these ${ids.length} memories?`,
        body: "They will be removed from this device.",
        confirmLabel: "Forget",
      })
    ) {
      for (const id of ids) remove(id);
    }
  };

  return (
    <div>
      <PageHeader
        title="Knowledge"
        tabs={TABS.knowledge}
        subtitle="Notes your assistants can use in future chats."
        actions={<AddMemoryButton />}
      />
      <PageBody className="max-w-3xl space-y-5">
        {!rows.length ? (
          <EmptyState
            icon="memory"
            title="Nothing remembered yet"
            body="Save a preference, decision, or detail for one assistant or a team."
          />
        ) : (
          <>
            <div className="grid items-end gap-3 sm:grid-cols-2">
              <div className="relative">
                <Icon
                  name="search"
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
                />
                <input
                  className="input pl-9"
                  placeholder="Search memories"
                  aria-label="Search memories"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              {options.length > 1 && (
                <Field label="Who can use it?">
                  <select
                    className="input"
                    value={selected ? audience : ""}
                    onChange={(event) => setAudience(event.target.value)}
                  >
                    <option value="">All assistants and teams</option>
                    {options.map(([key, owner]) => (
                      <option key={key} value={key}>
                        {owner.label}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            {pending.length > 0 && (
              <section aria-label="Memories to review">
                <h2 className="mb-2 text-sm font-semibold">Waiting for your OK</h2>
                <Card className="p-0">
                  <ul className="divide-y divide-border">
                    {pending.map(({ note, owner }) => (
                      <li key={note.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1 basis-44">
                          <p className="whitespace-pre-wrap break-words text-sm">{note.text}</p>
                          <p className="mt-1 text-xs text-ink-3">
                            {owner.label}
                            {note.proposedBy ? ` · Suggested by ${note.proposedBy}` : ""}
                          </p>
                        </div>
                        <div className="ml-auto flex gap-2">
                          <Button variant="ghost" onClick={() => reject(note.id)}>
                            Discard
                          </Button>
                          <Button variant="primary" onClick={() => approve(note.id)}>
                            Keep
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </Card>
              </section>
            )}
            {saved.length > 0 && (
              <section aria-label="Saved memories">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Saved memories</h2>
                  {bulkOwner && (
                    <Button
                      variant="ghost"
                      onClick={() =>
                        void forget(
                          rows
                            .filter((item) => item.key === bulkOwner[0] && item.note.status !== "pending")
                            .map(({ note }) => note.id),
                        )
                      }
                    >
                      Forget all saved here
                    </Button>
                  )}
                </div>
                <Card className="p-0">
                  <ul className="divide-y divide-border">
                    {saved.map(({ note, owner }) => (
                      <li key={note.id} className="flex flex-wrap items-start gap-3 px-4 py-3">
                        <div className="min-w-0 flex-1 basis-44">
                          <p className="whitespace-pre-wrap break-words text-sm">{note.text}</p>
                          {owner.path ? (
                            <Link
                              to={owner.path}
                              className="mt-1 inline-block text-xs text-ink-3 hover:text-brand hover:underline"
                            >
                              {owner.label}
                            </Link>
                          ) : (
                            <p className="mt-1 text-xs text-ink-3">{owner.label}</p>
                          )}
                        </div>
                        <Button variant="ghost" className="ml-auto" onClick={() => void forget([note.id])}>
                          Forget
                        </Button>
                      </li>
                    ))}
                  </ul>
                </Card>
              </section>
            )}
            {!visible.length && (
              <EmptyState
                icon="search"
                title="No matching memories"
                body="Try another word or choose a different audience."
              />
            )}
          </>
        )}
      </PageBody>
    </div>
  );
}
