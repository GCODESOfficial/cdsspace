import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/glashdb/middleware";
import { guardIncomingRequest } from "@/lib/security/request-guard";
import { adminMobileSessionLive, parseAdminBearer } from "@/lib/admin-mobile-session-core.mjs";
import { MOBILE_APP_PROOF, MOBILE_BEARER_PROOF, signAdminCookie, verifyAdminCookie } from "@/lib/admin-session-cookie";

export async function proxy(request: NextRequest) {
  const blocked = guardIncomingRequest(request);
  if (blocked) return blocked;
  const admin = adminBearerRequest(request);
  if (admin) return admin;
  return updateSession(request);
}

/**
 * The mobile app's admin session ("Authorization: Bearer cdsa1.<signed value>")
 * is handed to API routes as the admin_session cookie, so every admin guard
 * (cookie readers, getAdminSessionAsync, requireAdmin, verifyAdmin) applies to
 * the app unchanged. The cookie header is replaced, not merged, so a stray
 * cookie in the phone's cookie jar never stands in for the app's session.
 */
function adminBearerRequest(request: NextRequest) {
  if (!request.nextUrl.pathname.startsWith("/api/")) return null;
  const value = parseAdminBearer(request.headers.get("authorization"));
  if (!value) return null;
  // Only this Bearer path accepts the app's own super-admin sign-in.
  const claims = verifyAdminCookie<{ issuedAt?: string; role?: string; mfa?: { method?: string } }>(value, { allowMobileApp: true });
  if (!claims || !adminMobileSessionLive(claims.issuedAt)) {
    return NextResponse.json(
      { ok: false, error: "Your admin session has ended. Sign in again." },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }
  // The app's super-admin token is not valid as a cookie, so the guards are
  // handed a per-request stand-in that is never sent back to any client.
  const forwarded = claims.role === "super_admin" && claims.mfa?.method === MOBILE_APP_PROOF
    ? signAdminCookie({ ...claims, mfa: { at: new Date().toISOString(), method: MOBILE_BEARER_PROOF } })
    : value;
  const headers = new Headers(request.headers);
  headers.set("cookie", `admin_session=${forwarded}`);
  headers.delete("authorization");
  // This header is what tells the app routes a bearer token was verified
  // here, and it is the thing that lets them skip the browser Origin check.
  // Anything the caller sent under that name is dropped first, so it can only
  // ever mean "this proxy put it there".
  headers.delete("x-cds-client-path");
  headers.set("x-cds-client-path", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
