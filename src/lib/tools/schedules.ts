import { useGaps } from "@/stores/gaps";
import { useRoutines } from "@/stores/routines";
import { nextRun } from "../cron";
import { ask, refusal } from "./shared";
import type { ClientTool } from "./types";

const DAYS = {
  daily: "*",
  weekdays: "1-5",
  Sunday: "0",
  Monday: "1",
  Tuesday: "2",
  Wednesday: "3",
  Thursday: "4",
  Friday: "5",
  Saturday: "6",
} as const;

export const scheduleTool: ClientTool = {
  def: {
    name: "schedule_routine",
    description:
      "Create a recurring Forge routine for this assistant after the user approves. Use device-local time. " +
      "Runs while Forge is open and uses the selected connection's allowance. This does not create calendar events.",
    input_schema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short routine name" },
        days: { type: "string", enum: Object.keys(DAYS) },
        time: { type: "string", description: "Local time in 24-hour HH:MM format" },
        prompt: { type: "string", description: "Brief instruction to run at each occurrence" },
      },
      required: ["name", "days", "time", "prompt"],
    },
  },
  run: async (input, ctx) => {
    if (ctx.headless) return "Error: Create routines from the Forge chat on this device.";
    if (ctx.signal?.aborted) return "Error: The request was stopped.";
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    const days = typeof input.days === "string" ? input.days : "";
    const time = typeof input.time === "string" ? input.time : "";
    if (!name || name.length > 80 || !prompt || prompt.length > 500) {
      return "Error: Provide a name up to 80 characters and a routine instruction up to 500 characters.";
    }
    if (!Object.prototype.hasOwnProperty.call(DAYS, days) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      return "Error: Use daily, weekdays, or a named weekday and a local time in HH:MM format.";
    }

    const [hour, minute] = time.split(":").map(Number);
    const cron = `${minute} ${hour} * * ${DAYS[days as keyof typeof DAYS]}`;
    const cadence = days === "daily" ? "Every day" : days === "weekdays" ? "Weekdays" : `Every ${days}`;
    const when = `${cadence} at ${time} (device local time)`;
    const findExisting = () =>
      useRoutines
        .getState()
        .routines.find(
          (routine) =>
            routine.agentId === ctx.agent.id &&
            routine.cron === cron &&
            routine.name.toLowerCase() === name.toLowerCase() &&
            routine.prompt === prompt,
        );
    const existingMessage = (enabled: boolean) =>
      `This routine already exists in Schedules and is ${enabled ? "enabled" : "paused"}.`;
    const existing = findExisting();
    if (existing) return existingMessage(existing.enabled);

    const approved = await ask(
      ctx,
      "Create this recurring routine?",
      `${name}\n${when}\n\n${prompt}\n\nRuns while Forge is open and uses your selected connection's allowance each time.`,
    );
    if (approved !== "ok") return refusal(approved, "routine creation");
    if (ctx.signal?.aborted) return "Error: The request was stopped.";

    const agent = useGaps.getState().findAgent(ctx.agent.id)?.agent;
    if (!agent?.skills.some((skill) => skill.kind === "schedules" && skill.enabled)) {
      return "Error: The assistant or its Schedules ability is no longer available.";
    }
    const duplicate = findExisting();
    if (duplicate) return existingMessage(duplicate.enabled);

    useRoutines.getState().add({
      name,
      agentId: agent.id,
      agentName: agent.name,
      cron,
      prompt,
      enabled: true,
      nextRunAt: nextRun(cron),
    });
    return `Saved in Schedules: ${name}. ${when}.`;
  },
};
