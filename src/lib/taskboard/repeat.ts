// Alarm-style repeat for Taskboard tasks: the days of the week a task comes
// back on (0 = Sunday ... 6 = Saturday, Lagos time). Shared by the API route
// and the task modal; the mobile app keeps the same rules in
// src/components/team/taskboard/repeat.js.

export const REPEAT_DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const REPEAT_DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
/** Monday first, as the week reads on a work calendar. */
export const REPEAT_DAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
export const WEEKDAYS = [1, 2, 3, 4, 5];

const LAGOS_OFFSET_MS = 60 * 60 * 1000; // Africa/Lagos is UTC+1 all year.
const DAY_MS = 24 * 60 * 60 * 1000;

/** Sorted, unique day numbers; null when the task does not repeat. */
export function cleanRepeatDays(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  const days = Array.from(new Set(value.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)));
  return days.length ? days.sort((a, b) => a - b) : null;
}

function sameDays(days: number[], set: number[]) {
  return days.length === set.length && set.every((day) => days.includes(day));
}

/** "Never", "Every day", "Weekdays", "Weekends", "Every Monday" or "Mon, Wed, Fri". */
export function repeatLabel(value: unknown) {
  const days = cleanRepeatDays(value);
  if (!days) return "Never";
  if (days.length === 7) return "Every day";
  if (sameDays(days, WEEKDAYS)) return "Weekdays";
  if (sameDays(days, [0, 6])) return "Weekends";
  if (days.length === 1) return `Every ${REPEAT_DAY_NAMES[days[0]]}`;
  return REPEAT_DAY_ORDER.filter((day) => days.includes(day)).map((day) => REPEAT_DAY_SHORT[day]).join(", ");
}

/** Lagos calendar day of an instant, as a day count since the epoch. */
function lagosDay(time: number) {
  return Math.floor((time + LAGOS_OFFSET_MS) / DAY_MS);
}

/**
 * Due date of the occurrence after this one: the first chosen day after the
 * current due day (or after today when the task had no date), and never in the
 * past, so a task completed late comes back on its next real day. Due dates
 * keep the board's 17:00 Lagos convention.
 */
export function nextRepeatDueAt(dueAt: string | null, value: unknown, now = Date.now()): string | null {
  const days = cleanRepeatDays(value);
  if (!days) return null;
  const today = lagosDay(now);
  const dueTime = dueAt ? new Date(dueAt).getTime() : NaN;
  const base = Number.isNaN(dueTime) ? today : lagosDay(dueTime);
  let day = Math.max(base + 1, today);
  // 1970-01-01 (day 0) was a Thursday.
  while (!days.includes((day + 4) % 7)) day += 1;
  return `${new Date(day * DAY_MS).toISOString().slice(0, 10)}T17:00:00+01:00`;
}
