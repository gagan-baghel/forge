import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgentHeadless, runAgentTurn } from "@/lib/agentRun";
import { setApprover } from "@/lib/approval";
import { exportGap, parseGapFile } from "@/lib/gapfile";
import { recordRun } from "@/lib/runner";
import { marketplaceCatalog } from "@/lib/seed";
import { useGaps } from "@/stores/gaps";
import { useMemory } from "@/stores/memory";
import { useRoutines } from "@/stores/routines";
import { useRuns } from "@/stores/runs";
import { useSettings } from "@/stores/settings";
import { resetStores } from "@/test/reset";
import type { Agent } from "@/types/domain";

const streamClaudeCode = vi.hoisted(() => vi.fn());
vi.mock("@/lib/claudeCode", () => ({ streamClaudeCode }));

const result = { text: "Your three priorities for today.", inputTokens: 20, outputTokens: 8, costUsd: 0 };
let agent: Agent;
const routine = {
  name: "Morning briefing",
  days: "weekdays",
  time: "08:30",
  prompt: "Review my standing commitments.",
};

beforeEach(() => {
  resetStores();
  useSettings.setState({ runtime: "codex" });
  const listing = marketplaceCatalog().find((item) => item.gap.slug === "personal-assistant")!;
  const installed = useGaps.getState().installListing(listing);
  [agent] = installed.agents;
  streamClaudeCode.mockReset().mockResolvedValue(result);
});

afterEach(() => setApprover(null));

describe("Personal Assistant", () => {
  it("keeps review and scheduling when exported as a pack", () => {
    const installed = useGaps.getState().findGap(agent.gapId)!;
    const pack = parseGapFile(exportGap(installed));
    expect(pack.agents).toHaveLength(1);
    expect(pack.agents[0].reviewMemory).toBe(true);
    expect(pack.agents[0].skills.map((skill) => skill.kind)).toEqual(["memory", "schedules"]);
    expect(useRoutines.getState().routines).toHaveLength(0);
  });

  it("uses the Codex connection to propose memory and recalls it only after approval", async () => {
    const note = "Keep mornings clear for focused work.";
    await runAgentTurn(agent, [{ id: "u", role: "user", content: note, createdAt: 0 }], { onText: vi.fn() });
    const [request] = streamClaudeCode.mock.lastCall!;
    expect(request.provider).toBe("codex");
    expect(Object.keys(request.bridge.executors)).toEqual(["remember", "schedule_routine"]);
    const { executors, ctx } = request.bridge;
    await expect(executors.remember({ text: note }, ctx)).resolves.toContain("Queued");
    expect(useMemory.getState().recall(agent.id, "mornings")).toHaveLength(0);
    useMemory.getState().approve(useMemory.getState().pendingFor(agent.id)[0].id);

    await runAgentHeadless(agent, "mornings");
    const [headless] = streamClaudeCode.mock.lastCall!;
    expect(headless.system).toContain(note);
    expect(headless.bridge.defs.map((tool: { name: string }) => tool.name)).toEqual(["remember"]);
  });

  it("validates schedules, asks approval, then saves one routine across retries", async () => {
    await runAgentTurn(agent, [{ id: "u", role: "user", content: "Set a routine", createdAt: 0 }], { onText: vi.fn() });
    const schedule = (input: Record<string, unknown>) => {
      const [{ bridge }] = streamClaudeCode.mock.lastCall!;
      return bridge.executors.schedule_routine(input, bridge.ctx);
    };
    const approval = vi.fn().mockResolvedValueOnce("denied").mockResolvedValue("ok");
    setApprover(approval);

    await expect(schedule({ ...routine, time: "24:00" })).resolves.toMatch(/^Error/);
    expect(approval).not.toHaveBeenCalled();
    await expect(schedule(routine)).resolves.toContain("denied");
    await expect(schedule(routine)).resolves.toContain("denied");
    expect(approval).toHaveBeenCalledTimes(1);
    expect(useRoutines.getState().routines).toHaveLength(0);
    await runAgentTurn(agent, [{ id: "u2", role: "user", content: "Ask me again", createdAt: 1 }], { onText: vi.fn() });
    await expect(schedule(routine)).resolves.toContain("Saved in Schedules");
    await expect(schedule(routine)).resolves.toContain("already exists");
    expect(approval).toHaveBeenCalledTimes(2);
    expect(useRoutines.getState().routines).toEqual([
      expect.objectContaining({
        agentId: agent.id,
        cron: "30 8 * * 1-5",
        enabled: true,
        nextRunAt: expect.any(Number),
      }),
    ]);
  });

  it("keeps a completed briefing available in Activity", async () => {
    await recordRun(agent, "schedule", async () => result);
    expect(useRuns.getState().runs[0]).toMatchObject({
      trigger: "schedule",
      runtime: "codex",
      routineOutput: result.text,
    });
  });
});
