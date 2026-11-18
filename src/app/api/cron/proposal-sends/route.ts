import { NextRequest, NextResponse } from "next/server";
import { runDueProposalSends } from "@/lib/proposal-schedule";
import { cronRequestAllowed } from "@/lib/security/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Sends proposals whose moment has come.
 *
 * A proposal is scheduled for the hour the recipient company opens, which is
 * usually an hour nobody here is working. Ordinary admin traffic sends due
 * proposals too, so a missed schedule delays a send rather than losing it, but
 * the whole point is that it goes out without anyone being awake.
 */
function authorized(req: NextRequest) {
  // Shared so that a missing secret fails shut in production here and
  // everywhere else at once. See src/lib/security/cron-auth.ts.
  return cronRequestAllowed(req);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const limit = Number(new URL(req.url).searchParams.get("limit") || 10);
  const result = await runDueProposalSends({ limit: Number.isFinite(limit) ? limit : 10 });
  return NextResponse.json({ ok: true, ...result });
}

export async function POST(req: NextRequest) {
  return GET(req);
}
