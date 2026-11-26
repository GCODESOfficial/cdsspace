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
    const [totals, countries, devices, browsers, systems, pages, referrers, series, today, hourly, liveRows, entry] = await Promise.all([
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

      // The last 24 hours, always, whichever window the page is showing. The
      // question "what happened today" is asked constantly and should never
      // cost a second trip.
      glashMaybeOne<{
        views: string; visitors: string; countries: string; pages: string;
        views_prev: string; visitors_prev: string; live_now: string; live_hour: string;
      }>(
        `select
           count(*) filter (where occurred_at >= now() - interval '24 hours')::text as views,
           count(distinct visitor_hash) filter (where occurred_at >= now() - interval '24 hours')::text as visitors,
           count(distinct country) filter (where occurred_at >= now() - interval '24 hours' and country is not null)::text as countries,
           count(distinct path) filter (where occurred_at >= now() - interval '24 hours' and path is not null)::text as pages,
           count(*) filter (where occurred_at >= now() - interval '48 hours' and occurred_at < now() - interval '24 hours')::text as views_prev,
           count(distinct visitor_hash) filter (where occurred_at >= now() - interval '48 hours' and occurred_at < now() - interval '24 hours')::text as visitors_prev,
           count(distinct visitor_hash) filter (where occurred_at >= now() - interval '5 minutes')::text as live_now,
           count(distinct visitor_hash) filter (where occurred_at >= now() - interval '1 hour')::text as live_hour
         from public.traffic_events`,
      ).catch(() => null),

      // Hour by hour across the last 24, so the shape of a day is readable
      // even when the page is showing a month.
      glashQuery<{ bucket: string; views: string; visitors: string }>(
        `select to_char(d.bucket, 'YYYY-MM-DD"T"HH24:00') as bucket,
                count(e.id)::text as views,
                count(distinct e.visitor_hash)::text as visitors
           from generate_series(date_trunc('hour', now()) - interval '23 hours', date_trunc('hour', now()), interval '1 hour') as d(bucket)
           left join public.traffic_events e
                  on e.occurred_at >= d.bucket and e.occurred_at < d.bucket + interval '1 hour'
          group by d.bucket order by d.bucket`,
      ).catch(() => []),

      // Who is on the site right now: one row per reader, newest first, with
      // the page they are on. Capped, because this is a glance and not a log.
      glashQuery<{ path: string; country: string; device_type: string; browser: string; seen_at: string }>(
        `select distinct on (visitor_hash)
                coalesce(path, '') as path,
                coalesce(country, '') as country,
                coalesce(device_type, '') as device_type,
                coalesce(browser, '') as browser,
                occurred_at as seen_at
           from public.traffic_events
          where occurred_at >= now() - interval '5 minutes'
          order by visitor_hash, occurred_at desc
          limit 40`,
      ).catch(() => []),

      // The first page of each visitor's day: where the site is actually
      // being entered, which is a different question from what is most read.
      glashQuery<{ label: string; visitors: string; views: string }>(
        `select coalesce(nullif(trim(first_path), ''), '') as label,
                count(*)::text as visitors,
                count(*)::text as views
           from (
             select distinct on (visitor_hash) visitor_hash, path as first_path
               from public.traffic_events
              where occurred_at >= ${since}
              order by visitor_hash, occurred_at asc
           ) entries
          group by 1 order by count(*) desc limit 10`,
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
        // The last 24 hours, independent of the chosen window.
        today: {
          views: n(today?.views),
          visitors: n(today?.visitors),
          countries: n(today?.countries),
          pages: n(today?.pages),
          viewsPrevious: n(today?.views_prev),
          visitorsPrevious: n(today?.visitors_prev),
          liveNow: n(today?.live_now),
          liveHour: n(today?.live_hour),
        },
        hourly: hourly.map((row) => ({ bucket: row.bucket, views: n(row.views), visitors: n(row.visitors) })),
        live: liveRows.map((row) => ({
          path: row.path,
          country: row.country,
          device: row.device_type,
          browser: row.browser,
          seenAt: new Date(row.seen_at).toISOString(),
        })),
        entryPages: rows(entry),
        generatedAt: new Date().toISOString(),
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
