import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { buildFinanceInsights } from "@/lib/finance/insights";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The analysis behind the finance page.
 *
 * Computed in Postgres against the ledger rather than in the browser, so two
 * people reading the same period see the same numbers and the figures can be
 * reproduced later for a reconciliation.
 */
export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, "finance");
  if (denied) return denied;

  const from = String(req.nextUrl.searchParams.get("from") || "");
  const to = String(req.nextUrl.searchParams.get("to") || "");
  if (!DATE.test(from) || !DATE.test(to)) {
    return NextResponse.json({ error: "Give a from and to date." }, { status: 400 });
  }

  try {
    const insights = await buildFinanceInsights(from, to);
    return NextResponse.json({ ok: true, insights }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[finance/insights]", error);
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "The analysis could not be built." },
      { status: 500 },
    );
  }
}
