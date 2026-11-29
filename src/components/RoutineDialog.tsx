import { useState } from "react";
import { useGaps } from "@/stores/gaps";
import { useRoutines } from "@/stores/routines";
import { isValidCron, nextRun } from "@/lib/cron";
import { readSchedule, WEEKDAYS, type ScheduleFrequency } from "@/lib/routineSchedule";
import { isRestricted } from "@/lib/agentPermissions";
import type { Routine } from "@/types/domain";
import { Button, Field, Modal } from "./ui";

export default function RoutineDialog({
  onClose,
  onSave,
  routine,
  agentId: initialAgentId,
  gapId,
}: {
  onClose: () => void;
  onSave?: () => void;
  routine?: Routine;
  agentId?: string;
  gapId?: string;
}) {
  const gaps = useGaps((s) => s.gaps);
  const options = (gapId ? gaps.filter((gap) => gap.id === gapId) : gaps)
    .flatMap((gap) => gap.agents)
    .filter((agent) => !isRestricted(agent));
  const defaultAgent = options.find((agent) => agent.id === initialAgentId) ?? options[0];
  const initial = readSchedule(routine?.cron ?? "0 9 * * *");
  const [name, setName] = useState(routine?.name ?? "");
  const [prompt, setPrompt] = useState(routine?.prompt ?? "");
  const [agentId, setAgentId] = useState(routine?.agentId ?? defaultAgent?.id ?? "");
  const [frequency, setFrequency] = useState<ScheduleFrequency>(initial.frequency);
  const [time, setTime] = useState(initial.time);
  const [day, setDay] = useState(initial.day);
  const [custom, setCustom] = useState(routine?.cron ?? "0 9 * * *");
  const [hour, minute] = time.split(":").map(Number);
  const cron =
    frequency === "custom"
      ? custom.trim()
      : frequency === "hourly"
        ? "0 * * * *"
        : `${minute} ${hour} * * ${frequency === "weekly" ? day : frequency === "weekdays" ? "1-5" : "*"}`;
  const agent = options.find((item) => item.id === agentId);
  const canSave = !!(name.trim() && agent && isValidCron(cron));

  return (
    <Modal open onClose={onClose} title={routine ? "Edit routine" : "Schedule a routine"}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave || !agent) return;
          const settings = {
            name: name.trim(),
            prompt,
            agentId: agent.id,
            agentName: agent.name,
            cron,
            nextRunAt: nextRun(cron),
          };
          if (routine) useRoutines.getState().update(routine.id, settings);
          else useRoutines.getState().add({ ...settings, enabled: true });
          onSave?.();
          onClose();
        }}
      >
        <Field label="Name">
          <input
            className="input"
            value={name}
            placeholder="Morning briefing"
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        {initialAgentId && !gapId && agent ? (
          <p className="text-sm text-ink-2">
            Assigned to <strong>{agent.name}</strong>
          </p>
        ) : (
          <Field label="Who should do it?">
            <select className="input" value={agentId} onChange={(event) => setAgentId(event.target.value)}>
              {!agent && <option value={agentId}>Choose an assistant</option>}
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="What should they do?" hint="Leave blank to use the routine name as the instruction.">
          <textarea
            className="input min-h-20 resize-y"
            value={prompt}
            placeholder="Summarize my priorities for the day"
            onChange={(event) => setPrompt(event.target.value)}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Repeat">
            <select
              className="input"
              value={frequency}
              onChange={(event) => setFrequency(event.target.value as ScheduleFrequency)}
            >
              <option value="daily">Every day</option>
              <option value="weekdays">Weekdays</option>
              <option value="weekly">Once a week</option>
              <option value="hourly">Every hour</option>
              <option value="custom">Custom (advanced)</option>
            </select>
          </Field>
          {frequency !== "custom" && frequency !== "hourly" && (
            <Field label="Time">
              <input
                className="input"
                type="time"
                value={time}
                required
                onChange={(event) => setTime(event.target.value)}
              />
            </Field>
          )}
          {frequency === "weekly" && (
            <Field label="Day">
              <select className="input" value={day} onChange={(event) => setDay(event.target.value)}>
                {WEEKDAYS.map((label, index) => (
                  <option key={label} value={index}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {frequency === "custom" && (
            <Field
              label="Cron expression"
              hint={isValidCron(custom) ? undefined : "Enter a valid five-field cron expression."}
            >
              <input className="input font-mono" value={custom} onChange={(event) => setCustom(event.target.value)} />
            </Field>
          )}
        </div>
        <p className="text-xs text-ink-3">
          Runs while Forge is open, using this device’s time and your selected connection’s allowance.
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!canSave}>
            {routine ? "Save changes" : "Create routine"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
