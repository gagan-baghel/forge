import { useEffect, useState } from "react";
import { useNow } from "@/hooks/useNow";
import type { Channel } from "@/types/domain";
import { Button } from "@/components/ui";
import { Icon } from "@/components/Icon";
import { useDialog } from "@/hooks/useDialog";
import { useChannelRuntime, channelKey } from "@/stores/channelRuntime";
import { cancelPairing, removeOwner, startPairing } from "@/lib/channelRuntime";
import { relativeTime } from "@/lib/format";

/** Paired phones, and pairing a new one. */
export function Owners({
  host,
  channel,
  running,
  bot,
}: {
  host: { id: string };
  channel: Channel;
  running: boolean;
  bot: string;
}) {
  const key = channelKey(host.id, channel.id);
  const pairing = useChannelRuntime((s) => s.pairing[key]);
  const { confirm } = useDialog();
  const owners = channel.owners ?? [];
  const [copy, setCopy] = useState<{ code: string; success: boolean }>();
  // Count the code down while one is showing; drop it when it expires.
  const now = useNow(1000, !!pairing);
  const expired = !!pairing && pairing.expiresAt < now;
  useEffect(() => {
    if (expired) cancelPairing(host, channel);
  }, [expired, host, channel]);

  const unpair = async (id: string, name: string) => {
    const ok = await confirm({
      title: `Unpair ${name}?`,
      body: "Their messages stop reaching this bot. They can pair again with a new code.",
      confirmLabel: "Unpair",
    });
    if (ok) removeOwner(host.id, channel, id);
  };

  const left = pairing ? Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000)) : 0;
  const pairTarget = channel.kind === "telegram" ? (bot ? `@${bot}` : "your bot") : "the Discord channel";

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="label">Paired phones</span>
        {!pairing && (
          <Button
            variant="ghost"
            icon="plus"
            className="h-7 px-2"
            disabled={!running}
            onClick={() => startPairing(host, channel)}
          >
            Pair a phone
          </Button>
        )}
      </div>

      {pairing && (
        <div className="rounded-lg border border-brand/30 bg-brand/5 p-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 text-[13px] text-ink-2">
              From your phone, send this to <strong className="font-medium text-ink">{pairTarget}</strong>:
            </div>
            <button className="text-xs text-ink-3 hover:text-ink" onClick={() => cancelPairing(host, channel)}>
              Cancel
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <code className="select-all font-mono text-xl font-semibold text-ink">/pair {pairing.code}</code>
              <p className="mt-1 text-xs text-ink-3">
                Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
              </p>
            </div>
            <Button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(`/pair ${pairing.code}`);
                  setCopy({ code: pairing.code, success: true });
                } catch {
                  setCopy({ code: pairing.code, success: false });
                }
              }}
            >
              {copy?.code === pairing.code && copy.success ? "Copied" : "Copy pairing command"}
            </Button>
          </div>
          {copy?.code === pairing.code && !copy.success && (
            <p role="status" className="mt-2 text-xs text-ink-2">
              Select the command above to copy it manually.
            </p>
          )}
        </div>
      )}

      {owners.length === 0 && !pairing ? (
        <p className="text-xs text-ink-3">
          {running
            ? "No phone paired yet — nobody can use this bot until you pair one."
            : "Start the bot, then pair your phone."}
        </p>
      ) : (
        owners.length > 0 && (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {owners.map((o) => (
              <li key={o.id} className="flex items-center gap-3 px-3 py-2">
                <Icon name="phone" size={14} className="text-ink-3" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px]">{o.name}</div>
                  <div className="text-xs text-ink-3">Paired {relativeTime(o.pairedAt)}</div>
                </div>
                <button className="text-xs text-ink-3 hover:text-danger" onClick={() => void unpair(o.id, o.name)}>
                  Unpair
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}
