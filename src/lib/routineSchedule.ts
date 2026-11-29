export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export type ScheduleFrequency = "daily" | "weekdays" | "weekly" | "hourly" | "custom";

export function readSchedule(cron: string): { frequency: ScheduleFrequency; time: string; day: string } {
  const fields = cron.trim().split(/\s+/);
  if (fields.join(" ") === "0 * * * *") return { frequency: "hourly", time: "09:00", day: "1" };
  const [minute, hour, monthDay, month, weekDay] = fields;
  if (
    fields.length !== 5 ||
    !/^\d{1,2}$/.test(minute) ||
    !/^\d{1,2}$/.test(hour) ||
    Number(minute) > 59 ||
    Number(hour) > 23 ||
    monthDay !== "*" ||
    month !== "*" ||
    !/^(\*|1-5|[0-7])$/.test(weekDay)
  ) {
    return { frequency: "custom", time: "09:00", day: "1" };
  }
  return {
    frequency: weekDay === "*" ? "daily" : weekDay === "1-5" ? "weekdays" : "weekly",
    time: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`,
    day: /^[0-7]$/.test(weekDay) ? String(Number(weekDay) % 7) : "1",
  };
}

export function describeSchedule(cron: string): string {
  const { frequency, time, day } = readSchedule(cron);
  if (frequency === "hourly") return "Every hour";
  if (frequency === "custom") return "Custom schedule";
  const [hour, minute] = time.split(":").map(Number);
  const formatted = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
    new Date(2000, 0, 1, hour, minute),
  );
  const cadence =
    frequency === "daily" ? "Daily" : frequency === "weekdays" ? "Weekdays" : `Every ${WEEKDAYS[Number(day)]}`;
  return `${cadence} at ${formatted}`;
}
