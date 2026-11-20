import { NextResponse } from "next/server";

import { getTeamSession } from "@/lib/team-auth";
import { biodataStanding } from "@/lib/team-biodata";

/**
 * Whether this person still owes their biodata.
 *
 * Deliberately tiny and separate from the record itself, because the team
 * layout asks for it on every page and must not pull somebody's national
 * identification number and bank details into a page that has no use for
 * them.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const standing = await biodataStanding(session.id);
  return NextResponse.json({ ok: true, ...standing }, { headers: { "Cache-Control": "private, no-store" } });
}
