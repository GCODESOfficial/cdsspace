import { NextResponse } from "next/server";
import { getCreateActorFromRequest, publicCreateActor } from "@/lib/create-platform/session";
import { loadCreateDashboardData } from "@/lib/create-platform/server";
import { liteCreations, wantsLite } from "@/lib/create-platform/lite";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const actor = await getCreateActorFromRequest(request);
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  if (!actor) return NextResponse.json({ ok: false, authenticated: false }, { status: 401, headers });
  const full = await loadCreateDashboardData(actor);
  // The app asks for lite lists: image results stay out until a creation is opened.
  const data = wantsLite(request) ? { ...full, recentCreations: await liteCreations(full.recentCreations) } : full;
  return NextResponse.json({ ok: true, authenticated: true, actor: publicCreateActor(actor), data }, { headers });
}
