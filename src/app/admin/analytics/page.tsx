"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Globe, Loader2, MonitorSmartphone, RefreshCw, TrendingUp, Users } from "lucide-react";

/**
 * Website analytics in detail.
 *
 * The dashboard cards answer "how much"; this answers "who, where and on
 * what". Everything is counted from the same page-view events, so a number
 * here always reconciles with the card that opened it.
 */

type Row = { label: string; visitors: number; views: number };
type Point = { bucket: string; views: number; visitors: number };
type Payload = {
  window: string;
  totals: { views: number; visitors: number; countries: number; liveNow: number; viewsPrevious: number; visitorsPrevious: number };
  countries: Row[]; devices: Row[]; browsers: Row[]; systems: Row[]; pages: Row[]; referrers: Row[];
  series: Point[];
};

const WINDOWS: Array<{ value: string; label: string }> = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "all", label: "All time" },
];

// Validated for colour-vision separation against the light chart surface.
const INK = "#07133B";
const BLUE = "#0A4FE8";
const GREEN = "#059669";
const ORANGE = "#EA580C";
const DEVICE_COLOUR: Record<string, string> = { desktop: BLUE, mobile: GREEN, tablet: ORANGE };

const REGION = typeof Intl !== "undefined" && "DisplayNames" in Intl
  ? new Intl.DisplayNames(["en"], { type: "region" })
  : null;

/** "NG" reads as Nigeria; anything that is not a country code is left alone. */
function countryName(code: string) {
  if (!/^[A-Z]{2}$/.test(code)) return code;
  try { return REGION?.of(code) || code; } catch { return code; }
}

/**
 * What an empty value means, in the words of the panel it sits in.
 *
 * "Unknown" everywhere told the reader nothing: a visit with no referrer is a
 * direct visit, which is a finding, while a visit with no country is a gap in
 * what the host reported. Each panel names its own case.
 */
const UNSPECIFIED: Record<string, string> = {
  countries: "Country not reported by the host",
  devices: "Device not reported",
  browsers: "Browser not reported",
  systems: "System not reported",
  pages: "Path not recorded",
  referrers: "Direct visit, typed or from a link with no referrer",
};

function changeLabel(current: number, previous: number) {
  if (!previous) return current > 0 ? "new in this period" : "no visits yet";
  const delta = Math.round(((current - previous) / previous) * 100);
  if (delta === 0) return "level with the period before";
  return `${delta > 0 ? "up" : "down"} ${Math.abs(delta)}% on the period before`;
}

/** A headline number with the change beneath it, which is what it is read for. */
function Tile({ icon, label, value, note, tone }: { icon: React.ReactNode; label: string; value: string; note?: string; tone: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <span className="grid h-9 w-9 place-items-center rounded-xl" style={{ background: `${tone}14`, color: tone }}>{icon}</span>
      <p className="mt-3 text-2xl font-bold tabular-nums text-[#07133B]">{value}</p>
      <p className="mt-0.5 text-[12.5px] text-slate-500">{label}</p>
      {note && <p className="mt-1 text-[11px] text-slate-400">{note}</p>}
    </div>
  );
}

/**
 * Page views over the window.
 *
 * One series, so it carries no legend: the panel title names it. The area is
 * the brand blue at low opacity under a 2px line, with a crosshair that reads
 * the nearest point.
 */
function TimeSeries({ points, hourly }: { points: Point[]; hourly: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 760;
  const height = 200;
  const padding = { top: 12, right: 12, bottom: 22, left: 34 };
  const peak = Math.max(1, ...points.map((point) => point.views));
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const x = (index: number) => padding.left + (points.length <= 1 ? plotWidth / 2 : (index / (points.length - 1)) * plotWidth);
  const y = (value: number) => padding.top + plotHeight - (value / peak) * plotHeight;

  const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.views).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1).toFixed(1)},${padding.top + plotHeight} L${x(0).toFixed(1)},${padding.top + plotHeight} Z`;
  const label = (bucket: string) => (hourly ? `${bucket.slice(11, 16)}` : bucket.slice(5).replace("-", "/"));
  const active = hover === null ? null : points[hover];

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        role="img"
        aria-label={`Page views per ${hourly ? "hour" : "day"}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const position = ((event.clientX - box.left) / box.width) * width;
          const index = Math.round(((position - padding.left) / plotWidth) * (points.length - 1));
          setHover(Math.min(points.length - 1, Math.max(0, index)));
        }}
      >
        {[0, 0.5, 1].map((step) => (
          <g key={step}>
            <line x1={padding.left} x2={width - padding.right} y1={y(peak * step)} y2={y(peak * step)} stroke="#E8EDF6" strokeWidth={1} />
            <text x={padding.left - 6} y={y(peak * step) + 3} textAnchor="end" fontSize="9" fill="#94A3B8">{Math.round(peak * step)}</text>
          </g>
        ))}
        <path d={area} fill={BLUE} opacity={0.08} />
        <path d={line} fill="none" stroke={BLUE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {active && (
          <g>
            <line x1={x(hover!)} x2={x(hover!)} y1={padding.top} y2={padding.top + plotHeight} stroke={BLUE} strokeWidth={1} opacity={0.35} />
            <circle cx={x(hover!)} cy={y(active.views)} r={4.5} fill={BLUE} stroke="#fff" strokeWidth={2} />
          </g>
        )}
        {points.map((point, index) => (
          index % Math.ceil(points.length / 7) === 0 ? (
            <text key={point.bucket} x={x(index)} y={height - 6} textAnchor="middle" fontSize="9" fill="#94A3B8">{label(point.bucket)}</text>
          ) : null
        ))}
      </svg>
      {active && (
        <div className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 rounded-lg bg-[#07133B] px-2.5 py-1.5 text-[11px] text-white shadow-lg">
          <span className="font-semibold">{label(active.bucket)}</span>
          <span className="ml-2 tabular-nums">{active.views} views</span>
          <span className="ml-2 text-white/70 tabular-nums">{active.visitors} visitors</span>
        </div>
      )}
    </div>
  );
}

/** A ranked list. The bar carries the magnitude, the number is always written. */
function RankedList({
  title, rows, empty, unspecified, colourFor, renderLabel,
}: {
  title: string;
  rows: Row[];
  empty: string;
  /** What a blank value means here, said plainly. */
  unspecified: string;
  colourFor?: (row: Row) => string;
  renderLabel?: (row: Row) => string;
}) {
  const peak = Math.max(1, ...rows.map((row) => row.visitors));
  const totalVisitors = rows.reduce((sum, row) => sum + row.visitors, 0);
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="text-[13.5px] font-semibold text-[#07133B]">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-3 text-[12px] text-slate-400">{empty}</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {rows.map((row) => {
            const blank = !row.label;
            const name = blank ? unspecified : renderLabel ? renderLabel(row) : row.label;
            const share = totalVisitors > 0 ? Math.round((row.visitors / totalVisitors) * 100) : 0;
            return (
              <li key={row.label || "unspecified"}>
                <div className="flex items-baseline justify-between gap-3">
                  <span className={`min-w-0 truncate text-[12.5px] ${blank ? "italic text-slate-400" : "text-slate-600"}`} title={name}>{name}</span>
                  {/* Every row is read exactly: how many people, how many page
                      views they made, and what share of this panel they are. */}
                  <span className="shrink-0 text-[11.5px] tabular-nums text-slate-500">
                    <span className="font-semibold text-[#07133B]">{row.visitors.toLocaleString()}</span>
                    {row.visitors === 1 ? " visitor" : " visitors"}
                    <span className="text-slate-400"> · {row.views.toLocaleString()} {row.views === 1 ? "view" : "views"} · {share}%</span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(2, (row.visitors / peak) * 100)}%`,
                      background: blank ? "#CBD5E1" : colourFor?.(row) || BLUE,
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default function TrafficAnalyticsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [window_, setWindow] = useState("30d");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const response = await fetch(`/api/admin/analytics/traffic?window=${encodeURIComponent(window_)}`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Analytics could not be loaded.");
      setData(payload);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Analytics could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [window_]);

  useEffect(() => { void load(); }, [load]);

  // Kept close to live, and paused while the tab is in the background.
  useEffect(() => {
    const timer = globalThis.setInterval(() => { if (!document.hidden) void load(true); }, 20_000);
    return () => globalThis.clearInterval(timer);
  }, [load]);

  const totals = data?.totals;
  const deviceRows = useMemo(
    () => (data?.devices || []).map((row) => ({ ...row, label: row.label.charAt(0).toUpperCase() + row.label.slice(1) })),
    [data?.devices],
  );

  return (
    <main className="mx-auto max-w-[1400px] p-4 sm:p-7 lg:p-9">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/admin" className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-[#0A4FE8]">
          <ArrowLeft className="h-4 w-4" /> Dashboard
        </Link>
        <div className="flex flex-wrap items-center gap-1.5">
          {WINDOWS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setWindow(option.value)}
              className={`h-9 rounded-xl px-3 text-[12px] font-semibold transition ${
                window_ === option.value ? "bg-[#0A4FE8] text-white" : "border border-slate-200 bg-white text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
              }`}
            >
              {option.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => void load()}
            className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
            title="Refresh"
            aria-label="Refresh"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      <header className="mt-4">
        <h1 className="text-2xl font-bold text-[#07133B]">Website analytics</h1>
        <p className="mt-1 text-sm text-slate-500">
          Page views on the public site, counted without storing a visitor&apos;s address.
          {totals && totals.liveNow > 0 ? (
            <span className="ml-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11.5px] font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden />
              {totals.liveNow} reading now
            </span>
          ) : null}
        </p>
      </header>

      {error && <p className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}

      {loading && !data ? (
        <div className="mt-8 grid min-h-64 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : data && totals ? (
        <>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Tile icon={<TrendingUp className="h-4.5 w-4.5" />} label="Page views" value={totals.views.toLocaleString()} note={changeLabel(totals.views, totals.viewsPrevious)} tone={BLUE} />
            <Tile icon={<Users className="h-4.5 w-4.5" />} label="Visitors" value={totals.visitors.toLocaleString()} note={changeLabel(totals.visitors, totals.visitorsPrevious)} tone={GREEN} />
            <Tile icon={<Globe className="h-4.5 w-4.5" />} label="Countries" value={totals.countries.toLocaleString()} note="Read from the edge, never the browser" tone={ORANGE} />
            <Tile icon={<MonitorSmartphone className="h-4.5 w-4.5" />} label="Reading now" value={totals.liveNow.toLocaleString()} note="Visitors in the last five minutes" tone={INK} />
          </div>

          <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <h2 className="text-[13.5px] font-semibold text-[#07133B]">Page views per {window_ === "24h" ? "hour" : "day"}</h2>
            {data.series.length ? (
              <div className="mt-2"><TimeSeries points={data.series} hourly={window_ === "24h"} /></div>
            ) : (
              <p className="mt-3 text-[12px] text-slate-400">No visits recorded in this period yet.</p>
            )}
          </section>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <RankedList
              title="Countries"
              unspecified={UNSPECIFIED.countries}
              rows={data.countries}
              empty="No countries recorded yet."
              renderLabel={(row) => countryName(row.label)}
            />
            <RankedList
              title="Devices"
              unspecified={UNSPECIFIED.devices}
              rows={deviceRows}
              empty="No devices recorded yet."
              colourFor={(row) => DEVICE_COLOUR[row.label.toLowerCase()] || BLUE}
            />
            <RankedList title="Browsers"
              unspecified={UNSPECIFIED.browsers} rows={data.browsers} empty="No browsers recorded yet." />
            <RankedList title="Operating systems"
              unspecified={UNSPECIFIED.systems} rows={data.systems} empty="No systems recorded yet." />
            <RankedList title="Most read pages"
              unspecified={UNSPECIFIED.pages} rows={data.pages} empty="No pages recorded yet." />
            <RankedList title="Where visitors came from"
              unspecified={UNSPECIFIED.referrers} rows={data.referrers} empty="No referrers recorded yet. Direct visits carry none." />
          </div>

          <p className="mt-4 text-[11.5px] text-slate-400">
            Counts exclude crawlers and signed-in areas, and a visitor is a daily salted hash rather than an address.
          </p>
        </>
      ) : null}
    </main>
  );
}
