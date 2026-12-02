/**
 * Consultation appointments, and the one rule that governs them.
 *
 * A client picks a date and time in their own timezone. We store the instant,
 * which is the only honest way to record a moment agreed between two places,
 * and show it back in our own zone so the team reads one clock.
 *
 * Bookings sit on a fixed grid of whole hours. That is not decoration: it is
 * what makes "already taken" mean something simple to a person, and it keeps
 * the free-slot list short enough to show.
 *
 * No server imports, so the booking form uses exactly these rules.
 */

/** Where the team actually sits, and the clock every appointment is read in. */
export const TEAM_TIMEZONE = "Africa/Lagos";
export const TEAM_TIMEZONE_LABEL = "UTC+1";

/** How long one consultation occupies. */
export const CONSULTATION_MINUTES = 60;

/** How far ahead a client may book. */
export const BOOKING_WINDOW_DAYS = 60;

/**
 * The hours that can be booked.
 *
 * Every hour of the day, because calls are taken at any hour for now. When
 * that changes, narrowing this list is the only edit needed and both the form
 * and the server follow it.
 */
export const BOOKABLE_HOURS = Array.from({ length: 24 }, (_, hour) => hour);

/**
 * The zones offered in the picker.
 *
 * A short, honest list beats every IANA zone in a dropdown nobody can scroll.
 * The client's own detected zone is added to it at runtime when it is missing,
 * so nobody is ever forced to book in a zone that is not theirs.
 */
export const COMMON_TIMEZONES = [
  { zone: "UTC", label: "UTC" },
  { zone: "Africa/Lagos", label: "Lagos, Abuja (UTC+1)" },
  { zone: "Africa/Nairobi", label: "Nairobi (UTC+3)" },
  { zone: "Africa/Johannesburg", label: "Johannesburg (UTC+2)" },
  { zone: "Africa/Cairo", label: "Cairo (UTC+2)" },
  { zone: "Europe/London", label: "London (UTC+0/+1)" },
  { zone: "Europe/Paris", label: "Paris, Berlin, Madrid (UTC+1/+2)" },
  { zone: "Asia/Dubai", label: "Dubai (UTC+4)" },
  { zone: "Asia/Riyadh", label: "Riyadh (UTC+3)" },
  { zone: "Asia/Karachi", label: "Karachi (UTC+5)" },
  { zone: "Asia/Kolkata", label: "Mumbai, Delhi (UTC+5:30)" },
  { zone: "Asia/Singapore", label: "Singapore (UTC+8)" },
  { zone: "Asia/Shanghai", label: "Shanghai (UTC+8)" },
  { zone: "Asia/Tokyo", label: "Tokyo (UTC+9)" },
  { zone: "Australia/Sydney", label: "Sydney (UTC+10/+11)" },
  { zone: "America/New_York", label: "New York, Toronto (UTC-5/-4)" },
  { zone: "America/Chicago", label: "Chicago (UTC-6/-5)" },
  { zone: "America/Los_Angeles", label: "Los Angeles (UTC-8/-7)" },
  { zone: "America/Sao_Paulo", label: "Sao Paulo (UTC-3)" },
] as const;

/** Whether a string is a timezone this runtime can actually resolve. */
export function isUsableTimezone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * What a wall-clock time in a given zone is as an absolute instant.
 *
 * Done by asking the runtime what that instant looks like in that zone and
 * correcting by the difference, which is the only approach that stays right
 * across daylight saving without shipping a timezone database.
 */
export function instantFromZonedTime(date: string, hour: number, zone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!isUsableTimezone(zone)) return null;

  const [year, month, day] = date.split("-").map(Number);
  // The wall clock we want, read as if it were UTC. The answer is this minus
  // the zone's offset, and the offset itself depends on the answer, so it is
  // solved by measuring the offset and correcting from the target each time
  // rather than nudging a running value, which would compound.
  const target = Date.UTC(year, month - 1, day, hour, 0, 0);
  let instant = target;
  for (let pass = 0; pass < 2; pass += 1) {
    const seen = zonedParts(new Date(instant), zone);
    if (!seen) return null;
    const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute, 0);
    const offset = seenAsUtc - instant;
    const next = target - offset;
    if (next === instant) break;
    instant = next;
  }
  const result = new Date(instant);
  return Number.isNaN(result.getTime()) ? null : result;
}

function zonedParts(when: Date, zone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(when);
    const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const hour = read("hour");
    return {
      year: read("year"),
      month: read("month"),
      day: read("day"),
      // Some runtimes render midnight as 24.
      hour: hour === 24 ? 0 : hour,
      minute: read("minute"),
    };
  } catch {
    return null;
  }
}

/** The same instant written in a given zone, for showing a client their time. */
export function formatInZone(when: Date, zone: string, withZoneName = true) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      weekday: "short", day: "numeric", month: "short",
      hour: "2-digit", minute: "2-digit", hour12: false,
      ...(withZoneName ? { timeZoneName: "short" as const } : {}),
    }).format(when);
  } catch {
    return when.toISOString();
  }
}

/** The hour label a client sees in the list, in their own zone. */
export function hourLabel(hour: number) {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** The latest date a booking may be made for. */
export function latestBookableDate(from = new Date()) {
  const limit = new Date(from.getTime() + BOOKING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  return limit.toISOString().slice(0, 10);
}
