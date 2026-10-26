import { NextRequest, NextResponse } from "next/server";
import { runDueProposalSends } from "@/lib/proposal-schedule";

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
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  return (req.headers.get("authorization") || "") === `Bearer ${secret}`;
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
