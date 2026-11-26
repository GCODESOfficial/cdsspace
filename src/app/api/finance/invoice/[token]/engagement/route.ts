import { NextRequest, NextResponse } from "next/server";
import { recordInvoiceEngagement } from "@/lib/invoice-views";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * The reading beacon from a public invoice page. It can only lengthen a visit
 * that belongs to this invoice's link and is under 12 hours old, so it cannot
 * be used to touch any other record.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const body = await req.json().catch(() => ({} as Record<string, unknown>));
  const visitId = String(body.visitId || "");
  if (!token || token.length > 120 || !UUID.test(visitId)) return new NextResponse(null, { status: 204 });
  if (!checkIntelligenceRateLimit(`invoice-beacon:${visitId}`, 600, 60 * 60_000).allowed) return new NextResponse(null, { status: 204 });
  await recordInvoiceEngagement({
    token,
    visitId,
    seconds: Number(body.seconds) || 0,
    depth: Number(body.depth) || 0,
    timezone: typeof body.timezone === "string" ? body.timezone : "",
    language: typeof body.language === "string" ? body.language : "",
    screen: typeof body.screen === "string" ? body.screen : "",
  });
  return new NextResponse(null, { status: 204 });
}
