/**
 * How a task's delivery reads on the board. The delivery itself keeps the
 * workflow's own status names; this is the wording people see.
 */
export type TaskDeliveryBadge = { label: string; tone: "amber" | "emerald" | "rose" | "slate" };

export function taskDeliveryBadge(status: string | null | undefined): TaskDeliveryBadge | null {
  switch (status) {
    case "submitted": return { label: "Pending approval", tone: "amber" };
    case "published": return { label: "Delivered", tone: "emerald" };
    case "awaiting_account": return { label: "Approved, awaiting client account", tone: "emerald" };
    case "revision_requested": return { label: "Changes requested", tone: "rose" };
    case "rejected": return { label: "Delivery rejected", tone: "rose" };
    default: return null;
  }
}

/** True once a delivery has been sent for approval at least once. */
export function taskDeliveryWasSubmitted(status: string | null | undefined) {
  return ["submitted", "published", "awaiting_account", "revision_requested"].includes(String(status || ""));
}

export const TASK_DELIVERY_TONES: Record<TaskDeliveryBadge["tone"], string> = {
  amber: "bg-amber-50 text-amber-700",
  emerald: "bg-emerald-50 text-emerald-700",
  rose: "bg-rose-50 text-rose-700",
  slate: "bg-slate-100 text-slate-600",
};
