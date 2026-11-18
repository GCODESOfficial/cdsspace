import { NextRequest, NextResponse } from "next/server";
import { cancelExpiredInvoices } from "@/lib/finance/invoice-auto-cancel";
import { cronRequestAllowed } from "@/lib/security/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(req: NextRequest) {
  // Shared so that a missing secret fails shut in production here and
  // everywhere else at once. See src/lib/security/cron-auth.ts.
  return cronRequestAllowed(req);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  try {
    const result = await cancelExpiredInvoices({
      dryRun: new URL(req.url).searchParams.get("dryRun") === "1",
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Invoice sweep failed." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
