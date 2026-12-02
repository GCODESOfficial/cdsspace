/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getTeamSession } from "@/lib/team-auth";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { lagosDate } from "@/lib/timebook";
import { assertSafeImage, UploadSecurityError } from "@/lib/upload-security";
import {
  acceptCapturePolicy,
  captureConsent,
  captureSettings,
  CAPTURE_MAX_BYTES,
  lastCaptureAt,
  storeCapture,
  weeklyPurgeAt,
  withdrawCapturePolicy,
} from "@/lib/work-tracking-capture";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Screen capture, from the member's side.
 *
 * GET says whether capture is on, what the policy is, and whether this member
 * has accepted it. POST accepts or withdraws, and takes one captured frame.
 *
 * Nothing is captured for a member who has not accepted, is not checked in, or
 * has no running work session: all three are checked here rather than trusted
 * from the page, because the page is the one thing that can be edited by the
 * person being captured.
 */

async function activeSessionFor(memberId: string, workDate: string) {
  return glashMaybeOne<{ id: string; time_entry_id: string | null; status: string }>(
    `select id::text, time_entry_id::text, status
       from public.team_work_tracking_sessions
      where team_member_id = $1::uuid and work_date = $2::date and status = 'active'
      order by created_at desc limit 1`,
    [memberId, workDate],
  ).catch(() => null);
}

async function checkedIn(memberId: string, workDate: string) {
  const entry = await glashMaybeOne<{ id: string; clock_in_at: string | null; clock_out_at: string | null }>(
    `select id::text, clock_in_at::text, clock_out_at::text
       from public.team_time_entries
      where team_member_id = $1::uuid and work_date = $2::date`,
    [memberId, workDate],
  ).catch(() => null);
  return entry?.clock_in_at && !entry.clock_out_at ? entry : null;
}

export async function GET() {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const settings = await captureSettings();
  const consent = await captureConsent(session.id, settings.screenshot_policy_version);
  const workDate = lagosDate();
  const [entry, tracking, last] = await Promise.all([
    checkedIn(session.id, workDate),
    activeSessionFor(session.id, workDate),
    lastCaptureAt(session.id),
  ]);

  return NextResponse.json({
    ok: true,
    enabled: settings.enabled && settings.screenshots_enabled,
    interval_seconds: settings.screenshot_interval_seconds,
    policy: settings.screenshot_policy,
    policy_version: settings.screenshot_policy_version,
    accepted_at: consent?.accepted_at || null,
    checked_in: Boolean(entry),
    session_id: tracking?.id || null,
    last_capture_at: last ? last.toISOString() : null,
    // Said plainly on the member's own screen, not only in the policy.
    deleted_at: weeklyPurgeAt().toISOString(),
  });
}

export async function POST(req: NextRequest) {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const settings = await captureSettings();
  const contentType = req.headers.get("content-type") || "";

  // Accepting or withdrawing the policy arrives as JSON.
  if (contentType.includes("application/json")) {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    if (action === "accept") {
      await acceptCapturePolicy({
        memberId: session.id,
        version: settings.screenshot_policy_version,
        userAgent: req.headers.get("user-agent"),
      });
      return NextResponse.json({ ok: true, accepted_at: new Date().toISOString() });
    }
    if (action === "withdraw") {
      await withdrawCapturePolicy({
        memberId: session.id,
        version: settings.screenshot_policy_version,
        reason: String(body.reason || ""),
      });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: false, error: "Unknown action." }, { status: 400 });
  }

  if (!settings.enabled || !settings.screenshots_enabled) {
    return NextResponse.json({ ok: false, error: "Screen capture is not switched on." }, { status: 409 });
  }

  const consent = await captureConsent(session.id, settings.screenshot_policy_version);
  if (!consent) {
    return NextResponse.json({ ok: false, error: "Read and accept the capture policy first." }, { status: 403 });
  }

  const workDate = lagosDate();
  const entry = await checkedIn(session.id, workDate);
  if (!entry) {
    return NextResponse.json({ ok: false, error: "Capture only runs while you are checked in.", state: "checked_out" }, { status: 409 });
  }
  const tracking = await activeSessionFor(session.id, workDate);
  if (!tracking) {
    return NextResponse.json({ ok: false, error: "No work session is running.", state: "no_session" }, { status: 409 });
  }

  // One frame per interval, counted on the server. A page asking faster, by
  // accident or otherwise, does not fill the bucket.
  const last = await lastCaptureAt(session.id);
  const spacing = (settings.screenshot_interval_seconds - 30) * 1000;
  if (last && Date.now() - last.getTime() < spacing) {
    return NextResponse.json({ ok: true, skipped: "too_soon", last_capture_at: last.toISOString() });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("frame");
  if (!(file instanceof Blob)) return NextResponse.json({ ok: false, error: "No frame was sent." }, { status: 400 });
  if (file.size > CAPTURE_MAX_BYTES) return NextResponse.json({ ok: false, error: "That frame is too large." }, { status: 413 });
  if (file.type && file.type !== "image/webp") {
    return NextResponse.json({ ok: false, error: "A capture must be a WebP image." }, { status: 415 });
  }

  // The frame goes through the same gate as every other upload: signature
  // sniffing rather than the sender's content type, a malware scan, a pixel
  // ceiling, and a re-encode from decoded pixels, which drops anything
  // appended after the image. A capture is a screenshot taken by our own
  // page, but it arrives over the network like any other file.
  let bytes: Buffer;
  try {
    const safe = await assertSafeImage(file, { maxBytes: CAPTURE_MAX_BYTES });
    if (safe.contentType !== "image/webp") {
      return NextResponse.json({ ok: false, error: "A capture must be a WebP image." }, { status: 415 });
    }
    bytes = safe.buffer;
  } catch (error) {
    const status = error instanceof UploadSecurityError ? error.status || 415 : 415;
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "That frame could not be read." }, { status });
  }

  try {
    const stored = await storeCapture({
      memberId: session.id,
      sessionId: tracking.id,
      timeEntryId: entry.id,
      bytes,
      surface: String(form?.get("surface") || ""),
      pageTitle: String(form?.get("page_title") || ""),
      focusCategory: String(form?.get("focus_category") || ""),
    });
    return NextResponse.json({ ok: true, captured_at: new Date().toISOString(), deleted_at: stored.expires_at });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "The capture could not be stored." },
      { status: 502 },
    );
  }
}
