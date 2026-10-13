import { NextRequest, NextResponse } from "next/server";
import { adminSessionCookieOptions, signAdminCookie } from "@/lib/admin-session-cookie";
import { ADMIN_MFA_PENDING_COOKIE, mfaPendingCookieOptions, readMfaPending } from "@/lib/admin-mfa";
import { runAdminMfaStep } from "@/lib/admin-mfa-flow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// The super admin's second sign-in step. Reachable only with the pending
// token set by /api/admin-login after the password was accepted; the session
// cookie is issued here, and only once a passkey or one-time code is proven.
export async function POST(req: NextRequest) {
  const pending = readMfaPending(req.cookies.get(ADMIN_MFA_PENDING_COOKIE)?.value);
  if (!pending) {
    return NextResponse.json({ ok: false, expired: true, error: "This sign-in has expired. Enter your password again." }, { status: 401, headers: noStore });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  let step;
  try {
    step = await runAdminMfaStep(pending, body && typeof body === "object" ? body : {}, req, "admin_login");
  } catch (error) {
    console.error("[admin-mfa] step failed:", error);
    return NextResponse.json({ ok: false, error: "Sign-in is temporarily unavailable. Try again." }, { status: 503, headers: noStore });
  }

  const response = NextResponse.json(step.body, { status: step.status, headers: noStore });
  if (step.completed) {
    response.cookies.set("admin_session", signAdminCookie({ ...step.completed.claims }), adminSessionCookieOptions());
    response.cookies.set(ADMIN_MFA_PENDING_COOKIE, "", mfaPendingCookieOptions(0));
  }
  return response;
}
