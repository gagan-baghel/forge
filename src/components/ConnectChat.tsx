import { useEffect, useRef, useState } from "react";
import { installClaudeCode } from "@/lib/claudeCode";
import { errorMessage } from "@/lib/runError";
import type { useChatConnections } from "@/hooks/useChatConnections";
import type { RuntimeKind } from "@/types/domain";
import { Button, Field, Modal } from "./ui";

const LABELS: Record<RuntimeKind, string> = {
  codex: "ChatGPT",
  "claude-code": "Claude subscription",
  api: "Anthropic API key",
};
const PROVIDERS: RuntimeKind[] = ["codex", "claude-code", "api"];

export function ConnectChat({
  connections,
  runtime,
  assistant,
  forceSetup,
  apiOnly = false,
  onClose,
  onConnect,
}: {
  connections: ReturnType<typeof useChatConnections>;
  runtime: RuntimeKind;
  assistant?: string;
  forceSetup?: boolean;
  apiOnly?: boolean;
  onClose: () => void;
  onConnect: (runtime: RuntimeKind, key?: string) => void;
}) {
  const [choice, setChoice] = useState<RuntimeKind | null>(
    forceSetup && (connections.desktop || runtime === "api") ? runtime : null,
  );
  const [showAll, setShowAll] = useState(forceSetup ?? false);
  const [key, setKey] = useState("");
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState("");
  const intro = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    intro.current?.focus();
  }, []);
  const { desktop, refresh } = connections;
  useEffect(() => {
    if (!desktop) return;
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [desktop, refresh]);
  const options = connections.desktop && !apiOnly ? PROVIDERS : PROVIDERS.filter((item) => item === "api");
  const recommended = [runtime, ...options].find(
    (item) => options.includes(item) && connections.availability(item) === "ready",
  );
  const checking =
    connections.desktop &&
    !apiOnly &&
    !choice &&
    !showAll &&
    !recommended &&
    PROVIDERS.some((option) => connections.availability(option) === "checking");
  const existingSetup = PROVIDERS.find((option) => connections.availability(option) === "signin");
  const active =
    connections.desktop && !apiOnly
      ? (choice ??
        (showAll || checking ? null : (recommended ?? existingSetup ?? (runtime === "api" ? "codex" : runtime))))
      : "api";
  const status = active ? connections.availability(active) : null;
  const needsKey = active === "api" && (status !== "ready" || (forceSetup && runtime === "api"));
  const reconnectCli = forceSetup && active === runtime && active !== "api";

  async function install() {
    setError("");
    setInstalling(true);
    try {
      const info = await installClaudeCode(() => {});
      if (!info.available) setError("Claude Code wasn't found after installation. Try installing it from Terminal.");
      connections.refresh();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setInstalling(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="Connect to start chatting">
      <p ref={intro} tabIndex={-1} className="mb-4 text-sm text-ink-2 focus-visible:outline-none">
        {assistant ? `Connect ${assistant} to get a reply.` : "Connect once to start chatting."} Your message stays here
        while you set up.
      </p>
      {checking && (
        <p role="status" className="mb-3 text-sm text-ink-2">
          Checking for a connection you can use…
        </p>
      )}
      {showAll && options.length > 1 && (
        <div className="mb-4 space-y-2" aria-label="Connection options">
          {options.map((item) => {
            const availability = connections.availability(item);
            return (
              <button
                key={item}
                type="button"
                disabled={installing}
                aria-pressed={active === item}
                onClick={() => {
                  setChoice(item);
                  setError("");
                }}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-bg px-4 py-3 text-left text-sm aria-pressed:border-brand hover:bg-surface-2"
              >
                <span>{LABELS[item]}</span>
                <span className="text-xs text-ink-3">
                  {availability === "ready"
                    ? item === "api"
                      ? "Key saved"
                      : "Ready to use"
                    : availability === "checking"
                      ? "Checking…"
                      : availability === "install"
                        ? "Needs installation"
                        : item === "api"
                          ? "Usage billed"
                          : "Setup needed"}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {active && (
        <div className="space-y-3 rounded-xl border border-border bg-bg p-4">
          <p className="text-sm font-semibold">{LABELS[active]}</p>
          <p className="text-sm text-ink-2">
            {active === "codex"
              ? "Uses your ChatGPT Codex allowance."
              : active === "claude-code"
                ? "Uses your Claude Code connection and its usage limits."
                : "Anthropic bills for replies sent with this key."}
          </p>
          {needsKey ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (key.trim()) onConnect("api", key.trim());
              }}
            >
              <Field label="Anthropic API key" hint="Stored on this device.">
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  value={key}
                  placeholder="sk-ant-…"
                  onChange={(event) => setKey(event.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" disabled={!key.trim()}>
                Save and return to chat
              </Button>
            </form>
          ) : status === "ready" && !reconnectCli ? (
            <Button variant="primary" onClick={() => onConnect(active)}>
              Use {LABELS[active]}
            </Button>
          ) : status === "checking" ? (
            <p role="status" className="text-sm text-ink-3">
              Checking this connection…
            </p>
          ) : (
            <>
              <p className="text-sm text-ink-2">
                {status === "unknown" ? (
                  "Forge couldn’t check this connection. Check that the tool is installed and you’re signed in."
                ) : status === "install" && active === "claude-code" ? (
                  "Install Claude Code, then sign in to Claude in Terminal."
                ) : active === "codex" ? (
                  <>
                    {status === "install" && "Install Codex CLI, then "}run <code>codex login</code> in Terminal and
                    choose ChatGPT.
                  </>
                ) : (
                  <>
                    Run <code>claude auth login</code> in Terminal and sign in.
                  </>
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                {status === "install" && active === "claude-code" && (
                  <Button variant="primary" onClick={() => void install()} disabled={installing}>
                    {installing ? "Installing…" : "Install Claude Code"}
                  </Button>
                )}
                <Button onClick={connections.refresh} disabled={installing}>
                  Check again
                </Button>
                {status === "ready" && active && (
                  <Button variant="primary" onClick={() => onConnect(active)}>
                    Return to chat
                  </Button>
                )}
              </div>
              {error && (
                <p role="alert" className="text-sm text-danger">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {!showAll && options.length > 1 && (
        <Button variant="ghost" className="mt-3" onClick={() => setShowAll(true)}>
          Other connection options
        </Button>
      )}
    </Modal>
  );
}
