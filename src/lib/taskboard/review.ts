/**
 * Who may close a task, and when the next one is due.
 *
 * Both rules live here rather than in the route so the board and the API agree
 * about what a viewer is allowed to do: the card must not offer a button the
 * server will refuse, and it must not hide one the server would have allowed.
 */

/** Waiting on the person who raised the task, or on someone who manages the board. */
export type TaskReviewState = "submitted" | "in_review" | "changes_requested" | null;

export type TaskRepeatRule = "daily" | "weekdays" | "weekly" | "monthly";

export const TASK_REPEAT_RULES: Array<{ value: TaskRepeatRule; label: string }> = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Every weekday" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
];

/** The viewer, as both the board and the route know them. */
export type TaskActor = {
  kind: "admin" | "team";
  id: string;
  isSuperAdmin?: boolean;
  canManageBoard?: boolean;
};

/** The parts of a task these rules depend on. */
export type TaskOwnership = {
  created_by_kind: "admin" | "team" | null;
  created_by_id: string | null;
};

/** True when this viewer raised the task. */
export function isTaskOwner(actor: TaskActor, task: TaskOwnership): boolean {
  if (!task.created_by_kind || !task.created_by_id) return false;
  return task.created_by_kind === actor.kind && String(task.created_by_id) === String(actor.id);
}

/**
 * Who may close a task outright, and who may only hand it in.
 *
 * The person who raised the task closes their own work. Anyone else submits
 * it, because the point of asking for something is to see it before it is
 * called done. Board managers and super admins can close it either way: they
 * are the management the work would otherwise be escalated to.
 */
export function canCompleteDirectly(actor: TaskActor, task: TaskOwnership): boolean {
  return Boolean(actor.isSuperAdmin) || Boolean(actor.canManageBoard) || isTaskOwner(actor, task);
}

/** Who may accept, return or start reviewing submitted work. Same people. */
export function canReviewTask(actor: TaskActor, task: TaskOwnership): boolean {
  return canCompleteDirectly(actor, task);
}

/** What the badge on a card should say. */
export function reviewLabel(state: TaskReviewState): string {
  if (state === "submitted") return "Submitted";
  if (state === "in_review") return "Under review";
  if (state === "changes_requested") return "Changes requested";
  return "";
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When the next one falls due.
 *
 * Counted from the occurrence that was just closed, so a task finished late
 * does not drag the whole series along behind it: a daily task completed on
 * Friday for Wednesday is still next due on Thursday. The caller passes the
 * due date where there is one, and the completion date where there is not.
 */
export function nextOccurrence(input: {
  from: Date;
  rule: TaskRepeatRule;
  interval?: number;
  /** For a weekly rule: the weekdays it falls on, 0 for Sunday. */
  days?: number[] | null;
  until?: Date | null;
}): Date | null {
  const step = Math.min(52, Math.max(1, Math.round(input.interval || 1)));
  const from = new Date(input.from.getTime());
  if (Number.isNaN(from.getTime())) return null;
  let next: Date;

  if (input.rule === "daily") {
    next = new Date(from.getTime() + step * DAY_MS);
  } else if (input.rule === "weekdays") {
    next = new Date(from.getTime() + DAY_MS);
    // Saturday and Sunday are skipped rather than counted, so "every weekday"
    // never lands on a day nobody is working.
    while (next.getDay() === 0 || next.getDay() === 6) next = new Date(next.getTime() + DAY_MS);
  } else if (input.rule === "weekly") {
    const wanted = (input.days || []).map((day) => Number(day)).filter((day) => day >= 0 && day <= 6).sort((a, b) => a - b);
    if (wanted.length) {
      // The next chosen weekday within this week, else the first one in the
      // week the interval lands on.
      const after = wanted.find((day) => day > from.getDay());
      if (after !== undefined) {
        next = new Date(from.getTime() + (after - from.getDay()) * DAY_MS);
      } else {
        const toWeekStart = (7 - from.getDay()) + wanted[0];
        next = new Date(from.getTime() + (toWeekStart + (step - 1) * 7) * DAY_MS);
      }
    } else {
      next = new Date(from.getTime() + step * 7 * DAY_MS);
    }
  } else {
    next = new Date(from.getTime());
    const day = next.getDate();
    next.setMonth(next.getMonth() + step);
    // A task due on the 31st falls on the last day of a shorter month rather
    // than jumping into the next one.
    if (next.getDate() !== day) next.setDate(0);
  }

  if (input.until && next.getTime() > input.until.getTime()) return null;
  return next;
}

/** One line describing the repeat, for the card and the task window. */
export function repeatSummary(input: { rule: TaskRepeatRule | null; interval?: number | null; days?: number[] | null; until?: string | null }): string {
  if (!input.rule) return "";
  const step = Math.max(1, Math.round(input.interval || 1));
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  let base =
    input.rule === "daily" ? (step === 1 ? "Every day" : `Every ${step} days`)
    : input.rule === "weekdays" ? "Every weekday"
    : input.rule === "monthly" ? (step === 1 ? "Every month" : `Every ${step} months`)
    : step === 1 ? "Every week" : `Every ${step} weeks`;
  if (input.rule === "weekly" && input.days?.length) {
    base = `${base} on ${input.days.map((day) => names[day] || "").filter(Boolean).join(", ")}`;
  }
  if (input.until) base = `${base}, until ${new Date(input.until).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
  return base;
}
