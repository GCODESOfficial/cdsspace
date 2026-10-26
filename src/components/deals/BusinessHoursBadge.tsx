"use client";

import { useEffect, useState } from "react";
import { Clock, Moon, Sun } from "lucide-react";
import { clockStatus, waitLabel, type CompanyClock } from "@/lib/business-hours";

/**
 * The recipient's local time and whether they are at work, shown next to a
 * Send button. Ticks every 30 seconds so a window left open stays honest.
 */
export function BusinessHoursBadge({ clock, className = "" }: { clock: CompanyClock | null; className?: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!clock) {
    return (
      <p className={`inline-flex items-center gap-1.5 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500 ${className}`}>
        <Clock className="h-3.5 w-3.5" /> Their local time is unknown: no city, country or phone number on file.
      </p>
    );
  }

  const status = clockStatus(clock, now);
  const open = status.state === "open" || status.state === "closing_soon";
  const tone = open
    ? status.state === "open" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-800"
    : "border-rose-200 bg-rose-50 text-rose-800";
  const Icon = open ? Sun : Moon;
  const headline = {
    open: "In working hours",
    closing_soon: "Working day ends within the hour",
    partly_open: "Only part of their country is at work",
    closed: "Outside working hours",
    day_off: "Their day off",
  }[status.state];
  const times = status.local.length === 1
    ? `${status.local[0].weekday} ${status.local[0].time} in ${clock.place}`
    : `${clock.place}: ${status.local.map((entry) => `${entry.time} ${entry.label}`).join(", ")}`;
  const next = status.nextOpen
    ? `Opens in ${waitLabel(now, status.nextOpen)}, ${status.nextOpen.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })} your time.`
    : "";
  const days = workweekLabel(clock.workdays);

  return (
    <div className={`rounded-xl border px-3 py-2 text-xs ${tone} ${className}`} role="status">
      <p className="flex items-center gap-1.5 font-semibold"><Icon className="h-3.5 w-3.5" /> {headline}</p>
      <p className="mt-0.5">{times}. {next}</p>
      <p className="mt-0.5 opacity-75">
        Assumed hours {clock.opens}:00 to {clock.closes}:00, {days}
        {clock.source === "phone" ? ", placed from their phone number" : clock.source === "domain" ? ", placed from their web address" : clock.source === "country" && clock.zones.length > 1 ? ", city unknown so every time zone is checked" : ""}.
      </p>
    </div>
  );
}

/** True when an email now would land outside their working day. */
export function outsideHours(clock: CompanyClock | null) {
  if (!clock) return false;
  const state = clockStatus(clock).state;
  return state === "closed" || state === "day_off" || state === "partly_open";
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "Monday to Friday", "Sunday to Thursday", "Saturday to Wednesday". */
function workweekLabel(days: number[]) {
  const start = days.find((day) => !days.includes((day + 6) % 7));
  if (start === undefined) return "every day";
  return `${DAY_NAMES[start]} to ${DAY_NAMES[(start + days.length - 1) % 7]}`;
}
