import { NextResponse } from "next/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getAdminSession } from "@/lib/admin-session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Website traffic, counted from the events table.
 *
 * Everything is aggregated in one round trip in Postgres rather than by
 * reading every row into Node, which is what the previous version did: it
 * selected the whole table and counted in JavaScript, so it could only ever
 * have worked while the table was tiny.
 */
export async function GET() {
  // Visitor numbers, where they are and what they read are our figures, not
  // public ones. This answered anybody who asked for it.
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const totals = await glashMaybeOne<{
      page_views: string; visitors: string; views_7d: string; visitors_7d: string;
      views_24h: string; countries: string; live_now: string;
    }>(
      `select
         count(*)::text                                                              as page_views,
         count(distinct visitor_hash)::text                                          as visitors,
         count(*) filter (where occurred_at >= now() - interval '7 days')::text      as views_7d,
         count(distinct visitor_hash) filter (where occurred_at >= now() - interval '7 days')::text as visitors_7d,
         count(*) filter (where occurred_at >= now() - interval '24 hours')::text    as views_24h,
         count(distinct country) filter (where country is not null)::text            as countries,
         count(distinct visitor_hash) filter (where occurred_at >= now() - interval '5 minutes')::text as live_now
       from public.traffic_events`,
    );

    const countries = await glashQuery<{ country: string; visitors: string; views: string }>(
      `select country, count(distinct visitor_hash)::text as visitors, count(*)::text as views
         from public.traffic_events
        where country is not null
        group by country
        order by count(distinct visitor_hash) desc, country`,
    );

    // A day with no visits still has to appear, or the series misleads.
    const series = await glashQuery<{ day: string; views: string; visitors: string }>(
      `select to_char(d.day, 'YYYY-MM-DD') as day,
              count(e.id)::text as views,
              count(distinct e.visitor_hash)::text as visitors
         from generate_series((now() at time zone 'utc')::date - 6, (now() at time zone 'utc')::date, interval '1 day') as d(day)
         left join public.traffic_events e
                on e.occurred_at >= d.day and e.occurred_at < d.day + interval '1 day'
        group by d.day
        order by d.day`,
    );

    const number = (value: string | undefined) => Number(value || 0);

    return NextResponse.json(
      {
        ok: true,
        total: number(totals?.page_views),
        visitors: number(totals?.visitors),
        last7Views: number(totals?.views_7d),
        last7Visitors: number(totals?.visitors_7d),
        last24hViews: number(totals?.views_24h),
        liveNow: number(totals?.live_now),
        countryCount: number(totals?.countries),
        countries: countries.map((row) => ({ name: row.country, count: number(row.visitors), views: number(row.views) })),
        last7days: series.map((row) => ({ date: row.day, count: number(row.views), visitors: number(row.visitors) })),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "Traffic could not be read." },
      { status: 500 },
    );
  }
}
