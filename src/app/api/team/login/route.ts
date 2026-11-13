import { NextRequest, NextResponse } from "next/server";
import {
  TEAM_SESSION_COOKIE,
  hashPassword,
  sessionCookieOptions,
} from "@/lib/team-auth";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { createTeamSession, locationFromPayload } from "@/lib/team-login-security";
import { BLOCKED_EMAIL_MESSAGE, isBlockedEmail } from "@/lib/security/email-blocklist";
import { isSuperAdminIdentity } from "@/lib/super-admin-identity";
import { clientRequestContext } from "@/lib/client-login-security";
import { clearPasswordFailures, lockedMessage, passwordAttemptState, recordPasswordFailure } from "@/lib/security/password-attempts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const { identifier, password } = body;
  if (!identifier?.trim() || !password?.trim()) {
    return NextResponse.json(
      { ok: false, error: "Username/email and password are required" },
      { status: 400 },
    );
  }

  const id = String(identifier).trim().toLowerCase();
  if (isBlockedEmail(id)) {
    return NextResponse.json({ ok: false, error: BLOCKED_EMAIL_MESSAGE }, { status: 403 });
  }

  // This sign-in had no limit of any kind: a password could be guessed at
  // machine speed. Three attempts, then twelve hours, then three more. Team
  // accounts have no self-serve reset yet, so the message says to ask an
  // administrator rather than promising an email that will not arrive.
  const context = await clientRequestContext();
  const attempts = { surface: "team", identity: id, networkHash: context.ipHash };
  const lock = await passwordAttemptState(attempts);
  if (!lock.allowed) {
    return NextResponse.json(
      { ok: false, error: lockedMessage(lock, "administrator"), lockedForSeconds: lock.retryAfterSeconds, canResetPassword: false },
      { status: 429, headers: { "Retry-After": String(lock.retryAfterSeconds) } },
    );
  }
  // Same rule as the admin portal: a lookup that could not run is an outage,
  // not a wrong password, and must not be reported as one.
  const member = await glashMaybeOne<{
    id: string;
    full_name: string;
    email: string;
    username: string;
    is_sub_admin: boolean;
    is_active: boolean;
    password_salt: string;
    password_hash: string;
  }>(
    `select id, full_name, email, username, is_sub_admin, is_active, password_salt, password_hash
     from public.team_members
     where lower(email) = $1 or lower(username) = $1
     limit 1`,
    [id],
  ).catch((error) => {
    console.error("[team-login] member lookup failed:", error instanceof Error ? error.message : error);
    return "unreachable" as const;
  });

  if (member === "unreachable") {
    return NextResponse.json(
      { ok: false, error: "We could not reach the sign-in service. Your details were not checked. Please try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!member) {
    return NextResponse.json({ ok: false, error: "Invalid credentials" }, { status: 401 });
  }
  if (!member.is_active) {
    return NextResponse.json({ ok: false, error: "Account is inactive" }, { status: 403 });
  }
  // Signing in by username must not sidestep the blocklist.
  if (isBlockedEmail(member.email)) {
    return NextResponse.json({ ok: false, error: BLOCKED_EMAIL_MESSAGE }, { status: 403 });
  }

  const expected = hashPassword(password, member.password_salt);
  if (expected !== member.password_hash) {
    const after = await recordPasswordFailure(attempts);
    if (!after.allowed) {
      return NextResponse.json(
        { ok: false, error: lockedMessage(after, "administrator"), lockedForSeconds: after.retryAfterSeconds, canResetPassword: false },
        { status: 429, headers: { "Retry-After": String(after.retryAfterSeconds) } },
      );
    }
    return NextResponse.json(
      { ok: false, error: "Invalid credentials", attemptsRemaining: after.attemptsRemaining, canResetPassword: false },
      { status: 401 },
    );
  }
  await clearPasswordFailures(attempts);
  // The super admin reaches the team portal from the admin portal only, so
  // the admin sign-in and its second step always come first.
  if (isSuperAdminIdentity(member)) {
    return NextResponse.json({ ok: false, error: "Sign in through the admin portal, then open the team portal from there." }, { status: 403 });
  }

  // Login only authenticates. Attendance/clock-in happens separately through
  // the geofenced timebook flow (POST /api/team/timebook action=clock_in), so
  // logging in never bypasses the office geofence check.
  const location = locationFromPayload(body.location);
  const clientDevice = body.client_device && typeof body.client_device === "object"
    ? {
        platform: typeof body.client_device.platform === "string" ? body.client_device.platform.slice(0, 120) : null,
        timezone: typeof body.client_device.timezone === "string" ? body.client_device.timezone.slice(0, 120) : null,
        language: typeof body.client_device.language === "string" ? body.client_device.language.slice(0, 40) : null,
        screen: typeof body.client_device.screen === "string" ? body.client_device.screen.slice(0, 40) : null,
      }
    : undefined;
  const { member: sessionMember, sessionToken, deviceType } = await createTeamSession(member.id, req, {
    source: "team_login",
    location,
    clientDevice,
  });

  const res = NextResponse.json({ ok: true, member: sessionMember, device_type: deviceType });
  res.cookies.set(TEAM_SESSION_COOKIE, sessionToken, sessionCookieOptions());
  return res;
}
