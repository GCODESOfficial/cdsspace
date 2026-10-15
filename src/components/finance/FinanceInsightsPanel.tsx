"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Eye, Loader2, Scissors, TrendingUp } from "lucide-react";

/**
 * What the year's figures mean, not just what they are.
 *
 * Totals answer "how much"; this answers "what should we do about it". Every
 * panel is read from the ledger and carries the figure it rests on, so a point
 * made here can be checked against rows rather than taken on trust.
 */

type MoneyPoint = { label: string; value: number; share: number; count: number };
type CategoryPoint = MoneyPoint & { trend: number };
type TrendPoint = { month: string; tradingRevenue: number; financing: number; expenses: number; netTrading: number; netCash: number };
type Recommendation = { kind: "push" | "cut" | "risk" | "watch"; title: string; detail: string; evidence: string };

type Insights = {
  revenueByClient: MoneyPoint[];
  revenueByService: MoneyPoint[];
  expensesByCategory: CategoryPoint[];
  trend: TrendPoint[];
  concentration: { topClientShare: number; topClient: string | null; clientCount: number };
  receivables: { outstanding: number; overdue: number; oldestDays: number };
  burn: { monthlyAverage: number; monthsOfCover: number | null };
  recommendations: Recommendation[];
};

// The validated chart palette: brand blue for earnings, green for cash kept,
// orange for money going out.
const BLUE = "#0A4FE8";
const GREEN = "#059669";
const ORANGE = "#EA580C";

const KIND_STYLE: Record<Recommendation["kind"], { label: string; icon: typeof TrendingUp; tone: string }> = {
  push: { label: "Push harder", icon: TrendingUp, tone: "border-emerald-200 bg-emerald-50 text-emerald-800" },
  cut: { label: "Cut back", icon: Scissors, tone: "border-amber-200 bg-amber-50 text-amber-900" },
  risk: { label: "Risk", icon: AlertTriangle, tone: "border-rose-200 bg-rose-50 text-rose-800" },
  watch: { label: "Keep an eye on", icon: Eye, tone: "border-slate-200 bg-slate-50 text-slate-700" },
};

/** A ranked list where the bar carries the size and the number is always written. */
function RankedBars({
  title,
  subtitle,
  rows,
  fmt,
  colour = BLUE,
  showTrend = false,
}: {
  title: string;
  subtitle: string;
  rows: Array<MoneyPoint & { trend?: number }>;
  fmt: (value: number) => string;
  colour?: string;
  showTrend?: boolean;
}) {
  const peak = Math.max(1, ...rows.map((row) => row.value));
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h3 className="text-[14px] font-bold text-[#0D1B39]">{title}</h3>
      <p className="mt-0.5 text-[11.5px] text-slate-500">{subtitle}</p>
      {rows.length === 0 ? (
        <p className="mt-4 text-[12px] text-slate-400">Nothing recorded in this period.</p>
      ) : (
        <ul className="mt-4 space-y-3">
          {rows.map((row) => (
            <li key={row.label}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-[12.5px] text-slate-700" title={row.label}>{row.label}</span>
                <span className="shrink-0 text-[11.5px] tabular-nums text-slate-500">
                  <span className="font-semibold text-[#0D1B39]">{fmt(row.value)}</span>
                  <span className="text-slate-400"> · {row.share}%</span>
                  {showTrend && typeof row.trend === "number" && row.trend !== 0 && (
                    <span className={row.trend > 0 ? "text-rose-600" : "text-emerald-600"}>
                      {" "}{row.trend > 0 ? "+" : ""}{row.trend}%
                    </span>
                  )}
                </span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full" style={{ width: `${Math.max(2, (row.value / peak) * 100)}%`, background: colour }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Money in against money out, month by month.
 *
 * Two series with a legend, because the comparison is the whole point: the
 * gap between the bars is what the loans have been covering.
 */
function MonthlyChart({ points, fmt }: { points: TrendPoint[]; fmt: (value: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return null;

  const width = 920;
  const height = 240;
  const padding = { top: 16, right: 16, bottom: 28, left: 56 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const peak = Math.max(1, ...points.flatMap((point) => [point.tradingRevenue, point.expenses]));
  const slot = plotWidth / points.length;
  const barWidth = Math.max(4, Math.min(18, slot / 3));

  const y = (value: number) => padding.top + plotHeight - (value / peak) * plotHeight;
  const active = hover === null ? null : points[hover];

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h3 className="text-[14px] font-bold text-[#0D1B39]">Earned against spent, by month</h3>
          <p className="mt-0.5 text-[11.5px] text-slate-500">Trading revenue only. Loans and capital are not counted as earnings.</p>
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: BLUE }} /> Earned</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-3 rounded-sm" style={{ background: ORANGE }} /> Spent</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4" style={{ background: GREEN }} /> Net cash</span>
        </div>
      </div>

      <div className="relative mt-3">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="Monthly earnings against spending"
          onMouseLeave={() => setHover(null)}
          onMouseMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            const position = ((event.clientX - box.left) / box.width) * width;
            setHover(Math.min(points.length - 1, Math.max(0, Math.floor((position - padding.left) / slot))));
          }}
        >
          {[0, 0.5, 1].map((step) => (
            <g key={step}>
              <line x1={padding.left} x2={width - padding.right} y1={y(peak * step)} y2={y(peak * step)} stroke="#E8EDF6" strokeWidth={1} />
              <text x={padding.left - 8} y={y(peak * step) + 3} textAnchor="end" fontSize="9" fill="#94A3B8">
                {Math.round((peak * step) / 1000)}k
              </text>
            </g>
          ))}

          {points.map((point, index) => {
            const centre = padding.left + slot * index + slot / 2;
            return (
              <g key={point.month}>
                <rect x={centre - barWidth - 1} y={y(point.tradingRevenue)} width={barWidth}
                  height={Math.max(0, padding.top + plotHeight - y(point.tradingRevenue))} fill={BLUE} rx={2} />
                <rect x={centre + 1} y={y(point.expenses)} width={barWidth}
                  height={Math.max(0, padding.top + plotHeight - y(point.expenses))} fill={ORANGE} rx={2} />
                {index % Math.ceil(points.length / 6) === 0 && (
                  <text x={centre} y={height - 8} textAnchor="middle" fontSize="9" fill="#94A3B8">{point.month.slice(5)}</text>
                )}
              </g>
            );
          })}

          {/* Net cash as a line across the top of the bars. */}
          <path
            d={points.map((point, index) => {
              const centre = padding.left + slot * index + slot / 2;
              return `${index === 0 ? "M" : "L"}${centre},${y(Math.max(0, point.netCash))}`;
            }).join(" ")}
            fill="none" stroke={GREEN} strokeWidth={2} strokeLinejoin="round"
          />
        </svg>

        {active && (
          <div className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 rounded-lg bg-[#07133B] px-3 py-2 text-[11px] text-white shadow-lg">
            <span className="font-semibold">{active.month}</span>
            <span className="ml-2">earned {fmt(active.tradingRevenue)}</span>
            <span className="ml-2 text-white/70">spent {fmt(active.expenses)}</span>
            {active.financing > 0 && <span className="ml-2 text-amber-200">financed {fmt(active.financing)}</span>}
          </div>
        )}
      </div>
    </section>
  );
}

export function FinanceInsightsPanel({ from, to, fmt }: { from: string; to: string; fmt: (value: number) => string }) {
  const [insights, setInsights] = useState<Insights | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/admin/finance/insights?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "The analysis could not be loaded.");
      setInsights(payload.insights);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The analysis could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => { void load(); }, [load]);

  if (loading && !insights) {
    return <div className="grid min-h-40 place-items-center rounded-2xl border border-slate-200 bg-white"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>;
  }
  if (error) return <p className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>;
  if (!insights) return null;

  const { concentration, receivables, burn } = insights;

  return (
    <div className="space-y-4">
      {/* The decisions, first, because that is what the page is for. */}
      {insights.recommendations.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h3 className="text-[14px] font-bold text-[#0D1B39]">What the numbers suggest</h3>
          <p className="mt-0.5 text-[11.5px] text-slate-500">Each point carries the figure behind it, so it can be argued with.</p>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {insights.recommendations.map((item) => {
              const style = KIND_STYLE[item.kind];
              return (
                <div key={item.title} className={`rounded-xl border p-3.5 ${style.tone}`}>
                  <p className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wide opacity-80">
                    <style.icon className="h-3.5 w-3.5" /> {style.label}
                  </p>
                  <p className="mt-1.5 text-[13px] font-bold">{item.title}</p>
                  <p className="mt-1 text-[11.5px] leading-5 opacity-90">{item.detail}</p>
                  <p className="mt-2 text-[10.5px] font-semibold uppercase tracking-wide opacity-70">{item.evidence}</p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Client concentration</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[#0D1B39]">{concentration.topClientShare}%</p>
          <p className="mt-1 text-[11.5px] text-slate-500">
            from {concentration.topClient || "no single client"}, of {concentration.clientCount} paying clients
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Owed to us</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[#0D1B39]">{fmt(receivables.outstanding)}</p>
          <p className="mt-1 text-[11.5px] text-slate-500">
            {receivables.overdue > 0
              ? `${fmt(receivables.overdue)} overdue, oldest ${receivables.oldestDays} days past due`
              : "nothing overdue"}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Monthly spend</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-[#0D1B39]">{fmt(burn.monthlyAverage)}</p>
          <p className="mt-1 text-[11.5px] text-slate-500">
            {burn.monthsOfCover === null
              ? "earnings cover the spending"
              : `receivables would cover the shortfall for ${burn.monthsOfCover} months`}
          </p>
        </div>
      </div>

      <MonthlyChart points={insights.trend} fmt={fmt} />

      <div className="grid gap-4 lg:grid-cols-2">
        <RankedBars
          title="What sells"
          subtitle="Invoiced work grouped into the families the studio offers"
          rows={insights.revenueByService}
          fmt={fmt}
        />
        <RankedBars
          title="Where the money goes"
          subtitle="Spending by category, with the change on the previous quarter"
          rows={insights.expensesByCategory}
          fmt={fmt}
          colour={ORANGE}
          showTrend
        />
        <RankedBars
          title="Who pays us"
          subtitle="Collected against invoices in this period"
          rows={insights.revenueByClient}
          fmt={fmt}
          colour={GREEN}
        />
        <section className="rounded-2xl border border-slate-200 bg-white p-5">
          <h3 className="text-[14px] font-bold text-[#0D1B39]">Month by month</h3>
          <p className="mt-0.5 text-[11.5px] text-slate-500">The same figures as the chart, for reconciling against statements.</p>
          <div className="mt-3 max-h-72 overflow-y-auto">
            <table className="w-full text-[11.5px]">
              <thead className="sticky top-0 bg-white text-left text-slate-400">
                <tr>
                  <th className="pb-2 font-semibold">Month</th>
                  <th className="pb-2 text-right font-semibold">Earned</th>
                  <th className="pb-2 text-right font-semibold">Spent</th>
                  <th className="pb-2 text-right font-semibold">Net</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {insights.trend.map((point) => (
                  <tr key={point.month} className="border-t border-slate-100">
                    <td className="py-1.5 text-slate-600">{point.month}</td>
                    <td className="py-1.5 text-right text-slate-700">{fmt(point.tradingRevenue)}</td>
                    <td className="py-1.5 text-right text-slate-700">{fmt(point.expenses)}</td>
                    <td className={`py-1.5 text-right font-semibold ${point.netTrading >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                      {point.netTrading < 0 ? "-" : ""}{fmt(Math.abs(point.netTrading))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

/** Small arrow used by callers that want to show a direction beside a figure. */
export function TrendArrow({ value }: { value: number }) {
  const Icon = value >= 0 ? ArrowUpRight : ArrowDownRight;
  return <Icon className={`h-3.5 w-3.5 ${value >= 0 ? "text-emerald-600" : "text-rose-600"}`} />;
}
