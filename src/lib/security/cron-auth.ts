/**
 * Who is allowed to run a scheduled job by asking for its URL.
 *
 * Every cron endpoint checked the bearer token against CRON_SECRET and, when
 * no secret was configured, let the request through. That is a convenience for
 * a developer running the app with no environment, and in production it is an
 * open door: anyone who knows the path can send proposals to clients, trigger
 * the daily report, cut staff sessions or run a retention job that deletes
 * data, with no credential at all.
 *
 * It is not a theoretical gap here. The secret has already gone missing once
 * on this project: the scheduled jobs failed for weeks because GitHub Actions
 * had no CRON_SECRET, and the local file carried two different values. A
 * missing secret has to fail shut, because the one moment the door opens is
 * exactly the moment nobody is watching.
 *
 * So: in production, no secret means no entry. Outside production the old
 * convenience stands, because a developer with no environment file is not a
 * threat model.
 */
import { timingSafeEqual } from "node:crypto";

export type CronAuthResult = {
  ok: boolean;
  /** Why it was refused, for the response body. Never names the secret. */
  reason: string;
};

function sameSecret(given: string, expected: string): boolean {
  // Compare whole strings in constant time. Lengths are checked first because
  // timingSafeEqual throws on a mismatch, and a length difference is not worth
  // hiding: the secret's length is not the secret.
  if (given.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function authorizeCronRequest(req: { headers: { get(name: string): string | null } }): CronAuthResult {
  const secret = process.env.CRON_SECRET || "";

  if (!secret) {
    // Vercel-style platform crons are not in play here, so there is no second
    // identity to fall back on: either the caller holds the secret or it does
    // not belong in production.
    if (process.env.NODE_ENV === "production") {
      return { ok: false, reason: "This job is not configured: CRON_SECRET is unset on the server." };
    }
    return { ok: true, reason: "" };
  }

  const header = req.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false, reason: "Unauthorized" };
  }
  if (!sameSecret(header.slice("Bearer ".length), secret)) {
    return { ok: false, reason: "Unauthorized" };
  }
  return { ok: true, reason: "" };
}

/** The old shape, for routes that only want a yes or no. */
export function cronRequestAllowed(req: { headers: { get(name: string): string | null } }): boolean {
  return authorizeCronRequest(req).ok;
}
