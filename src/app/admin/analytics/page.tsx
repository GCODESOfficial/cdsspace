"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { VisitDetailModal } from "@/components/analytics/VisitDetailModal";
import Link from "next/link";
import {
  ArrowLeft, Clock, Download, FileText, Globe, Loader2, MonitorSmartphone, Radio,
  ReceiptText, RefreshCw, Search, TrendingUp, Users,
} from "lucide-react";
import { downloadElementAsPng, exportName, HIDE_IN_CAPTURE } from "@/lib/analytics-export";

/**
 * Website analytics in detail, and what clients did with what we sent them.
 *
 * Two readings sit side by side here. The website tab answers "who is on the
 * site, where from, on what"; the client documents tab answers "did the client
 * open the proposal, how long did they stay, and how far did they read". They
 * are separate tabs rather than one long page because they are read by
 * different people for different reasons.
 *
 * Every panel can be taken away as a CSV on its own, and the whole page can be
 * taken in one file. Nothing leaves the browser to do it.
 */

/**
 * Where a failed picture goes.
 *
 * A capture can fail for reasons that belong to the browser rather than to the
 * data, so the page says so in its own notice rather than leaving a button
 * that appears to do nothing. The context exists only so that every panel does
 * not need the same prop threaded through it.
 */
const CaptureProblem = createContext<(message: string) => void>(() => undefined);

type Row = { label: string; visitors: number; views: number };
type Point = { bucket: string; views: number; visitors: number };
type LiveReader = { path: string; country: string; device: string; browser: string; seenAt: string };
type Payload = {
  window: string;
  generatedAt: string;
  totals: { views: number; visitors: number; countries: number; liveNow: number; viewsPrevious: number; visitorsPrevious: number };
  today: { views: number; visitors: number; countries: number; pages: number; viewsPrevious: number; visitorsPrevious: number; liveNow: number; liveHour: number };
  countries: Row[]; devices: Row[]; browsers: Row[]; systems: Row[]; pages: Row[]; referrers: Row[]; entryPages: Row[];
  series: Point[];
  hourly: Point[];
  live: LiveReader[];
};

type DocRow = {
  doc: "proposal" | "invoice";
  id: string; token: string | null; who: string; label: string; status: string; stage: string;
  value: number; currency: string; sentAt: string | null;
  reads: number; readers: number; shares: number; seconds: number; depth: number;
  firstRead: string | null; lastRead: string | null; place: string; device: string;
  paid: number | null; balance: number | null;
};
type DocTotals = {
  sent: number; opened: number; openedPrevious: number; reads: number; readers: number;
  shares: number; seconds: number; averageDepth: number; readPastAMinute: number; readToTheEnd: number;
};
type DocSide = { totals: DocTotals; devices: Array<{ label: string; reads: number; readers: number }>; places: Array<{ label: string; reads: number; readers: number }>; rows: DocRow[] };
type DocPayload = {
  window: string;
  generatedAt: string;
  /** False when the reader may see the readings but not what the work is worth. */
  showsValue: boolean;
  proposals: DocSide;
  invoices: DocSide;
  timeline: Array<{ bucket: string; proposals: number; invoices: number }>;
  waiting: Array<{ doc: "proposal" | "invoice"; id: string; token: string | null; who: string; label: string; sentAt: string | null }>;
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
const PURPLE = "#6D28D9";
const DEVICE_COLOUR: Record<string, string> = { desktop: BLUE, mobile: GREEN, phone: GREEN, tablet: ORANGE };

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
  entryPages: "Path not recorded",
  places: "Place not resolved",
};

function changeLabel(current: number, previous: number) {
  if (!previous) return current > 0 ? "new in this period" : "no visits yet";
  const delta = Math.round(((current - previous) / previous) * 100);
  if (delta === 0) return "level with the period before";
  return `${delta > 0 ? "up" : "down"} ${Math.abs(delta)}% on the period before`;
}

/** Seconds as something a person reads at a glance. */
function readingTime(seconds: number) {
  if (!seconds) return "none";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function whenShort(value: string | null) {
  if (!value) return "never";
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return "never";
  const minutes = Math.round((Date.now() - at.getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
  if (minutes < 60 * 24 * 14) return `${Math.round(minutes / (60 * 24))}d ago`;
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function money(amount: number, currency: string) {
  if (!amount) return "";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "NGN", maximumFractionDigits: 0 }).format(amount);
  } catch {
    return `${currency || "NGN"} ${Math.round(amount).toLocaleString()}`;
  }
}

/**
 * The download control that sits on every panel.
 *
 * It takes the panel it belongs to and saves exactly that, as it is drawn on
 * screen. It carries the hide marker so the button never appears inside its
 * own picture.
 */
function DownloadButton({ label, target, background }: { label: string; target: React.RefObject<HTMLElement | null>; background?: string }) {
  const [saving, setSaving] = useState(false);
  const report = useContext(CaptureProblem);
  return (
    <button
      type="button"
      {...{ [HIDE_IN_CAPTURE]: "true" }}
      disabled={saving}
      onClick={async (event) => {
        event.stopPropagation();
        setSaving(true);
        await downloadElementAsPng(target.current, exportName([label]), { background: background || "#FFFFFF", onError: report });
        setSaving(false);
      }}
      title={`Download ${label} as a picture`}
      aria-label={`Download ${label} as a picture`}
      className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-400 transition hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
    >
      {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
    </button>
  );
}

/** A headline number with the change beneath it, which is what it is read for. */
function Tile({
  icon, label, value, note, tone,
}: {
  icon: React.ReactNode; label: string; value: string; note?: string; tone: string;
}) {
  const card = useRef<HTMLDivElement>(null);
  return (
    <div ref={card} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <span className="grid h-9 w-9 place-items-center rounded-xl" style={{ background: `${tone}14`, color: tone }}>{icon}</span>
        <DownloadButton label={label} target={card}/>
      </div>
      <p className="mt-3 text-2xl font-bold tabular-nums text-[#07133B]">{value}</p>
      <p className="mt-0.5 text-[12.5px] text-slate-500">{label}</p>
      {note && <p className="mt-1 text-[11px] text-slate-400">{note}</p>}
    </div>
  );
}

/** A panel with a title, an optional download, and whatever it holds. */
function Panel({
  title, note, children, aside,
}: {
  title: string; note?: string; children: React.ReactNode; aside?: React.ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  return (
    <section ref={panel} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      {/* The title keeps its natural base size rather than taking `flex-1`, so
          this row can genuinely wrap: on a phone the panel's own controls move
          to a line of their own instead of squeezing the heading. */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[13.5px] font-semibold text-[#07133B]">{title}</h2>
          {note && <p className="mt-0.5 text-[11px] text-slate-400">{note}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {aside}
          <DownloadButton label={title} target={panel}/>
        </div>
      </div>
      {children}
    </section>
  );
}

/**
 * Page views over the window.
 *
 * One or two series. A second series gets its own colour and a legend, because
 * with two lines the title alone can no longer say which is which.
 */
function TimeSeries({
  points, hourly, second,
}: {
  points: Array<{ bucket: string; views: number; visitors: number }>;
  hourly: boolean;
  second?: { name: string; first: string; colour: string };
}) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 760;
  const height = 200;
  const padding = { top: 12, right: 12, bottom: 22, left: 34 };
  const peak = Math.max(1, ...points.map((point) => Math.max(point.views, second ? point.visitors : 0)));
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const x = (index: number) => padding.left + (points.length <= 1 ? plotWidth / 2 : (index / (points.length - 1)) * plotWidth);
  const y = (value: number) => padding.top + plotHeight - (value / peak) * plotHeight;
  const pathFor = (read: (point: { views: number; visitors: number }) => number) =>
    points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(read(point)).toFixed(1)}`).join(" ");

  const line = pathFor((point) => point.views);
  const area = `${line} L${x(points.length - 1).toFixed(1)},${padding.top + plotHeight} L${x(0).toFixed(1)},${padding.top + plotHeight} Z`;
  const label = (bucket: string) => (hourly ? `${bucket.slice(11, 16)}` : bucket.slice(5).replace("-", "/"));
  const active = hover === null ? null : points[hover];

  return (
    <div className="relative">
      {second && (
        <div className="mb-1 flex items-center gap-4 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: BLUE }} />{second.first}</span>
          <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: second.colour }} />{second.name}</span>
        </div>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        role="img"
        aria-label={`Readings per ${hourly ? "hour" : "day"}`}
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
            <line x1={padding.left} x2={width - padding.right} y1={y(peak * step)} y2={y(peak * step)} stroke="#E8EDF6" strokeWidth={1}/>
            <text x={padding.left - 6} y={y(peak * step) + 3} textAnchor="end" fontSize="9" fill="#94A3B8">{Math.round(peak * step)}</text>
          </g>
        ))}
        <path d={area} fill={BLUE} opacity={0.08}/>
        <path d={line} fill="none" stroke={BLUE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"/>
        {second && (
          <path d={pathFor((point) => point.visitors)} fill="none" stroke={second.colour} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        )}
        {active && (
          <g>
            <line x1={x(hover!)} x2={x(hover!)} y1={padding.top} y2={padding.top + plotHeight} stroke={BLUE} strokeWidth={1} opacity={0.35}/>
            <circle cx={x(hover!)} cy={y(active.views)} r={4.5} fill={BLUE} stroke="#fff" strokeWidth={2}/>
            {second && <circle cx={x(hover!)} cy={y(active.visitors)} r={4.5} fill={second.colour} stroke="#fff" strokeWidth={2} />}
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
          <span className="ml-2 tabular-nums">{active.views} {second ? second.first.toLowerCase() : "views"}</span>
          <span className="ml-2 text-white/70 tabular-nums">{active.visitors} {second ? second.name.toLowerCase() : "visitors"}</span>
        </div>
      )}
    </div>
  );
}

/** A ranked list. The bar carries the magnitude, the number is always written. */
function RankedList({
  title, rows, empty, unspecified, colourFor, renderLabel, unit = "visitor", secondUnit = "view",
}: {
  title: string;
  rows: Row[];
  empty: string;
  /** What a blank value means here, said plainly. */
  unspecified: string;
  colourFor?: (row: Row) => string;
  renderLabel?: (row: Row) => string;
  unit?: string;
  secondUnit?: string;
}) {
  const peak = Math.max(1, ...rows.map((row) => row.visitors));
  const totalVisitors = rows.reduce((sum, row) => sum + row.visitors, 0);
  return (
    <Panel title={title}>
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
                {/* The reading of the row does not shrink, so on a phone the
                    name would be left with whatever is over, which is next to
                    nothing. The two sit on their own lines until there is room
                    for both. */}
                <div className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                  <span className={`min-w-0 truncate text-[12.5px] ${blank ? "italic text-slate-400" : "text-slate-600"}`} title={name}>{name}</span>
                  {/* Every row is read exactly: how many people, how many page
                      views they made, and what share of this panel they are. */}
                  <span className="shrink-0 text-[11.5px] tabular-nums text-slate-500">
                    <span className="font-semibold text-[#07133B]">{row.visitors.toLocaleString()}</span>
                    {row.visitors === 1 ? ` ${unit}` : ` ${unit}s`}
                    <span className="text-slate-400"> · {row.views.toLocaleString()} {row.views === 1 ? secondUnit : `${secondUnit}s`} · {share}%</span>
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
    </Panel>
  );
}

/** Who is on the site in the last five minutes, and what they are reading. */
function LivePanel({ readers }: { readers: LiveReader[] }) {
  return (
    <Panel
      title="Reading now"
      note="Each line is one visitor in the last five minutes, on the page they are on."

    >
      {readers.length === 0 ? (
        <p className="mt-3 text-[12px] text-slate-400">Nobody is on the site at this moment.</p>
      ) : (
        <ul className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1">
          {readers.map((reader, index) => (
            <li key={`${reader.path}-${reader.seenAt}-${index}`} className="flex flex-col gap-0.5 rounded-xl bg-slate-50 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" aria-hidden/>
                <span className="truncate text-[12px] text-slate-700" title={reader.path || "/"}>{reader.path || "/"}</span>
              </span>
              <span className="shrink-0 text-[11px] text-slate-400">
                {[countryName(reader.country), reader.device, reader.browser].filter(Boolean).join(" · ") || "not reported"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** The columns a document table can be ordered by. */
const DOC_SORTS: Array<{ value: keyof DocRow; label: string }> = [
  { value: "lastRead", label: "Last opened" },
  { value: "reads", label: "Times opened" },
  { value: "seconds", label: "Time spent" },
  { value: "depth", label: "How far read" },
  { value: "value", label: "Value" },
  { value: "sentAt", label: "Sent" },
];

/**
 * Document by document: who opened it, how often, for how long, how far down,
 * and from where. Searchable and sortable, because the question is usually
 * about one client rather than the whole list.
 */
function DocumentTable({ rows, kind, showsValue }: { rows: DocRow[]; kind: "proposal" | "invoice"; showsValue: boolean }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<keyof DocRow>("lastRead");
  const [onlyOpened, setOnlyOpened] = useState(false);
  /**
   * The document whose openings are being looked at one by one.
   *
   * The row says "opened twice, fifteen percent, from Onitsha", which is the
   * right summary for a list and not enough to decide whether to ring
   * somebody. That needs to know which opening was the long one and whether
   * either was a person.
   */
  const [visitsFor, setVisitsFor] = useState<DocRow | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = rows.filter((row) => {
      if (onlyOpened && row.reads === 0) return false;
      if (!needle) return true;
      return `${row.who} ${row.label} ${row.status} ${row.place}`.toLowerCase().includes(needle);
    });
    return [...matched].sort((a, b) => {
      const left = a[sort];
      const right = b[sort];
      if (typeof left === "number" && typeof right === "number") return right - left;
      return String(right || "").localeCompare(String(left || ""));
    });
  }, [rows, query, sort, onlyOpened]);

  const href = (row: DocRow) => (kind === "proposal" ? `/admin/deals/proposals?open=${row.id}` : `/admin/finance/invoices?open=${row.id}`);

  return (
    <Panel
      title={kind === "proposal" ? "Proposals, one by one" : "Invoices, one by one"}
      note={`${visible.length.toLocaleString()} of ${rows.length.toLocaleString()} shown. Click a row to open the record.`}

      aside={
        <div className="flex items-center gap-2">
          <label className="relative hidden sm:block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"/>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={kind === "proposal" ? "Search company" : "Search client"}
              className="h-8 w-44 rounded-lg border border-slate-200 pl-8 pr-2 text-[12px] text-slate-700 outline-none focus:border-[#0A4FE8]"
            />
          </label>
          <select
            value={String(sort)}
            onChange={(event) => setSort(event.target.value as keyof DocRow)}
            className="h-8 rounded-lg border border-slate-200 px-2 text-[12px] text-slate-600 outline-none focus:border-[#0A4FE8]"
            aria-label="Order by"
          >
            {DOC_SORTS.filter((option) => showsValue || option.value !== "value").map((option) => (
              <option key={String(option.value)} value={String(option.value)}>{option.label}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setOnlyOpened((value) => !value)}
            className={`h-8 rounded-lg px-2.5 text-[12px] font-semibold transition ${
              onlyOpened ? "bg-[#0A4FE8] text-white" : "border border-slate-200 text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
            }`}
          >
            Opened only
          </button>
        </div>
      }
    >
      <div className="mt-3 sm:hidden">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"/>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={kind === "proposal" ? "Search company" : "Search client"}
            className="h-9 w-full rounded-lg border border-slate-200 pl-8 pr-2 text-[12px] text-slate-700 outline-none focus:border-[#0A4FE8]"
          />
        </label>
      </div>

      {visible.length === 0 ? (
        <p className="mt-3 text-[12px] text-slate-400">
          {rows.length === 0 ? "Nothing was sent or opened in this period." : "Nothing matches that search."}
        </p>
      ) : (
        <div className="mt-3 -mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <table className={`w-full border-collapse text-left ${showsValue ? "min-w-[860px]" : "min-w-[760px]"}`}>
            <thead>
              <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-400">
                <th className="py-2 pr-3 font-semibold">{kind === "proposal" ? "Company" : "Client"}</th>
                <th className="py-2 pr-3 font-semibold">{kind === "proposal" ? "Proposal" : "Invoice"}</th>
                <th className="py-2 pr-3 font-semibold">Opened</th>
                <th className="py-2 pr-3 font-semibold">Time spent</th>
                <th className="py-2 pr-3 font-semibold">How far</th>
                <th className="py-2 pr-3 font-semibold">Last opened</th>
                <th className="py-2 pr-3 font-semibold">From</th>
                {showsValue && <th className="py-2 pr-0 text-right font-semibold">Value</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr
                  key={row.id}
                  onClick={() => { if (row.reads) setVisitsFor(row); }}
                  title={row.reads ? "See every opening: device, place, how long and how far" : undefined}
                  className={`border-b border-slate-50 transition hover:bg-slate-50/70 ${row.reads ? "cursor-pointer" : ""}`}
                >
                  <td className="py-2.5 pr-3">
                    <Link href={href(row)} onClick={(event) => event.stopPropagation()} className="text-[12.5px] font-semibold text-[#07133B] hover:text-[#0A4FE8]">
                      {row.who || "Not named"}
                    </Link>
                    {row.status && <span className="ml-2 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{row.status}</span>}
                  </td>
                  <td className="max-w-[220px] truncate py-2.5 pr-3 text-[12px] text-slate-500" title={row.label}>{row.label}</td>
                  <td className="py-2.5 pr-3 text-[12px] tabular-nums">
                    {row.reads === 0 ? (
                      <span className="text-slate-400">not yet</span>
                    ) : (
                      <span className="font-semibold text-emerald-700">
                        {row.reads}
                        {row.readers > 1 && <span className="ml-1 font-normal text-slate-400">on {row.readers} devices</span>}
                      </span>
                    )}
                    {row.shares > 0 && <span className="ml-1.5 text-[11px] text-slate-400">· {row.shares} previews</span>}
                  </td>
                  <td className="py-2.5 pr-3 text-[12px] tabular-nums text-slate-600">{readingTime(row.seconds)}</td>
                  <td className="py-2.5 pr-3">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-100">
                        <span className="block h-full rounded-full" style={{ width: `${Math.max(row.depth ? 4 : 0, row.depth)}%`, background: row.depth >= 80 ? GREEN : BLUE }} />
                      </span>
                      <span className="text-[11.5px] tabular-nums text-slate-500">{row.depth}%</span>
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 text-[12px] text-slate-500">{whenShort(row.lastRead)}</td>
                  <td className="max-w-[150px] truncate py-2.5 pr-3 text-[12px] text-slate-500" title={`${row.place} ${row.device}`.trim()}>
                    {row.place || (row.reads ? "not resolved" : "")}
                  </td>
                  {showsValue && (
                    <td className="py-2.5 pr-0 text-right text-[12px] tabular-nums text-slate-600">
                      {money(row.value, row.currency)}
                      {kind === "invoice" && row.balance ? <span className="block text-[10.5px] text-amber-600">{money(row.balance, row.currency)} due</span> : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {visitsFor && (
        <VisitDetailModal
          id={visitsFor.id}
          kind={kind}
          title={`${visitsFor.who || "Not named"} · ${visitsFor.label}`}
          onClose={() => setVisitsFor(null)}
        />
      )}
    </Panel>
  );
}

export default function TrafficAnalyticsPage() {
  const [tab, setTab] = useState<"site" | "documents">("site");
  const [data, setData] = useState<Payload | null>(null);
  const [docs, setDocs] = useState<DocPayload | null>(null);
  const [window_, setWindow] = useState("30d");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  /** True while the page is being photographed, so the tabs do not move under a second click. */
  const [capturing, setCapturing] = useState(false);
  const pageRef = useRef<HTMLElement>(null);
  const dayRef = useRef<HTMLElement>(null);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const [site, documents] = await Promise.all([
        fetch(`/api/admin/analytics/traffic?window=${encodeURIComponent(window_)}`, { cache: "no-store" }),
        fetch(`/api/admin/analytics/documents?window=${encodeURIComponent(window_)}`, { cache: "no-store" }),
      ]);
      // A response that is not JSON means the app was not reached at all, which
      // reads better as "try again" than as a parser error.
      const sitePayload = await site.json().catch(() => ({ error: "Analytics could not be read just now." }));
      const docPayload = await documents.json().catch(() => ({ error: "Document analytics could not be read just now." }));
      if (!site.ok || !sitePayload.ok) throw new Error(sitePayload.error || "Analytics could not be loaded.");
      setData(sitePayload);
      setDocs(documents.ok && docPayload.ok ? docPayload : null);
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
  const today = data?.today;
  const deviceRows = useMemo(
    () => (data?.devices || []).map((row) => ({ ...row, label: row.label.charAt(0).toUpperCase() + row.label.slice(1) })),
    [data?.devices],
  );

  const windowLabel = WINDOWS.find((option) => option.value === window_)?.label || window_;

  /**
   * The whole page as a picture, one per tab.
   *
   * A picture can only hold what is drawn, and the two tabs are never drawn at
   * once, so this shows each in turn and captures it. The tab the reader was
   * on is put back afterwards, so taking the download does not move them.
   */
  const downloadEverything = useCallback(async () => {
    if (!data || capturing) return;
    setCapturing(true);
    const wasOn = tab;
    // Both tabs when the document readings loaded, otherwise only the one
    // that can actually be drawn.
    const views: Array<["site" | "documents", string]> = docs
      ? [["site", "the website"], ["documents", "client documents"]]
      : [[wasOn, wasOn === "site" ? "the website" : "client documents"]];
    try {
      for (const [view, name] of views) {
        setTab(view);
        // Two frames and a beat: the first lets React commit the tab, the
        // second lets the browser lay it out before it is measured.
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 140))));
        await downloadElementAsPng(
          pageRef.current,
          exportName(["cds space analytics", name, windowLabel]),
          { background: "#F4F7FE", onError: (message) => setError(message) },
        );
      }
    } finally {
      setTab(wasOn);
      setCapturing(false);
    }
  }, [data, docs, capturing, tab, windowLabel]);

  const proposals = docs?.proposals.totals;
  const invoices = docs?.invoices.totals;

  return (
    <CaptureProblem.Provider value={setError}>
    <main ref={pageRef} className="mx-auto max-w-[1400px] p-4 sm:p-7 lg:p-9">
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
            {...{ [HIDE_IN_CAPTURE]: "true" }}
            onClick={() => void downloadEverything()}
            disabled={!data || capturing}
            title={docs ? "Save both tabs as pictures" : "Save this page as a picture"}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-[12px] font-semibold text-slate-600 transition hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-40"
          >
            {capturing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {capturing ? "Saving" : "Download everything"}
          </button>
          <button
            type="button"
            {...{ [HIDE_IN_CAPTURE]: "true" }}
            onClick={() => void load()}
            className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
            title="Refresh"
            aria-label="Refresh"
          >
            <RefreshCw className="h-4 w-4"/>
          </button>
        </div>
      </div>

      <header className="mt-4">
        <h1 className="text-2xl font-bold text-[#07133B]">Website analytics</h1>
        <p className="mt-1 text-sm text-slate-500">
          Page views on the public site and readings of what we sent clients, counted without storing anyone&apos;s address.
          {totals && totals.liveNow > 0 ? (
            <span className="ml-2 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11.5px] font-semibold text-emerald-700">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" aria-hidden/>
              {totals.liveNow} reading now
            </span>
          ) : null}
        </p>
      </header>

      <div className="mt-4 inline-flex rounded-xl border border-slate-200 bg-white p-1">
        {([["site", "The website"], ["documents", "Client documents"]] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setTab(value)}
            className={`h-8 rounded-lg px-3.5 text-[12.5px] font-semibold transition ${
              tab === value ? "bg-[#0A4FE8] text-white" : "text-slate-600 hover:text-[#0A4FE8]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <p className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}

      {loading && !data ? (
        <div className="mt-8 grid min-h-64 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : data && totals && today ? (
        tab === "site" ? (
          <>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Tile
                icon={<TrendingUp className="h-4.5 w-4.5" />} label="Page views" value={totals.views.toLocaleString()}
                note={changeLabel(totals.views, totals.viewsPrevious)} tone={BLUE}

              />
              <Tile
                icon={<Users className="h-4.5 w-4.5" />} label="Visitors" value={totals.visitors.toLocaleString()}
                note={changeLabel(totals.visitors, totals.visitorsPrevious)} tone={GREEN}

              />
              <Tile
                icon={<Globe className="h-4.5 w-4.5" />} label="Countries" value={totals.countries.toLocaleString()}
                note="Read from the edge, never the browser" tone={ORANGE}

              />
              <Tile
                icon={<MonitorSmartphone className="h-4.5 w-4.5" />} label="Reading now" value={totals.liveNow.toLocaleString()}
                note="Visitors in the last five minutes" tone={INK}

              />
            </div>

            {/* The last 24 hours, whichever window is selected above. It is the
                question that gets asked most, so it never needs a second click. */}
            <section ref={dayRef} className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="inline-flex items-center gap-2 text-[13.5px] font-semibold text-[#07133B]">
                    <Clock className="h-4 w-4 text-[#0A4FE8]" /> The last 24 hours
                  </h2>
                  <p className="mt-0.5 text-[11px] text-slate-400">Counted independently of the period chosen above.</p>
                </div>
                <DownloadButton label="the last 24 hours" target={dayRef} />
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
                {([
                  ["Page views", today.views.toLocaleString(), changeLabel(today.views, today.viewsPrevious)],
                  ["Visitors", today.visitors.toLocaleString(), changeLabel(today.visitors, today.visitorsPrevious)],
                  ["Countries", today.countries.toLocaleString(), "reached in 24 hours"],
                  ["Pages read", today.pages.toLocaleString(), "distinct pages opened"],
                  ["In the last hour", today.liveHour.toLocaleString(), "visitors in 60 minutes"],
                  ["Reading now", today.liveNow.toLocaleString(), "in the last five minutes"],
                ] as const).map(([label, value, note]) => (
                  <div key={label} className="rounded-xl bg-slate-50 p-3">
                    <p className="text-lg font-bold tabular-nums text-[#07133B]">{value}</p>
                    <p className="text-[11.5px] text-slate-600">{label}</p>
                    <p className="mt-0.5 text-[10.5px] text-slate-400">{note}</p>
                  </div>
                ))}
              </div>
              {data.hourly.length ? (
                <div className="mt-3 border-t border-slate-100 pt-3">
                  <p className="text-[11.5px] font-semibold text-slate-500">Hour by hour</p>
                  <TimeSeries points={data.hourly} hourly/>
                </div>
              ) : null}
            </section>

            <div className="mt-4 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
              <Panel
                title={`Page views per ${window_ === "24h" ? "hour" : "day"}`}

              >
                {data.series.length ? (
                  <div className="mt-2"><TimeSeries points={data.series} hourly={window_ === "24h"} /></div>
                ) : (
                  <p className="mt-3 text-[12px] text-slate-400">No visits recorded in this period yet.</p>
                )}
              </Panel>
              <LivePanel readers={data.live}/>
            </div>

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
              <RankedList title="Entry pages"
                unspecified={UNSPECIFIED.entryPages} rows={data.entryPages || []}
                empty="No entry pages recorded yet."
                secondUnit="entry" />
              <RankedList title="Where visitors came from"
                unspecified={UNSPECIFIED.referrers} rows={data.referrers} empty="No referrers recorded yet. Direct visits carry none." />
            </div>

            <p className="mt-4 text-[11.5px] text-slate-400">
              Counts exclude crawlers and signed-in areas, and a visitor is a daily salted hash rather than an address.
            </p>
          </>
        ) : docs && proposals && invoices ? (
          <>
            <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <Tile
                icon={<FileText className="h-4.5 w-4.5" />} label="Proposals opened by clients"
                value={`${proposals.opened.toLocaleString()} of ${proposals.sent.toLocaleString()}`}
                note={proposals.sent ? `${Math.round((proposals.opened / proposals.sent) * 100)}% of what we sent was opened` : "nothing sent in this period"}
                tone={BLUE}
              />
              <Tile
                icon={<ReceiptText className="h-4.5 w-4.5" />} label="Invoices opened by clients"
                value={`${invoices.opened.toLocaleString()} of ${invoices.sent.toLocaleString()}`}
                note={invoices.sent ? `${Math.round((invoices.opened / invoices.sent) * 100)}% of what we sent was opened` : "nothing sent in this period"}
                tone={GREEN}
              />
              <Tile
                icon={<Clock className="h-4.5 w-4.5" />} label="Time clients spent reading"
                value={readingTime(proposals.seconds + invoices.seconds)}
                note={`${(proposals.reads + invoices.reads).toLocaleString()} openings, ${proposals.readToTheEnd + invoices.readToTheEnd} read to the end`}
                tone={PURPLE}
              />
              <Tile
                icon={<Radio className="h-4.5 w-4.5" />} label="Sent but never opened"
                value={docs.waiting.length.toLocaleString()}
                note="Worth a follow-up call"
                tone={ORANGE}
              />
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
              <Panel
                title="Client readings per day"
                note="One opening by the client, counted on the day it happened."

              >
                {docs.timeline.length ? (
                  <div className="mt-2">
                    <TimeSeries
                      points={docs.timeline.map((point) => ({ bucket: point.bucket, views: point.proposals, visitors: point.invoices }))}
                      hourly={false}
                      second={{ name: "Invoices", first: "Proposals", colour: GREEN }}
                    />
                  </div>
                ) : (
                  <p className="mt-3 text-[12px] text-slate-400">Nothing was opened in this period yet.</p>
                )}
              </Panel>

              <Panel
                title="Sent but never opened"
                note="The client has not opened these at all."

              >
                {docs.waiting.length === 0 ? (
                  <p className="mt-3 text-[12px] text-slate-400">Everything sent in this period has been opened.</p>
                ) : (
                  <ul className="mt-3 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {docs.waiting.map((row) => (
                      <li key={`${row.doc}-${row.id}`} className="flex flex-col gap-0.5 rounded-xl bg-amber-50/70 px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                        <Link
                          href={row.doc === "proposal" ? `/admin/deals/proposals?open=${row.id}` : `/admin/finance/invoices?open=${row.id}`}
                          className="min-w-0 truncate text-[12px] font-semibold text-[#07133B] hover:text-[#0A4FE8]"
                        >
                          {row.who || row.label || "Not named"}
                        </Link>
                        <span className="shrink-0 text-[11px] text-amber-700">{row.doc} · sent {whenShort(row.sentAt)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>

            <div className="mt-4 grid gap-4">
              <DocumentTable rows={docs.proposals.rows} kind="proposal" showsValue={docs.showsValue !== false}/>
              <DocumentTable rows={docs.invoices.rows} kind="invoice" showsValue={docs.showsValue !== false}/>
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <RankedList
                title="Where proposals were opened"
                unspecified={UNSPECIFIED.places}
                rows={docs.proposals.places.map((row) => ({ label: row.label, visitors: row.readers, views: row.reads }))}
                empty="No proposal readings located yet."
                unit="device" secondUnit="opening"
              />
              <RankedList
                title="Where invoices were opened"
                unspecified={UNSPECIFIED.places}
                rows={docs.invoices.places.map((row) => ({ label: row.label, visitors: row.readers, views: row.reads }))}
                empty="No invoice readings located yet."
                unit="device" secondUnit="opening"
              />
              <RankedList
                title="What proposals were read on"
                unspecified={UNSPECIFIED.devices}
                rows={docs.proposals.devices.map((row) => ({ label: row.label, visitors: row.readers, views: row.reads }))}
                empty="No proposal devices recorded yet."
                colourFor={(row) => DEVICE_COLOUR[row.label.toLowerCase()] || BLUE}
                unit="device" secondUnit="opening"
              />
              <RankedList
                title="What invoices were read on"
                unspecified={UNSPECIFIED.devices}
                rows={docs.invoices.devices.map((row) => ({ label: row.label, visitors: row.readers, views: row.reads }))}
                empty="No invoice devices recorded yet."
                colourFor={(row) => DEVICE_COLOUR[row.label.toLowerCase()] || GREEN}
                unit="device" secondUnit="opening"
              />
            </div>

            <p className="mt-4 text-[11.5px] text-slate-400">
              Only the client&apos;s own openings count as a reading. A link-preview fetch by WhatsApp, Slack or an email scanner is
              counted separately as a preview, and our own staff opening a document is never counted.
            </p>
          </>
        ) : (
          <p className="mt-8 rounded-2xl border border-slate-200 bg-white px-4 py-6 text-center text-sm text-slate-500">
            Document readings could not be read just now. Refresh to try again.
          </p>
        )
      ) : null}
    </main>
    </CaptureProblem.Provider>
  );
}
