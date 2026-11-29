/**
 * Routine scheduler. Ticks once a minute while the app is open, fires any due
 * routines through the agent engine, and records each as a run. Local-first:
 * routines run when Forge is running (no cloud cron).
 */

import { cronMatches, nextRun } from "./cron";
import { runAgentHeadless } from "./agentRun";
import { recordRun } from "./runner";
import { discordSend, ownerChannelRef, sendText } from "./channelRuntime";
import { isDesktop } from "./platform";
import type { Agent } from "@/types/domain";
import { useRoutines } from "@/stores/routines";
import { useGaps } from "@/stores/gaps";
import { logger } from "./log";
import { classifyError } from "./runError";

const webhookOf = (channels: Agent["channels"] = []) => channels.find((c) => c.kind === "discord")?.config?.webhook;

/** Deliver routine output to a Discord webhook: the agent's own, else its pack's. */
async function deliverToDiscord(agent: Agent, text: string) {
  if (!isDesktop()) return;
  const discord = webhookOf(agent.channels) ?? webhookOf(useGaps.getState().findGap(agent.gapId)?.channels);
  if (discord) {
    try {
      await discordSend(discord, text);
    } catch (error) {
      logger("schedules").warn("Discord delivery failed", { agentId: agent.id, error });
    }
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Execute one routine end to end and record the run. Shared by the cron
 *  tick and the Schedules view's "Run now" action. */
async function fireRoutine(routineId: string, manual = false): Promise<void> {
  const store = useRoutines.getState();
  const r = store.routines.find((x) => x.id === routineId);
  if (!r || store.running[routineId]) return;
  const found = useGaps.getState().findAgent(r.agentId);
  if (!found) return;
  const { agent } = found;
  // A paused agent does no work on its own; the routine resumes with it.
  // "Run now" is the user asking, so it runs anyway.
  if (agent.status === "paused" && !manual) return;

  store.setRunning(r.id, true);
  store.update(r.id, {
    lastRunAt: Date.now(),
    nextRunAt: nextRun(r.cron, new Date()),
    lastFailure: undefined,
    missedAt: undefined,
  });
  // A paired phone, if the agent has one: approvals go there and so does the result.
  try {
    const owner = ownerChannelRef(agent);
    const result = await recordRun(
      agent,
      "schedule",
      () => runAgentHeadless(agent, r.prompt || `Run routine: ${r.name}`, { channel: owner }),
      { summary: (res) => `⏰ ${r.name}: ${res.text.slice(0, 60)}` },
    );
    await deliverToDiscord(agent, `⏰ ${r.name}\n\n${result.text}`);
    if (owner) await sendText(owner, `⏰ ${r.name}\n\n${result.text || "Done."}`).catch(() => {});
  } catch (error) {
    store.update(r.id, { lastFailure: classifyError(error) });
  } finally {
    store.setRunning(r.id, false);
  }
}

/** Trigger a routine immediately, regardless of its cron schedule. */
export async function runRoutineNow(routineId: string): Promise<void> {
  return fireRoutine(routineId, true);
}

/** How far back a late tick looks for minutes it missed. */
const CATCH_UP_MINUTES = 10;
let lastChecked = 0;

/**
 * Check every minute since the last tick, not just this one: a background
 * window's timers get throttled past a minute, and a routine due in the
 * skipped minute used to never run. Each routine fires at most once per tick,
 * and runs in parallel so one slow routine can't hold the others back.
 */
export function tick(now = new Date()): void {
  const minute = Math.floor(now.getTime() / 60000) * 60000;
  // The first tick after launch checks only now; catch-up covers gaps while open.
  const from = lastChecked ? Math.max(lastChecked + 60000, minute - (CATCH_UP_MINUTES - 1) * 60000) : minute;
  lastChecked = minute;
  if (from > minute) return;

  for (const r of useRoutines.getState().routines) {
    if (!r.enabled || useRoutines.getState().running[r.id]) continue;
    const agent = useGaps.getState().findAgent(r.agentId)?.agent;
    if (!agent || agent.status === "paused") continue;
    if (r.nextRunAt && r.nextRunAt < from) {
      useRoutines.getState().update(r.id, { missedAt: r.nextRunAt, nextRunAt: nextRun(r.cron, now) });
    }
    for (let m = from; m <= minute; m += 60000) {
      // Already ran in or after this minute (Run now, or an earlier tick).
      if (r.lastRunAt && r.lastRunAt >= m) continue;
      if (!cronMatches(r.cron, new Date(m))) continue;
      // fireRoutine stamps lastRunAt before its first await, so a tick that
      // lands mid-run can't start the same routine twice.
      void fireRoutine(r.id);
      break;
    }
  }
}

/** Test hook: forget the last tick. */
export function resetScheduler(): void {
  lastChecked = 0;
}

/** Start the scheduler loop (idempotent). */
export function startScheduler(): () => void {
  if (timer) return () => {};
  // Align the first tick to reduce drift; then run every 30s.
  tick();
  timer = setInterval(() => tick(), 30_000);
  return () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
}
