import "server-only";

import { clientRequestContext, consumeSecurityRateLimit } from "@/lib/client-login-security";
import {
  adminMfaOptions,
  logMfaEvent,
  passkeySignInOptions,
  relyingPartyFor,
  sendAdminMfaCode,
  superAdminClaims,
  verifyAdminMfaCode,
  verifyPasskeySignIn,
  type AdminMfaMethod,
  type AdminMfaPending,
} from "@/lib/admin-mfa";
import { SUPER_ADMIN_EMAIL } from "@/lib/super-admin-identity";

/**
 * One step of the super admin's second sign-in stage, shared by the web
 * (pending token in an httpOnly cookie) and the mobile app (pending token in
 * the request body). The caller has already verified the pending token.
 *
 * `completed` is set only when the step proved the second factor; the caller
 * then issues the session from `claims`.
 */
export type AdminMfaStep =
  | { status: number; body: Record<string, unknown>; completed?: undefined }
  | { status: 200; body: Record<string, unknown>; completed: { method: AdminMfaMethod; claims: ReturnType<typeof superAdminClaims> } };

const fail = (error: string, status: number): AdminMfaStep => ({ status, body: { ok: false, error } });

export async function runAdminMfaStep(
  pending: AdminMfaPending,
  body: Record<string, unknown>,
  request: { headers: Headers },
  source: string,
): Promise<AdminMfaStep> {
  const context = await clientRequestContext();
  const action = String(body.action || "");

  if (action === "options") {
    return { status: 200, body: { ok: true, methods: await adminMfaOptions() } };
  }

  if (action === "send") {
    const sent = await sendAdminMfaCode(pending, body.method, context);
    if (!sent.ok) return fail(sent.error, sent.status);
    return { status: 200, body: { ok: true, sentTo: sent.sentTo, resendInSeconds: sent.resendInSeconds } };
  }

  if (action === "passkey_options") {
    const rp = relyingPartyFor(request);
    if (!rp) return fail("Passkeys are not available on this address.", 400);
    const options = await passkeySignInOptions(pending, rp);
    if (!options) return fail("No passkey is registered yet. Choose a code instead.", 400);
    return { status: 200, body: { ok: true, options } };
  }

  if (action === "verify" || action === "passkey_verify") {
    // Guessing is bounded per code already; this bounds it across sign-ins.
    const limited = await consumeSecurityRateLimit({ bucket: "admin-mfa-verify", identifier: SUPER_ADMIN_EMAIL, limit: 30, windowSeconds: 60 * 60, blockSeconds: 60 * 60 });
    if (limited) return fail("Too many attempts. Try again later.", 429);

    let result;
    if (action === "verify") {
      result = await verifyAdminMfaCode(pending, body.code);
    } else {
      const rp = relyingPartyFor(request);
      if (!rp) return fail("Passkeys are not available on this address.", 400);
      result = await verifyPasskeySignIn(pending, rp, body.response);
    }
    const metadata = { source, user_agent: request.headers.get("user-agent") || null, ip_address: context.ip };
    if (!result.ok) {
      void logMfaEvent("admin.login.second_step_failed", "Super admin second step failed", { ...metadata, reason: result.error });
      return fail(result.error, result.status);
    }
    void logMfaEvent("admin.login", "Super admin login", { ...metadata, second_step: result.method });
    return { status: 200, body: { ok: true, success: true }, completed: { method: result.method, claims: superAdminClaims(result.method) } };
  }

  return fail("Unknown request.", 400);
}
