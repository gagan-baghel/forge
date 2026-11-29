import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isDesktop } from "@/lib/platform";
import { useSettings } from "@/stores/settings";
import type { RuntimeKind } from "@/types/domain";

type Cli = Exclude<RuntimeKind, "api">;
type CliStatus = { available: boolean; signed_in: boolean };
const commands: Record<Cli, string> = { codex: "codex_cli_detect", "claude-code": "claude_code_auth_status" };

export function useChatConnections(runtime: RuntimeKind) {
  const desktop = isDesktop();
  const apiKey = useSettings((s) => s.apiKey);
  const ccToken = useSettings((s) => s.ccToken);
  const [status, setStatus] = useState<Partial<Record<Cli, CliStatus | "unknown">>>({});
  const revision = useRef(0);
  const invalidate = useCallback(() => {
    revision.current++;
  }, []);
  const refresh = useCallback(() => {
    if (!desktop) return;
    const id = ++revision.current;
    for (const runtime of Object.keys(commands) as Cli[]) {
      void invoke<CliStatus>(commands[runtime]).then(
        (result) => {
          if (revision.current === id) setStatus((previous) => ({ ...previous, [runtime]: result ?? "unknown" }));
        },
        () => {
          if (revision.current === id) setStatus((previous) => ({ ...previous, [runtime]: "unknown" }));
        },
      );
    }
  }, [desktop]);
  const needsCliCheck = runtime !== "api" || !apiKey;
  useEffect(() => {
    if (needsCliCheck) refresh();
    return invalidate;
  }, [needsCliCheck, refresh, invalidate]);

  function availability(runtime: RuntimeKind) {
    if (runtime === "api") return apiKey ? "ready" : "key";
    if (!desktop) return "desktop";
    const info = status[runtime];
    if (!info) return "checking";
    if (info === "unknown") return "unknown";
    if (!info.available) return "install";
    return info.signed_in || (runtime === "claude-code" && ccToken) ? "ready" : "signin";
  }

  return { availability, refresh, desktop };
}
