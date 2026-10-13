import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The detailed reading behind the dashboard's traffic cards.
 *
 * Every breakdown is grouped in Postgres over one window, so the page costs a
 * handful of index reads rather than a table scan per panel. The window is the
 * only thing the caller chooses.
 */
const WINDOWS: Record<string, string> = {
  "24h": "24 hours",
  "7d": "7 days",
  "30d": "30 days",
  "90d": "90 days",
  all: "100 years",
};

export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, "dashboard");
  if (denied) return denied;

  const requested = String(req.nextUrl.searchParams.get("window") || "30d");
  const window = WINDOWS[requested] ? requested : "30d";
  const interval = WINDOWS[window];
  const since = `now() - interval '${interval}'`;

  // A grouped count of one column, newest-heaviest first. Written once so
  // every breakdown on the page is read exactly the same way.
  const breakdown = (column: string, limit = 12) =>
    glashQuery<{ label: string; visitors: string; views: string }>(
      // An empty value keeps its own marker rather than becoming the word
      // "Unknown" in the data: what it means differs per panel, and the page
      // says so in the panel's own language.
      `select coalesce(nullif(trim(${column}), ''), '') as label,
              count(distinct visitor_hash)::text as visitors,
              count(*)::text as views
         from public.traffic_events
        where occurred_at >= ${since}
        group by 1
        order by count(distinct visitor_hash) desc, 1
        limit ${limit}`,
    ).catch(() => []);

  try {
    const [totals, countries, devices, browsers, systems, pages, referrers, series] = await Promise.all([
      glashMaybeOne<{
        views: string; visitors: string; countries: string; live_now: string;
        views_prev: string; visitors_prev: string;
      }>(
        `select
           count(*) filter (where occurred_at >= ${since})::text as views,
           count(distinct visitor_hash) filter (where occurred_at >= ${since})::text as visitors,
           count(distinct country) filter (where occurred_at >= ${since} and country is not null)::text as countries,
           count(distinct visitor_hash) filter (where occurred_at >= now() - interval '5 minutes')::text as live_now,
           -- The window before this one, so each number can be read as a change.
           count(*) filter (where occurred_at >= ${since} - interval '${interval}' and occurred_at < ${since})::text as views_prev,
           count(distinct visitor_hash) filter (where occurred_at >= ${since} - interval '${interval}' and occurred_at < ${since})::text as visitors_prev
         from public.traffic_events`,
      ),
      breakdown("country", 60),
      breakdown("device_type", 6),
      breakdown("browser", 10),
      breakdown("os", 10),
      breakdown("path", 15),
      breakdown("referrer_host", 12),
      glashQuery<{ bucket: string; views: string; visitors: string }>(
        window === "24h"
          ? `select to_char(d.bucket, 'YYYY-MM-DD"T"HH24:00') as bucket,
                    count(e.id)::text as views,
                    count(distinct e.visitor_hash)::text as visitors
               from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') as d(bucket)
               left join public.traffic_events e
                      on e.occurred_at >= d.bucket and e.occurred_at < d.bucket + interval '1 hour'
              group by d.bucket order by d.bucket`
          : `select to_char(d.bucket, 'YYYY-MM-DD') as bucket,
                    count(e.id)::text as views,
                    count(distinct e.visitor_hash)::text as visitors
               from generate_series((now() at time zone 'utc')::date - (case when $1 = '7d' then 6 when $1 = '90d' then 89 else 29 end),
                                    (now() at time zone 'utc')::date, interval '1 day') as d(bucket)
               left join public.traffic_events e
                      on e.occurred_at >= d.bucket and e.occurred_at < d.bucket + interval '1 day'
              group by d.bucket order by d.bucket`,
        window === "24h" ? [] : [window],
      ).catch(() => []),
    ]);

    const n = (value: string | undefined) => Number(value || 0);
    const rows = (list: Array<{ label: string; visitors: string; views: string }>) =>
      list.map((row) => ({ label: row.label, visitors: n(row.visitors), views: n(row.views) }));

    return NextResponse.json(
      {
        ok: true,
        window,
        totals: {
          views: n(totals?.views),
          visitors: n(totals?.visitors),
          countries: n(totals?.countries),
          liveNow: n(totals?.live_now),
          viewsPrevious: n(totals?.views_prev),
          visitorsPrevious: n(totals?.visitors_prev),
        },
        countries: rows(countries),
        devices: rows(devices),
        browsers: rows(browsers),
        systems: rows(systems),
        pages: rows(pages),
        referrers: rows(referrers),
        series: series.map((row) => ({ bucket: row.bucket, views: n(row.views), visitors: n(row.visitors) })),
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
