import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageBody, PageHeader } from "@/components/Shell";
import { Avatar, Button, Card, EmptyState, Field, Modal } from "@/components/ui";
import { BotFace, BotStack } from "@/components/BotFace";
import { Icon } from "@/components/Icon";
import { useGaps } from "@/stores/gaps";
import type { Gap } from "@/types/domain";
import { parseGapFile, decodeShareCode } from "@/lib/gapfile";
import { chatPath } from "@/lib/destinations";
import { useDialog } from "@/hooks/useDialog";
import { errorMessage } from "@/lib/runError";

export function GapsView() {
  const { notify } = useDialog();
  const gaps = useGaps((s) => s.gaps);
  const importGap = useGaps((s) => s.importGap);
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"import" | "create" | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);

  const close = () => {
    setMode(null);
    setCode("");
    setError("");
  };
  const install = (input: Gap) => {
    const gap = importGap(input);
    const count = gap.mcpServers?.length ?? 0;
    close();
    navigate(`/gaps/${gap.id}`);
    if (count)
      notify(
        "Review before enabling",
        "This pack includes tools that can run commands on your computer. They’re switched off until you review them in pack settings.",
      );
  };
  const onImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setError("");
    setImporting(true);
    try {
      install(parseGapFile(await file.text()));
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setImporting(false);
    }
  };
  const openBuilder = (path: string) => {
    close();
    navigate(path);
  };

  return (
    <div>
      <PageHeader
        title="Manage packs"
        subtitle="Manage your assistants, teams, and shared resources."
        actions={
          <>
            <Button icon="upload" onClick={() => setMode("import")}>
              Import
            </Button>
            <Button icon="plus" variant="primary" onClick={() => setMode("create")}>
              New pack
            </Button>
          </>
        }
      />
      <PageBody>
        {gaps.length === 0 ? (
          <Card>
            <EmptyState
              icon="grid"
              title="No packs yet"
              body="Create a team or find one ready to chat in Explore."
              action={
                <Link to="/marketplace" className="btn-primary">
                  Explore assistants
                </Link>
              }
            />
          </Card>
        ) : (
          <div className="pack-grid grid gap-4">
            {gaps.map((gap) => (
              <article key={gap.id} className="card flex min-w-0 flex-col p-4 sm:p-5">
                <div className="portrait-stage mb-4 flex min-h-[72px] items-center justify-center rounded-xl px-2 py-3">
                  {gap.agents.length > 1 ? (
                    <BotStack agents={gap.agents} size={38} />
                  ) : gap.agents[0] ? (
                    <BotFace name={gap.agents[0].name} size={46} />
                  ) : (
                    <Avatar name={gap.name} size={40} />
                  )}
                </div>
                <h2 className="break-words text-base font-semibold">{gap.name}</h2>
                <p className="mt-1 text-xs text-ink-3">
                  {gap.agents.length > 1
                    ? `Group chat · ${gap.agents.length} teammates`
                    : (gap.agents[0]?.name ?? "No assistants yet")}
                </p>
                {gap.description && (
                  <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-ink-2" title={gap.description}>
                    {gap.description}
                  </p>
                )}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4">
                  <Link to={`/gaps/${gap.id}`} className="btn-outline" aria-label={`Manage ${gap.name}`}>
                    <Icon name="settings" size={15} /> Manage
                  </Link>
                  {gap.agents.length > 0 && (
                    <Link to={chatPath(gap)} className="btn-ghost text-brand" aria-label={`Chat with ${gap.name}`}>
                      <Icon name="message" size={15} /> Chat
                    </Link>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </PageBody>
      {mode === "import" && (
        <Modal
          open
          onClose={() => {
            if (!importing) close();
          }}
          title="Import a pack"
        >
          <input ref={fileRef} type="file" accept=".gap,.json" hidden onChange={onImport} />
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4">
              <p className="text-sm text-ink-2">Have a Forge pack file?</p>
              <Button icon="upload" onClick={() => fileRef.current?.click()} disabled={importing}>
                {importing ? "Importing…" : "Choose file"}
              </Button>
            </div>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (!code.trim() || importing) return;
                try {
                  install(decodeShareCode(code.trim()));
                } catch (error) {
                  setError(errorMessage(error));
                }
              }}
            >
              <Field label="Or paste a Forge share code">
                <textarea
                  className="input min-h-24 resize-y"
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value);
                    setError("");
                  }}
                />
              </Field>
              {error && (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              )}
              <Button variant="primary" type="submit" disabled={!code.trim() || importing}>
                Import code
              </Button>
            </form>
          </div>
        </Modal>
      )}
      {mode === "create" && (
        <Modal open onClose={close} title="Create a pack">
          <div className="grid gap-3">
            <Button variant="primary" icon="plus" onClick={() => openBuilder("/workshop")}>
              Build a pack
            </Button>
            <Button icon="spark" onClick={() => openBuilder("/architect")}>
              Describe what you need
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
