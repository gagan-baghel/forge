import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import clsx from "clsx";
import { PageBody, PageHeader } from "@/components/Shell";
import { Button, Card, CardHeader, EmptyState, Field, Modal, Toggle } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { ChannelCard, type ChannelKind } from "@/components/remote/ChannelCard";
import { useGaps } from "@/stores/gaps";
import { useSettings } from "@/stores/settings";
import { useChannelRuntime, channelKey, type RemoteActivity } from "@/stores/channelRuntime";
import { answerApproval, hostChannels, isPack, syncKeepAwake, type Host } from "@/lib/channelRuntime";
import { invoke, isDesktop } from "@/lib/platform";
import { relativeTime } from "@/lib/format";

/**
 * The phone side of Forge in one place: which packs and agents are reachable,
 * who is paired, what is waiting for approval, and what happened. Packs and
 * agents each get their own section; every bot is one row that opens on tap.
 */
export function RemoteView() {
  const gaps = useGaps((s) => s.gaps);
  const approvals = useChannelRuntime((s) => s.approvals);
  const activity = useChannelRuntime((s) => s.activity);
  const keepAwake = useSettings((s) => s.keepAwake);
  const setKeepAwake = useSettings((s) => s.setKeepAwake);
  const [params, setParams] = useSearchParams();
  // An agent page links here with ?agent=<id> (a pack with ?pack=<id>): open its phone setup.
  const preselect = params.get("agent") ?? params.get("pack") ?? "";
  // Arriving with ?agent= opens the dialog; closing it clears the param.
  const [opened, setConnectOpen] = useState(false);
  const connectOpen = opened || !!preselect;
  const closeConnect = () => {
    setConnectOpen(false);
    if (preselect) setParams({}, { replace: true });
  };

  const agents = useMemo(() => gaps.flatMap((g) => g.agents), [gaps]);
  const hosts = useMemo<Host[]>(() => [...gaps, ...agents], [gaps, agents]);
  const connections = useMemo(
    () =>
      hosts.flatMap((h) =>
        hostChannels(h)
          .filter((c) => (c.kind === "telegram" || c.kind === "discord") && c.token)
          .map((c) => ({ host: h, kind: c.kind as ChannelKind, key: channelKey(h.id, c.id), channel: c })),
      ),
    [hosts],
  );
  const packBots = connections.filter((c) => isPack(c.host));
  const agentBots = connections.filter((c) => !isPack(c.host));
  const agentName = (key: string) => hosts.find((h) => key.startsWith(`${h.id}__`))?.name ?? "Bot";

  return (
    <div>
      <PageHeader
        title="Phone access"
        subtitle="Chat with your assistants on Telegram or Discord."
        actions={
          <Button variant="primary" icon="plus" onClick={() => setConnectOpen(true)} disabled={gaps.length === 0}>
            Connect
          </Button>
        }
      />
      <PageBody className="space-y-6">
        {approvals.length > 0 && (
          <Card className="border-warn/30">
            <CardHeader title="Waiting for approval" hint="Answered here or on the phone — whichever comes first." />
            <ul className="divide-y divide-border">
              {approvals.map((a) => (
                <li key={a.id} className="flex flex-wrap items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium">{a.title}</div>
                    <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-xs text-ink-2">
                      {a.body}
                    </pre>
                    <div className="mt-1 text-[11px] text-ink-3">
                      {agentName(a.key)} · {relativeTime(a.createdAt)}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="ghost" onClick={() => answerApproval(a.id, "no")}>
                      Deny
                    </Button>
                    {!a.fresh && <Button onClick={() => answerApproval(a.id, "trust")}>Allow 15 min</Button>}
                    <Button variant="primary" onClick={() => answerApproval(a.id, "ok")}>
                      Approve
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <div className="mx-auto grid max-w-3xl gap-4">
          <div className="space-y-4">
            {connections.length === 0 ? (
              <Card>
                <EmptyState
                  icon="phone"
                  title="Chat from your phone"
                  body="Connect an assistant or team, then pair your phone to start chatting."
                />
              </Card>
            ) : (
              <>
                <BotSection title="Teams" hint="One connection for the whole team." bots={packBots} />
                <BotSection title="Assistants" hint="One connection for each assistant." bots={agentBots} />
              </>
            )}
          </div>

          <details className="rounded-xl border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium">Computer settings and activity</summary>
            <div className="mt-4 space-y-4">
              <Card>
                <CardHeader title="This Mac" hint="What remote work needs from the computer." />
                <div className="space-y-4">
                  <Toggle
                    checked={keepAwake}
                    onChange={(on) => {
                      setKeepAwake(on);
                      setTimeout(syncKeepAwake);
                    }}
                    label="Keep awake while remote control is live"
                    description="A sleeping Mac can't answer. Closing the window keeps Forge running; ⌘Q quits."
                  />
                  <Permissions />
                </div>
              </Card>

              <Card className="p-0">
                <div className="px-5 pt-5">
                  <CardHeader title="Activity" hint="Messages, approvals and security events this session." />
                </div>
                {activity.length === 0 ? (
                  <p className="px-5 pb-5 text-xs text-ink-3">Nothing yet.</p>
                ) : (
                  <ul className="max-h-[420px] overflow-y-auto border-t border-border">
                    {activity.map((e, i) => (
                      <ActivityRow key={`${e.at}-${i}`} entry={e} agent={agentName(e.key)} />
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </details>
        </div>
      </PageBody>

      {connectOpen && <ConnectModal key={preselect} onClose={closeConnect} initialAgentId={preselect} />}
    </div>
  );
}

const KIND_ICON: Record<RemoteActivity["kind"], string> = {
  in: "arrowRight",
  out: "send",
  approval: "lock",
  security: "shield",
  system: "info",
};

function ActivityRow({ entry, agent }: { entry: RemoteActivity; agent: string }) {
  return (
    <li className="flex gap-3 border-b border-border px-5 py-2.5 last:border-0">
      <Icon
        name={KIND_ICON[entry.kind]}
        size={13}
        className={clsx("mt-0.5 shrink-0", entry.kind === "security" ? "text-warn" : "text-ink-3")}
      />
      <div className="min-w-0 flex-1">
        <div className="break-words text-xs text-ink-2">{entry.text}</div>
        <div className="text-[11px] text-ink-3">
          {agent} · {relativeTime(entry.at)}
        </div>
      </div>
    </li>
  );
}

const PANES = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};

function Permissions() {
  const open = (pane: keyof typeof PANES) =>
    void invoke("shell_exec", { command: `open "${PANES[pane]}"` }).catch(() => {});
  return (
    <div className="space-y-2 border-t border-border pt-4">
      <div className="text-xs text-ink-3">To see the screen and click or type, macOS needs to allow Forge once:</div>
      <div className="flex flex-wrap gap-2">
        <Button className="h-7 px-2 text-xs" icon="monitor" disabled={!isDesktop()} onClick={() => open("screen")}>
          Screen Recording
        </Button>
        <Button
          className="h-7 px-2 text-xs"
          icon="command"
          disabled={!isDesktop()}
          onClick={() => open("accessibility")}
        >
          Accessibility
        </Button>
      </div>
    </div>
  );
}

function BotSection({
  title,
  hint,
  bots,
}: {
  title: string;
  hint: string;
  bots: { host: Host; kind: ChannelKind; key: string }[];
}) {
  if (bots.length === 0) return null;
  return (
    <section className="space-y-2">
      <div className="flex items-baseline gap-2 px-1">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        <span className="num text-[11px] text-ink-3">{bots.length}</span>
        <span className="truncate text-xs text-ink-3">{hint}</span>
      </div>
      {bots.map((c) => (
        <ChannelCard key={c.key} host={c.host} kind={c.kind} />
      ))}
    </section>
  );
}

function ConnectModal({
  onClose,
  initialAgentId = "",
}: {
  onClose: () => void;
  /** A pack's or an agent's id to open on. */
  initialAgentId?: string;
}) {
  const gaps = useGaps((s) => s.gaps);
  const hosts: Host[] = [...gaps, ...gaps.flatMap((g) => g.agents)];
  // Keyed on initialAgentId by the parent, so a new preselect starts fresh.
  const [hostId, setHostId] = useState(initialAgentId);
  const [kind, setKind] = useState<ChannelKind>("telegram");
  const [chosen, setChosen] = useState(false);
  const host = hosts.find((item) => item.id === hostId) ?? gaps[0]?.agents[0] ?? gaps[0];

  return (
    <Modal open onClose={onClose} title="Connect to your phone" width={620}>
      {!chosen || !host ? (
        <div className="space-y-4">
          <Field label="Who do you want to chat with?">
            <select className="input" value={host?.id ?? ""} onChange={(event) => setHostId(event.target.value)}>
              {gaps.map((gap) => (
                <optgroup key={gap.id} label={gap.name}>
                  {(gap.agents.length !== 1 || host?.id === gap.id) && (
                    <option value={gap.id}>Everyone in {gap.name}</option>
                  )}
                  {gap.agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </Field>
          <Field label="Which app do you use?">
            <select className="input" value={kind} onChange={(event) => setKind(event.target.value as ChannelKind)}>
              <option value="telegram">Telegram</option>
              <option value="discord">Discord</option>
            </select>
          </Field>
          <div className="flex justify-end">
            <Button variant="primary" disabled={!host} onClick={() => setChosen(true)}>
              Continue
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <ChannelCard key={`${host.id}-${kind}`} host={host} kind={kind} setup />
          <div className="flex justify-between">
            <Button variant="ghost" onClick={() => setChosen(false)}>
              Back
            </Button>
            <Button onClick={onClose}>
              {hostChannels(host).some((channel) => channel.kind === kind && channel.owners?.length)
                ? "Done"
                : "Close setup"}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
