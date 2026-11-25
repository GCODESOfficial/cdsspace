import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { glashQuery } from "@/lib/glashdb/postgres";

/**
 * Every individual opening of one proposal or invoice.
 *
 * The analytics table summarises: opened twice, fifteen percent, from
 * Onitsha. Those are the right numbers for a list and the wrong ones for a
 * decision. Whether to ring somebody depends on which of the two openings
 * was the long one, whether the second was a different device in a different
 * city, and whether it was a person at all or a link preview from a mail
 * scanner.
 *
 * One thing is not here and cannot be: the viewer's IP address. It is not
 * stored. What is kept is a one way hash of it, which is what lets two visits
 * from one device be counted as one visitor without holding the address
 * itself. The city, region, country and network were worked out from the
 * address at the moment of the visit and kept in its place.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const { denied, session } = await requireAdmin(req, "analytics");
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const id = String(req.nextUrl.searchParams.get("id") || "");
  const kind = String(req.nextUrl.searchParams.get("kind") || "proposal");
  if (!UUID.test(id)) return NextResponse.json({ ok: false, error: "Invalid record." }, { status: 400 });
  if (kind !== "proposal" && kind !== "invoice") {
    return NextResponse.json({ ok: false, error: "Unknown kind." }, { status: 400 });
  }

  // The table and its key column are chosen here, never taken from the
  // request, so neither can be pointed at anything else.
  const table = kind === "proposal" ? "deal_proposal_views" : "invoice_views";
  const column = kind === "proposal" ? "proposal_id" : "invoice_id";

  const visits = await glashQuery<Record<string, unknown>>(
    `select id::text, kind, viewed_at::text, last_seen_at::text, seconds_active, max_depth,
            device_type, os_name, browser_name, bot_name, visitor_key,
            city, region, country, country_code, network, timezone, language, screen, referrer
       from public.${table}
      where ${column} = $1::uuid
      order by viewed_at desc
      limit 200`,
    [id],
  ).catch(() => []);

  // Which opening belongs to which device, so a reader can see that the same
  // person came back rather than that two people looked once.
  const byVisitor = new Map<string, number>();
  for (const visit of visits) {
    const key = String(visit.visitor_key || "");
    if (key) byVisitor.set(key, (byVisitor.get(key) || 0) + 1);
  }

  type Shaped = Record<string, unknown> & {
    visitor_label: string | null;
    visits_from_this_device: number;
    is_person: boolean;
  };

  const shaped: Shaped[] = visits.map((visit) => {
    const key = String(visit.visitor_key || "");
    return {
      ...visit,
      // Never the hash itself, which is useless to read and is only here to
      // group visits. A short label is enough to say "this device again".
      visitor_label: key ? `Device ${key.slice(0, 6).toUpperCase()}` : null,
      visits_from_this_device: key ? byVisitor.get(key) || 1 : 1,
      is_person: !visit.bot_name,
    };
  });

  const people = shaped.filter((visit) => visit.is_person && visit.kind === "client");
  return NextResponse.json({
    ok: true,
    visits: shaped,
    summary: {
      total: shaped.length,
      people: people.length,
      machines: shaped.filter((visit) => !visit.is_person).length,
      devices: new Set(people.map((visit) => visit.visitor_key).filter(Boolean)).size,
      places: new Set(people.map((visit) => [visit.city, visit.country].filter(Boolean).join(", ")).filter(Boolean)).size,
      longest_seconds: people.reduce((most, visit) => Math.max(most, Number(visit.seconds_active) || 0), 0),
      deepest: people.reduce((most, visit) => Math.max(most, Number(visit.max_depth) || 0), 0),
    },
    // Said here rather than left for somebody to wonder about.
    ip_note: "The IP address is not stored. The city, region, country and network below were worked out from it when the page was opened, and a one way hash of it is what links repeat visits from the same device.",
  }, { headers: { "Cache-Control": "private, no-store" } });
}
