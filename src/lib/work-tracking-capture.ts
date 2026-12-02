/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { createHash } from "crypto";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { WORK_TRACKING_BUCKET } from "@/lib/work-tracking";
import { lagosDate } from "@/lib/timebook";

/**
 * Screen capture on company PCs.
 *
 * What this can and cannot do is worth stating plainly, because the limits are
 * the browser's and no amount of code here changes them. A web page cannot
 * photograph a machine on its own: the member chooses what to share, the
 * browser shows that it is being shared, and they can stop at any moment.
 * So a capture is evidence of what someone shared while they were checked in,
 * not proof of everything on the machine. Gaps are recorded as gaps rather
 * than smoothed over, because a run of them is the finding.
 *
 * Images are kept for the current week only. They answer "is this person on
 * our work this week"; the reports built from them are what lasts.
 */

export const CAPTURE_MAX_BYTES = 2 * 1024 * 1024;
export const CAPTURE_MIME = "image/webp";

/** Settings with the capture fields, falling back to off. */
export type CaptureSettings = {
  enabled: boolean;
  screenshots_enabled: boolean;
  screenshot_interval_seconds: number;
  screenshot_policy_version: string;
  screenshot_policy: string;
};

export const DEFAULT_CAPTURE_POLICY = [
  "While you are checked in, this portal keeps one picture of the screen you choose to share, every ten minutes.",
  "You pick what is shared when capture starts, your browser shows you it is being shared, and you can stop it at any time. Stopping is recorded, so tell your lead why rather than leaving it unexplained.",
  "The pictures are visible to CDS Space management only, and every one of them is deleted at the start of each week. What survives is the summary of your work, not the images.",
  "This is here to show that the work being done on company time is company work. Do not share a screen that has your personal accounts open: share the window you are working in instead, or stop capture and take your break.",
].join("\n\n");

export async function captureSettings(): Promise<CaptureSettings> {
  const row = await glashMaybeOne<any>(
    `select coalesce(enabled, true) as enabled,
            coalesce(screenshots_enabled, false) as screenshots_enabled,
            coalesce(screenshot_interval_seconds, 600) as screenshot_interval_seconds,
            coalesce(screenshot_policy_version, 'v1') as screenshot_policy_version,
            screenshot_policy
       from public.team_work_tracking_settings where id = 1`,
  ).catch(() => null);

  return {
    enabled: row?.enabled ?? true,
    screenshots_enabled: row?.screenshots_enabled ?? false,
    screenshot_interval_seconds: Number(row?.screenshot_interval_seconds || 600),
    screenshot_policy_version: String(row?.screenshot_policy_version || "v1"),
    screenshot_policy: String(row?.screenshot_policy || DEFAULT_CAPTURE_POLICY),
  };
}

/** A member's standing acceptance of the current policy, if there is one. */
export async function captureConsent(memberId: string, version: string) {
  return glashMaybeOne<{ accepted_at: string }>(
    `select accepted_at::text
       from public.team_work_tracking_consents
      where team_member_id = $1::uuid and policy_version = $2 and withdrawn_at is null`,
    [memberId, version],
  ).catch(() => null);
}

export async function acceptCapturePolicy(input: { memberId: string; version: string; userAgent?: string | null }) {
  await glashQuery(
    `insert into public.team_work_tracking_consents (team_member_id, policy_version, user_agent)
     values ($1::uuid, $2, $3)
     on conflict (team_member_id, policy_version) where withdrawn_at is null
       do update set accepted_at = now(), user_agent = excluded.user_agent`,
    [input.memberId, input.version, (input.userAgent || "").slice(0, 300) || null],
  );
}

/**
 * Withdrawing. Kept rather than deleted, so the record shows an acceptance
 * that ended and when, which is the honest shape of what happened.
 */
export async function withdrawCapturePolicy(input: { memberId: string; version: string; reason?: string | null }) {
  await glashQuery(
    `update public.team_work_tracking_consents
        set withdrawn_at = now(), withdrawn_reason = $3
      where team_member_id = $1::uuid and policy_version = $2 and withdrawn_at is null`,
    [input.memberId, input.version, (input.reason || "").slice(0, 300) || null],
  );
}

/**
 * When this week's images are wiped: the coming Sunday at midnight, Lagos
 * time, so a week's captures go together as the new week starts.
 */
export function weeklyPurgeAt(now = new Date()) {
  // Midday Lagos on today's date, which is safely inside the day whatever the
  // offset, then forward to the next Sunday and back to its midnight.
  const today = lagosDate(now);
  const cursor = new Date(`${today}T12:00:00+01:00`);
  const daysToSunday = (7 - cursor.getUTCDay()) % 7 || 7;
  cursor.setUTCDate(cursor.getUTCDate() + daysToSunday);
  const sunday = cursor.toISOString().slice(0, 10);
  return new Date(`${sunday}T00:00:00+01:00`);
}

/** The most recent captured frame for a member, for spacing the next one. */
export async function lastCaptureAt(memberId: string) {
  const row = await glashMaybeOne<{ captured_at: string }>(
    `select captured_at::text from public.team_work_tracking_snapshots
      where team_member_id = $1::uuid and capture_kind = 'screen'
      order by captured_at desc limit 1`,
    [memberId],
  ).catch(() => null);
  return row ? new Date(row.captured_at) : null;
}

/**
 * Stores one captured frame and records it against the member's session.
 *
 * The image goes to the private bucket under the member and the day, so a
 * week's captures for one person are one prefix to read and one prefix to
 * delete.
 */
export async function storeCapture(input: {
  memberId: string;
  sessionId: string;
  timeEntryId?: string | null;
  bytes: Buffer;
  surface?: string | null;
  pageTitle?: string | null;
  focusCategory?: string | null;
}) {
  const workDate = lagosDate();
  const sha = createHash("sha256").update(input.bytes).digest("hex");
  const path = `${input.memberId}/${workDate}/${Date.now()}-${sha.slice(0, 12)}.webp`;

  const storage = getGlashDbAdmin() as any;
  const { error } = await storage.storage
    .from(WORK_TRACKING_BUCKET)
    .upload(path, input.bytes, { contentType: CAPTURE_MIME, upsert: false });
  if (error) throw new Error(error.message || "The capture could not be stored.");

  const [row] = await glashQuery<{ id: string }>(
    `insert into public.team_work_tracking_snapshots
       (session_id, team_member_id, time_entry_id, work_date, captured_at, capture_kind, capture_surface,
        page_title, project_hint, activity_state, screenshot_storage_path, screenshot_sha256, expires_at)
     values ($1::uuid, $2::uuid, $3::uuid, $4::date, now(), 'screen', $5, $6, $7, 'active', $8, $9, $10::timestamptz)
     returning id::text`,
    [
      input.sessionId, input.memberId, input.timeEntryId || null, workDate,
      (input.surface || "").slice(0, 40) || null,
      (input.pageTitle || "").slice(0, 300) || null,
      (input.focusCategory || "").slice(0, 60) || null,
      path, sha, weeklyPurgeAt().toISOString(),
    ],
  );

  await glashQuery(
    `update public.team_work_tracking_sessions
        set screenshot_count = coalesce(screenshot_count, 0) + 1, updated_at = now()
      where id = $1::uuid`,
    [input.sessionId],
  ).catch(() => []);

  return { id: row?.id, path, expires_at: weeklyPurgeAt().toISOString() };
}
