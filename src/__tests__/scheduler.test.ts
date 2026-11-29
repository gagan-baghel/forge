import { describe, it, expect, beforeEach, vi } from "vitest";
import { resetStores } from "@/test/reset";
import { useRoutines } from "@/stores/routines";

const runAgentHeadless = vi.hoisted(() =>
  vi.fn(async () => ({ text: "ok", inputTokens: 0, outputTokens: 0, costUsd: 0 })),
);
vi.mock("@/lib/agentRun", () => ({ runAgentHeadless }));
vi.mock("@/lib/runner", () => ({ recordRun: (_a: unknown, _k: unknown, fn: () => Promise<unknown>) => fn() }));

import { tick, resetScheduler, runRoutineNow } from "@/lib/scheduler";
import { useGaps } from "@/stores/gaps";

const at = (h: number, m: number) => new Date(2026, 5, 20, h, m, 10);

beforeEach(() => {
  resetStores();
  resetScheduler();
  runAgentHeadless.mockClear();
  const gap = useGaps.getState().createGap({ name: "G", description: "" });
  const agent = useGaps.getState().addAgent(gap.id, { name: "A", role: "r" });
  useRoutines
    .getState()
    .add({ name: "R", agentId: agent.id, agentName: "A", cron: "0 9 * * *", prompt: "p", enabled: true });
});

describe("scheduler tick", () => {
  it("catches a minute that a throttled timer skipped", async () => {
    tick(at(8, 59));
    tick(at(9, 2)); // 9:00 fell between ticks
    await vi.waitFor(() => expect(runAgentHeadless).toHaveBeenCalledTimes(1));
  });

  it("fires once even when ticks land twice in the same minute", async () => {
    tick(at(8, 59));
    tick(at(9, 0));
    tick(new Date(2026, 5, 20, 9, 0, 40));
    await vi.waitFor(() => expect(runAgentHeadless).toHaveBeenCalledTimes(1));
  });

  it("doesn't fire for minutes before the app opened", () => {
    tick(at(9, 3));
    expect(runAgentHeadless).not.toHaveBeenCalled();
  });

  it("marks a missed routine without calling the model when Forge reopens", () => {
    const id = useRoutines.getState().routines[0].id;
    useRoutines.getState().update(id, { nextRunAt: at(9, 0).getTime() });
    tick(at(9, 3));
    expect(runAgentHeadless).not.toHaveBeenCalled();
    const [routine] = useRoutines.getState().routines;
    expect(routine.missedAt).toBe(at(9, 0).getTime());
    expect(routine.nextRunAt).toBeGreaterThan(at(9, 3).getTime());
  });

  it("keeps the reason for a failed routine and clears it after a successful retry", async () => {
    const id = useRoutines.getState().routines[0].id;
    runAgentHeadless.mockRejectedValueOnce(new Error("Network unavailable"));
    await runRoutineNow(id);
    expect(useRoutines.getState().routines[0].lastFailure).toBe("network");
    expect(useRoutines.getState().running[id]).toBeUndefined();
    await runRoutineNow(id);
    expect(useRoutines.getState().routines[0].lastFailure).toBeUndefined();
  });

  it("does not start a second model call while the routine is running", async () => {
    const id = useRoutines.getState().routines[0].id;
    await Promise.all([runRoutineNow(id), runRoutineNow(id)]);
    expect(runAgentHeadless).toHaveBeenCalledTimes(1);
  });

  it("skips a paused agent's routine, but Run now still runs it", async () => {
    const agentId = useRoutines.getState().routines[0].agentId;
    useGaps.getState().updateAgent(agentId, { status: "paused" });
    tick(at(8, 59));
    tick(at(9, 0));
    await new Promise((r) => setTimeout(r, 20));
    expect(runAgentHeadless).not.toHaveBeenCalled();

    await runRoutineNow(useRoutines.getState().routines[0].id);
    expect(runAgentHeadless).toHaveBeenCalledTimes(1);
  });
});
