import { NextRequest, NextResponse } from "next/server";
import { adminSessionCookieOptions, signAdminCookie } from "@/lib/admin-session-cookie";
import { authenticateAdminLogin } from "@/lib/admin-mobile";
import { ADMIN_MFA_PENDING_COOKIE, adminMfaOptions, issueMfaPending, mfaPendingCookieOptions } from "@/lib/admin-mfa";
import { clearSecurityRateLimit, clientRequestContext, consumeSecurityRateLimit } from "@/lib/client-login-security";
import { clearPasswordFailures, lockedMessage, passwordAttemptState, recordPasswordFailure } from "@/lib/security/password-attempts";
import { BLOCKED_EMAIL_MESSAGE, isBlockedEmail } from "@/lib/security/email-blocklist";
import { isSuperAdminIdentity } from "@/lib/super-admin-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !password) return NextResponse.json({ error: "Email and password are required" }, { status: 400 });
  if (isBlockedEmail(email)) {
    return NextResponse.json({ ok: false, error: BLOCKED_EMAIL_MESSAGE }, { status: 403 });
  }

  // Only wrong passwords add up: a correct one clears the count below. The
  // count is per email and network together, so someone guessing from
  // elsewhere cannot lock the real admin out of their own sign-in.
  const context = await clientRequestContext();
  const attemptKey = { bucket: "admin-web-login", identifier: `${email.toLowerCase()}|${context.ipHash}` };
  const blocked = await consumeSecurityRateLimit({ ...attemptKey, limit: 10, windowSeconds: 15 * 60, blockSeconds: 15 * 60 });
  if (blocked) {
    return NextResponse.json({ error: "Too many wrong passwords. Wait 15 minutes and try again." }, { status: 429 });
  }

  // Three wrong passwords, then twelve hours, then three more. Asked before
  // the password is looked at, so a locked account never has its password
  // checked at all.
  const attempts = { surface: "admin", identity: email, networkHash: context.ipHash };
  // Sub admins can now reset themselves with an emailed code. The super admin
  // password lives in the environment, so no email can change it: that one
  // account is told the truth instead of being offered a code that cannot work.
  const resetRoute = isSuperAdminIdentity({ email }) ? "administrator" as const : "self" as const;
  const canReset = resetRoute === "self";
  const state = await passwordAttemptState(attempts);
  if (!state.allowed) {
    return NextResponse.json(
      { error: lockedMessage(state, resetRoute), lockedForSeconds: state.retryAfterSeconds, canResetPassword: canReset },
      { status: 429, headers: { "Retry-After": String(state.retryAfterSeconds) } },
    );
  }

  // A sign-in that cannot be checked is not a sign-in that failed. If the
  // check itself breaks - the database away, the network gone - saying
  // "invalid credentials" sends the person to reset a password that was
  // right, so the outage is reported as an outage.
  let result;
  try {
    result = await authenticateAdminLogin(email, password, {
      source: "admin_login",
      userAgent: req.headers.get("user-agent") || null,
      ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
    });
  } catch (error) {
    console.error("[admin-login] sign-in check failed:", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { error: "We could not reach the sign-in service. Your details were not checked. Please try again in a moment." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!result.ok) {
    // Only a wrong password spends an attempt. Anything else (a blocked
    // address, an inactive account) leaves the budget alone.
    if (result.status === 401) {
      const after = await recordPasswordFailure(attempts);
      if (!after.allowed) {
        return NextResponse.json(
          { error: lockedMessage(after, resetRoute), lockedForSeconds: after.retryAfterSeconds, canResetPassword: canReset },
          { status: 429, headers: { "Retry-After": String(after.retryAfterSeconds) } },
        );
      }
      return NextResponse.json(
        { error: result.error, attemptsRemaining: after.attemptsRemaining, canResetPassword: canReset },
        { status: result.status },
      );
    }
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  await clearSecurityRateLimit(attemptKey);
  await clearPasswordFailures(attempts);

  // The super admin's password only opens the second step. No session is
  // issued here: the pending token just lets this browser ask for a code or
  // use a passkey for the next few minutes.
  if (result.mfaRequired) {
    const { token } = issueMfaPending();
    const response = NextResponse.json({ success: false, mfaRequired: true, methods: await adminMfaOptions() }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(ADMIN_MFA_PENDING_COOKIE, token, mfaPendingCookieOptions());
    response.cookies.set("admin_session", "", adminSessionCookieOptions(0));
    return response;
  }

  const response = NextResponse.json({ success: true });
  response.cookies.set("admin_session", signAdminCookie({ ...result.claims }), adminSessionCookieOptions());
  return response;
}
