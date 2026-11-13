import { NextRequest, NextResponse } from "next/server";

import { clientRequestContext } from "@/lib/client-login-security";
import { startStaffPasswordReset } from "@/lib/security/staff-password-reset";
import { BLOCKED_EMAIL_MESSAGE, isBlockedEmail } from "@/lib/security/email-blocklist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// Step one of staff password recovery: ask for a code.
//
// The answer is the same whether or not the account exists, so this endpoint
// cannot be used to find out who works here.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const identifier = typeof body?.identifier === "string" ? body.identifier : "";

  if (identifier.includes("@") && isBlockedEmail(identifier)) {
    return NextResponse.json({ ok: false, error: BLOCKED_EMAIL_MESSAGE }, { status: 403, headers: noStore });
  }

  const context = await clientRequestContext();
  const result = await startStaffPasswordReset({ identifier, networkHash: context.ipHash });
  return NextResponse.json(result, { status: result.ok ? 200 : 400, headers: noStore });
}
