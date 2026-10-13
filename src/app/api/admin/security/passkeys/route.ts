import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-session";
import {
  completePasskeyRegistration,
  listPasskeys,
  passkeyRegistrationOptions,
  relyingPartyFor,
  removePasskey,
} from "@/lib/admin-mfa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

// Passkeys for the super admin's second sign-in step. Only the super admin,
// already signed in with that second step, can list, add or remove them.
async function superAdmin() {
  const session = await getAdminSession();
  return session?.role === "super_admin" ? session : null;
}

export async function GET() {
  if (!(await superAdmin())) return json({ error: "Forbidden" }, 403);
  return json({ passkeys: await listPasskeys() });
}

export async function POST(req: NextRequest) {
  if (!(await superAdmin())) return json({ error: "Forbidden" }, 403);
  const rp = relyingPartyFor(req);
  if (!rp) return json({ error: "Passkeys are not available on this address." }, 400);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  if (body.action === "options") return json({ options: await passkeyRegistrationOptions(rp) });
  if (body.action === "register") {
    const result = await completePasskeyRegistration(rp, body.response, body.label);
    if (!result.ok) return json({ error: result.error }, result.status);
    return json({ ok: true, passkeys: await listPasskeys() });
  }
  return json({ error: "Unknown request." }, 400);
}

export async function DELETE(req: NextRequest) {
  if (!(await superAdmin())) return json({ error: "Forbidden" }, 403);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const removed = await removePasskey(String(body.id || ""));
  if (!removed) return json({ error: "Passkey not found." }, 404);
  return json({ ok: true, passkeys: await listPasskeys() });
}
