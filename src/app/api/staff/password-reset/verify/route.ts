import { NextRequest, NextResponse } from "next/server";

import { clientRequestContext } from "@/lib/client-login-security";
import { completeStaffPasswordReset } from "@/lib/security/staff-password-reset";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };

// Step two: spend the code and set the new password.
//
// A correct code also clears the twelve hour password lock, which is the whole
// point of the flow: the person signs in now, not tomorrow morning.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const context = await clientRequestContext();

  const result = await completeStaffPasswordReset({
    identifier: typeof body?.identifier === "string" ? body.identifier : "",
    otp: typeof body?.otp === "string" ? body.otp : "",
    password: typeof body?.password === "string" ? body.password : "",
    networkHash: context.ipHash,
  });

  return NextResponse.json(result, { status: result.ok ? 200 : 400, headers: noStore });
}
