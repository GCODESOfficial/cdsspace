import { NextRequest, NextResponse } from "next/server";
import { glashQuery } from "@/lib/glashdb/postgres";
import { countryFromHeaders, deviceFromHeaders, looksLikeBot, referrerHost, visitPath, visitorHash } from "@/lib/traffic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Records one page view.
 *
 * The browser sends only the path it is on. Country and visitor come from the
 * request itself, so neither can be faked by whoever is calling, and no raw
 * address is ever stored.
 *
 * It always answers 200: a visit that cannot be recorded is not a problem the
 * visitor should see, and a beacon that fails must never affect the page.
 */
export async function POST(req: NextRequest) {
  try {
    if (looksLikeBot(req.headers)) return NextResponse.json({ ok: true, counted: false });

    const visitor = visitorHash(req.headers);
    if (!visitor) return NextResponse.json({ ok: true, counted: false });

    const body = await req.json().catch(() => ({}));
    const device = deviceFromHeaders(req.headers);
    await glashQuery(
      `insert into public.traffic_events
         (country, path, referrer_host, visitor_hash, device_type, browser, os)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [
        countryFromHeaders(req.headers), visitPath(body?.path), referrerHost(body?.referrer), visitor,
        device.deviceType, device.browser, device.os,
      ],
    );
    return NextResponse.json({ ok: true, counted: true });
  } catch {
    return NextResponse.json({ ok: true, counted: false });
  }
}
