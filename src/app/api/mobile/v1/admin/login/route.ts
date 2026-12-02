import { NextRequest } from "next/server";
import { readMobileBody, str } from "@/lib/mobile-api";
import { adminMobileJson, authenticateAdminLogin, issueAdminMobileToken, serializeAdmin, superAdminMobileClaims } from "@/lib/admin-mobile";
import { clientRequestContext, consumeSecurityRateLimit } from "@/lib/client-login-security";
import { insertActivityLog } from "@/lib/activity-log";
import { BLOCKED_EMAIL_MESSAGE, isBlockedEmail } from "@/lib/security/email-blocklist";
import { isSuperAdminIdentity } from "@/lib/super-admin-identity";
import { clearPasswordFailures, lockedMessage, passwordAttemptState, recordPasswordFailure } from "@/lib/security/password-attempts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => adminMobileJson({ ok: false, error }, status);

// Admin sign-in for the mobile app. Same checks as /api/admin-login; the signed
// admin session comes back as a Bearer token ("cdsa1.…") instead of a cookie.
export async function POST(req: NextRequest) {
  const body = await readMobileBody(req);
  const email = str(body.email).trim();
  const password = str(body.password);
  if (!email || !password) return fail("Email and password are required", 400);
  if (isBlockedEmail(email)) return fail(BLOCKED_EMAIL_MESSAGE, 403);

  const context = await clientRequestContext();
  const [networkBlocked, identityBlocked] = await Promise.all([
    consumeSecurityRateLimit({ bucket: "admin-login-network", identifier: context.ipHash, limit: 30, windowSeconds: 15 * 60, blockSeconds: 15 * 60 }),
    consumeSecurityRateLimit({ bucket: "admin-login-identity", identifier: email.toLowerCase(), limit: 10, windowSeconds: 15 * 60, blockSeconds: 15 * 60 }),
  ]);
  if (networkBlocked || identityBlocked) return fail("Too many sign-in attempts. Wait a while and try again.", 429);

  // The same counter the browser sign-in uses, keyed on the same surface, so
  // the three-guess limit cannot be sidestepped by moving to the app.
  const attempts = { surface: "admin", identity: email, networkHash: context.ipHash };
  // Sub admins can now reset themselves with an emailed code. The super admin
  // password lives in the environment, so no email can change it: that one
  // account is told the truth instead of being offered a code that cannot work.
  const resetRoute = isSuperAdminIdentity({ email }) ? "administrator" as const : "self" as const;
  const canReset = resetRoute === "self";
  const lock = await passwordAttemptState(attempts);
  if (!lock.allowed) {
    return adminMobileJson(
      { ok: false, error: lockedMessage(lock, resetRoute), lockedForSeconds: lock.retryAfterSeconds, canResetPassword: canReset },
      429,
    );
  }

  // A check that could not run is an outage, not a wrong password. The app
  // shows the message it is given, so it must not be told the details were
  // rejected when they were never looked at.
  let result;
  try {
    result = await authenticateAdminLogin(email, password, {
      source: "admin_login_mobile",
      userAgent: req.headers.get("user-agent") || null,
      ipAddress: req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null,
    });
  } catch (error) {
    console.error("[admin-login-mobile] sign-in check failed:", error instanceof Error ? error.message : error);
    return fail("We could not reach the sign-in service. Your details were not checked. Please try again in a moment.", 503);
  }
  if (!result.ok) {
    // Only a wrong password spends an attempt. A blocked account or an outage
    // is not a guess, and must not push somebody towards a twelve-hour lock.
    if (result.status === 401) {
      const spent = await recordPasswordFailure(attempts);
      if (!spent.allowed) {
        return adminMobileJson(
          { ok: false, error: lockedMessage(spent, resetRoute), lockedForSeconds: spent.retryAfterSeconds, canResetPassword: canReset },
          429,
        );
      }
      return adminMobileJson(
        { ok: false, error: "Invalid email or password", attemptsRemaining: spent.attemptsRemaining },
        401,
      );
    }
    return fail(result.error, result.status);
  }
  await clearPasswordFailures(attempts);

  // The web second step does not apply here: the app signs the super admin
  // in under its own configuration, and the token it gets works only as the
  // app's Bearer, never as a browser session.
  const claims = result.mfaRequired ? superAdminMobileClaims() : result.claims;
  if (result.mfaRequired) {
    void insertActivityLog({
      actor_kind: "admin", actor_id: claims.email, actor_name: "Admin", actor_is_admin: true,
      action: "admin.login", page: "login", resource_type: "admin_session", resource_label: "Super admin login (mobile app)",
      metadata: { source: "admin_login_mobile", user_agent: req.headers.get("user-agent") || null },
    }).catch((err) => console.error("[audit] admin login log failed:", err));
  }

  const { token, expiresAt, issuedAt } = issueAdminMobileToken(claims);
  return adminMobileJson({ ok: true, token, expiresAt, admin: serializeAdmin(claims, issuedAt) });
}
