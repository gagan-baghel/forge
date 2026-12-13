import type { Agent, ChatMessage } from "@/types/domain";
import { buildCliBridgeTools, cliResultIsUntrusted, type ClientTool, type ToolContext } from "../tools";
import { buildMcpConfig } from "../mcp";
import { streamClaudeCode } from "../claudeCode";
import { useGaps } from "@/stores/gaps";
import { catchUp } from "./context";
import type { AgentTurnOpts, AgentTurnResult } from "../agentRun";

/**
 * CLI tools withheld from unattended runs: everything that can read, write or
 * execute on the machine, plus the ways around those. Grep and Glob read file
 * contents as surely as Read does, Task can spawn a subagent that holds the
 * tools its parent gave up, and WebFetch is an exfiltration path — denying
 * Read alone just makes the model reach for the next one along.
 */
const CLI_MACHINE_TOOLS = [
  "Bash",
  "Read",
  "Write",
  "Edit",
  "NotebookEdit",
  "Grep",
  "Glob",
  "Task",
  "Agent",
  "WebFetch",
];

export async function runCli(
  runtime: "codex" | "claude-code",
  agent: Agent,
  history: ChatMessage[],
  opts: AgentTurnOpts,
  ctx: ToolContext,
  system: string,
  userText: string,
  extra: ClientTool[],
): Promise<AgentTurnResult> {
  const codex = runtime === "codex";
  const gap = useGaps.getState().findGap(agent.gapId);
  const unattended = !!opts.headless && !opts.channel?.remote;
  const local = buildCliBridgeTools(agent, runtime, opts.headless);
  const defs = local.defs.filter((d): d is import("../claude").ToolDef => "input_schema" in d);
  const executors = local.executors;
  for (const tool of extra) {
    if (Object.prototype.hasOwnProperty.call(executors, tool.def.name)) throw new Error("Duplicate tool name.");
    defs.push(tool.def);
    executors[tool.def.name] = tool.run;
  }
  const webSearch = codex && agent.skills.some((s) => s.enabled && s.kind === "web_search");
  const resume = codex ? "" : (opts.resumeSessionId ?? "");
  const result = await streamClaudeCode(
    {
      model: codex ? "" : agent.model,
      system:
        codex && executors.search_files
          ? system +
            "\nFor local files use the Forge tools. Start with search_files under ~/Desktop, ~/Documents or ~/Downloads as appropriate. Use the returned absolute paths. The CLI working directory is temporary."
          : system,
      prompt: catchUp(history, agent.id, !!resume) + userText,
      resume,
      ...(codex
        ? { provider: "codex" as const, webSearch }
        : {
            mcpConfig: gap ? buildMcpConfig(gap) : undefined,
            env: gap?.env && Object.keys(gap.env).length ? gap.env : undefined,
            disallowedTools: [
              ...new Set([...(unattended ? CLI_MACHINE_TOOLS : []), ...(opts.packChat ? ["Agent", "Task"] : [])]),
            ],
          }),
      bridge:
        codex && !defs.length
          ? undefined
          : { defs, executors, ctx, onTool: opts.onTool, approvals: !codex && !unattended },
    },
    {
      signal: opts.signal,
      onText: opts.onText,
      onTool: (ev) => {
        if (ctx.turn && ev.status !== "running" && cliResultIsUntrusted(ev.name, ev.output)) ctx.turn.untrusted = true;
        opts.onTool?.(ev);
      },
    },
  );
  return {
    text: result.text,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    costUsd: 0,
    sessionId: codex ? undefined : result.sessionId,
    untrusted: ctx.turn?.untrusted,
  };
}
