 
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft, ArrowUpRight, BellRing, Building2, Check, ChevronRight, ClipboardCheck, Clock, Copy, ExternalLink, FileText, FolderKanban,
  Globe, Loader2, Mail, Plus, Trash2 as RemoveIcon, MapPin, MessageSquareText, Phone, Receipt, RefreshCw, Search, Send, UserRound, X,
} from "lucide-react";
import {
  CONVERSATION_CHANNELS, PIPELINE_LEVELS, PIPELINE_STAGES, levelOf,
  type PipelineContactDetail, type PipelineLevel, type PipelineProspect, type PipelineStage,
} from "@/lib/deal-pipeline-stages";
import { appAlert, appConfirm } from "@/lib/app-notify";
import { FirstEmailComposer } from "@/components/deals/FirstEmailComposer";
import { BusinessHoursBadge } from "@/components/deals/BusinessHoursBadge";
import { ProposalPreviewModal } from "@/components/deals/ProposalPreviewModal";
import type { ProspectResearch } from "@/components/deals/ProspectResearchPanel";
import { PageNotice } from "@/components/ui/PageNotice";

const STAGE_TONE: Record<string, string> = {
  shortlisted: "bg-slate-100 text-slate-600",
  contacted: "bg-sky-50 text-sky-700",
  audit_shared: "bg-cyan-50 text-cyan-700",
  proposal_sent: "bg-indigo-50 text-indigo-700",
  proposal_viewed: "bg-amber-50 text-amber-700",
  meeting_scheduled: "bg-violet-50 text-violet-700",
  invoice_sent: "bg-orange-50 text-orange-700",
  paid: "bg-emerald-50 text-emerald-700",
  project_started: "bg-blue-50 text-[#0A4FE8]",
  project_completed: "bg-emerald-100 text-emerald-800",
  lost: "bg-rose-50 text-rose-700",
};
const STAGE_LABEL: Record<string, string> = {
  ...Object.fromEntries(PIPELINE_STAGES.map((stage) => [stage.key, stage.label])),
  lost: "Not going ahead",
};
/** A prospect nobody has touched for this long is the one worth chasing. */
const IDLE_WARNING_DAYS = 14;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
type MonthView = { year: number; month: number | "all" };

/** "2026-09" for an event date, in Lagos time, where the team works. */
function monthKey(value: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit" }).formatToParts(new Date(value));
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}
const keyFor = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

/** When a prospect first reached a stage, read from its recorded events. */
function firstReached(row: PipelineProspect, stage: PipelineStage) {
  const dates = row.events.filter((event) => event.stage === stage).map((event) => event.occurred_at).sort();
  return dates[0] || null;
}

/** The headline figures for one month: what moved, counted once per prospect. */
const MONTH_FIGURES: Array<{ stage: PipelineStage; label: string }> = [
  { stage: "shortlisted", label: "Added to the checklist" },
  { stage: "contacted", label: "Reached out to" },
  { stage: "proposal_sent", label: "Proposals sent" },
  { stage: "meeting_scheduled", label: "Meetings booked" },
  { stage: "paid", label: "Paid" },
];

/**
 * The step that moves a prospect on from where it stands. Each stage names the
 * work it is waiting for, so the card can offer to do that work directly.
 */
type NextStep = { label: string; kind: "email" | "proposal" | "audit" | "link"; href?: string; icon: typeof Mail };
function nextSteps(row: PipelineProspect): NextStep[] {
  switch (row.stage) {
    case "shortlisted":
      return [{ label: "Write the first email", kind: "email", icon: Send }, { label: "Run a brand audit", kind: "audit", icon: ClipboardCheck }];
    case "contacted":
      return [{ label: "Draft a proposal", kind: "proposal", icon: FileText }, { label: "Run a brand audit", kind: "audit", icon: ClipboardCheck }, { label: "Email again", kind: "email", icon: Mail }];
    case "audit_shared":
      return [{ label: "Draft a proposal", kind: "proposal", icon: FileText }, { label: "Email again", kind: "email", icon: Mail }];
    case "proposal_sent":
      return [{ label: "Email a follow-up", kind: "email", icon: Mail }, ...(row.proposal_id ? [{ label: "Open the proposal", kind: "link" as const, href: `/admin/deals/proposals?proposal=${row.proposal_id}`, icon: FileText }] : [])];
    case "proposal_viewed":
      return [{ label: "Email a follow-up", kind: "email", icon: Mail }, ...(row.proposal_id ? [{ label: "Open the proposal", kind: "link" as const, href: `/admin/deals/proposals?proposal=${row.proposal_id}`, icon: FileText }] : [])];
    case "meeting_scheduled":
      return [{ label: "Raise an invoice", kind: "link", href: "/admin/finance/invoices/new", icon: Receipt }];
    case "invoice_sent":
      return [{ label: "Check the invoice", kind: "link", href: "/admin/finance/invoices", icon: Receipt }];
    case "paid":
      return [{ label: "Start the project", kind: "link", href: "/admin/finance/projects", icon: FolderKanban }];
    case "project_started":
      return [{ label: "Open the project", kind: "link", href: "/admin/finance/projects", icon: FolderKanban }];
    default:
      return [];
  }
}

function when(value: string | null) {
  return value ? new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
}
function day(value: string | null) {
  return value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
}

export default function DealPipelinePage() {
  const [rows, setRows] = useState<PipelineProspect[]>([]);
  // Levels are toggles: none selected means every level. A single level can be
  // narrowed again to one of its stages.
  const [levels, setLevels] = useState<PipelineLevel[]>([]);
  const [stageFilter, setStageFilter] = useState<"all" | PipelineStage>("all");
  const [quiet, setQuiet] = useState(false);
  const [followUpDue, setFollowUpDue] = useState(false);
  const [withEmail, setWithEmail] = useState(false);
  const [sortBy, setSortBy] = useState<"recent" | "furthest" | "quiet" | "name">("recent");
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const thisMonth = useMemo(() => {
    const [year, month] = monthKey(new Date().toISOString()).split("-").map(Number);
    return { year, month };
  }, []);
  const [monthView, setMonthView] = useState<MonthView>({ year: new Date().getFullYear(), month: "all" });
  // Actions taken from a card: the composer, the proposal preview, an audit run.
  const [composeFor, setComposeFor] = useState<ProspectResearch | null>(null);
  const [proposalFor, setProposalFor] = useState<PipelineProspect | null>(null);
  const proposalSource = useMemo(() => proposalFor ? { from_prospect_id: proposalFor.id } : null, [proposalFor]);
  const [working, setWorking] = useState("");
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = async (quiet = false) => {
    if (quiet) setRefreshing(true);
    setError("");
    let lastIssue: unknown = null;
    // A cold remote database may reject its first connection while waking.
    // Retry server failures twice; permission failures must still fail closed.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch("/api/admin/deals?resource=pipeline", { cache: "no-store" });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) {
          const issue = new Error(json.error || "Could not load the pipeline.");
          if (response.status < 500) throw issue;
          lastIssue = issue;
        } else {
          setRows(json.pipeline || []);
          setError("");
          setLoading(false); setRefreshing(false);
          return;
        }
      } catch (issue) {
        lastIssue = issue;
        if (issue instanceof Error && /Unauthorized|Forbidden/i.test(issue.message)) break;
      }
      if (attempt < 2) await new Promise((resolve) => window.setTimeout(resolve, 600 * (attempt + 1)));
    }
    setError(lastIssue instanceof Error ? lastIssue.message : "Could not load the pipeline.");
    setLoading(false); setRefreshing(false);
  };
  useEffect(() => { load(); }, []);  

  // Outreach per month: prospects first emailed in each month of the chosen year.
  const outreachByMonth = useMemo(() => {
    const tally: Record<string, number> = {};
    for (const row of rows) {
      const first = firstReached(row, "contacted");
      if (first) tally[monthKey(first)] = (tally[monthKey(first)] || 0) + 1;
    }
    return tally;
  }, [rows]);

  // A month narrows the pipeline to prospects that moved in it.
  const inMonth = useMemo(() => {
    if (monthView.month === "all") return rows;
    const key = keyFor(monthView.year, monthView.month);
    return rows.filter((row) => row.events.some((event) => event.stage && monthKey(event.occurred_at) === key));
  }, [rows, monthView]);

  const monthFigures = useMemo(() => {
    if (monthView.month === "all") return null;
    const key = keyFor(monthView.year, monthView.month);
    return MONTH_FIGURES.map((figure) => ({
      ...figure,
      total: rows.filter((row) => { const first = firstReached(row, figure.stage); return Boolean(first && monthKey(first) === key); }).length,
    }));
  }, [rows, monthView]);

  const years = useMemo(() => {
    const set = new Set<number>([thisMonth.year, monthView.year]);
    for (const key of Object.keys(outreachByMonth)) set.add(Number(key.slice(0, 4)));
    return Array.from(set).sort((a, b) => b - a);
  }, [outreachByMonth, thisMonth.year, monthView.year]);

  const counts = useMemo(() => {
    const tally: Record<string, number> = {};
    inMonth.forEach((row) => {
      tally[row.stage] = (tally[row.stage] || 0) + 1;
      tally[`level:${levelOf(row.stage)}`] = (tally[`level:${levelOf(row.stage)}`] || 0) + 1;
    });
    return tally;
  }, [inMonth]);

  const toggleLevel = (key: PipelineLevel) => {
    setStageFilter("all");
    setLevels((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]);
  };
  const singleLevel = levels.length === 1 ? PIPELINE_LEVELS.find((level) => level.key === levels[0]) : null;
  const activeFilterCount = levels.length + (stageFilter !== "all" ? 1 : 0) + (quiet ? 1 : 0) + (followUpDue ? 1 : 0) + (withEmail ? 1 : 0) + (query.trim() ? 1 : 0);
  const clearFilters = () => { setLevels([]); setStageFilter("all"); setQuiet(false); setFollowUpDue(false); setWithEmail(false); setQuery(""); };

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const now = Date.now();
    const order = (stage: PipelineStage) => stage === "lost" ? -1 : PIPELINE_STAGES.findIndex((entry) => entry.key === stage);
    const filtered = inMonth.filter((row) => {
      if (levels.length && !levels.includes(levelOf(row.stage))) return false;
      if (stageFilter !== "all" && row.stage !== stageFilter) return false;
      if (quiet && !(row.idle_days !== null && row.idle_days >= IDLE_WARNING_DAYS && row.stage !== "project_completed" && row.stage !== "lost")) return false;
      if (followUpDue && !(row.follow_up_at && new Date(row.follow_up_at).getTime() <= now)) return false;
      if (withEmail && !row.email) return false;
      if (!needle) return true;
      return [row.display_name, row.company_name, row.email, row.website].some((value) => (value || "").toLowerCase().includes(needle));
    });
    const time = (value: string | null) => value ? new Date(value).getTime() : 0;
    return filtered.sort((a, b) => {
      if (sortBy === "furthest") return order(b.stage) - order(a.stage) || time(b.last_touch_at) - time(a.last_touch_at);
      if (sortBy === "quiet") return (b.idle_days ?? -1) - (a.idle_days ?? -1);
      if (sortBy === "name") return (a.company_name || a.display_name).localeCompare(b.company_name || b.display_name);
      return time(b.last_touch_at) - time(a.last_touch_at);
    });
  }, [inMonth, levels, stageFilter, quiet, followUpDue, withEmail, query, sortBy]);

  const quietCount = useMemo(() => inMonth.filter((row) => row.idle_days !== null && row.idle_days >= IDLE_WARNING_DAYS && row.stage !== "project_completed" && row.stage !== "lost").length, [inMonth]);
  const dueCount = useMemo(() => inMonth.filter((row) => row.follow_up_at && new Date(row.follow_up_at).getTime() <= Date.now()).length, [inMonth]);

  /** Runs a card's next step. Email and proposal open here; an audit opens when written. */
  const act = useCallback(async (row: PipelineProspect, step: NextStep) => {
    setNotice(null);
    if (step.kind === "link" && step.href) { router.push(step.href); return; }
    if (step.kind === "proposal") { setProposalFor(row); return; }
    if (!row.company_id) {
      setNotice({ tone: "error", text: `${row.company_name || row.display_name} was added by hand, so there is no research to work from. Use the checklist entry instead.` });
      return;
    }
    setWorking(`${row.id}:${step.kind}`);
    try {
      const response = await fetch(`/api/admin/deals/prospect-generation?resource=company&id=${row.company_id}`, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Could not load this company.");
      const company = json.company as ProspectResearch;
      if (step.kind === "email") { setComposeFor(company); return; }
      if (!company.website) throw new Error(`${company.company_name} has no public website to audit.`);
      setNotice({ tone: "success", text: `Auditing ${company.company_name} across every brand touchpoint. This takes a moment.` });
      const auditResponse = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "generate_audit", brand_name: company.company_name, target_url: company.website, social_url: company.socials?.[0]?.url || "", company_id: company.id, prospect_id: row.id }),
      });
      const auditJson = await auditResponse.json().catch(() => ({}));
      if (!auditResponse.ok) throw new Error(auditJson.error || "The audit could not be run.");
      const auditId = auditJson.audit?.id;
      if (auditId) router.push(`/admin/deals/brand-audits?audit=${encodeURIComponent(auditId)}`);
    } catch (issue) {
      setNotice({ tone: "error", text: issue instanceof Error ? issue.message : "That step could not be started." });
    } finally { setWorking(""); }
  }, [router]);

  const open = useMemo(() => rows.find((row) => row.id === openId) || null, [rows, openId]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setOpenId(""); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", onKeyDown); };
  }, [open]);

  return (
    <main className="mx-auto max-w-[1600px] p-4 sm:p-7">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-[#0A4FE8]">Deals</p>
          <h1 className="mt-1 text-3xl font-bold text-[#07133B]">Prospect pipeline</h1>
          <p className="mt-2 max-w-3xl text-sm text-slate-500">
            Where every prospect stands, read from what has actually happened: the checklist, outreach, audits, proposals, consultations, invoices and projects. Nothing here is moved by hand.
          </p>
        </div>
        <button onClick={() => load(true)} disabled={refreshing} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8] disabled:opacity-60">
          {refreshing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Refresh
        </button>
      </header>

      {error && <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        <span>{error}</span>
        <button type="button" onClick={() => load(true)} disabled={refreshing} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-rose-200 bg-white px-3 text-xs font-semibold text-rose-700 hover:border-rose-400 disabled:opacity-60">
          {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} Try again
        </button>
      </div>}

      <PageNotice notice={notice} onDismiss={() => setNotice(null)} />

      {/* Each month shows how many prospects were first emailed in it. */}
      <section className="mb-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-slate-500">
            Year
            <select value={monthView.year} onChange={(event) => setMonthView({ ...monthView, year: Number(event.target.value) })} className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-[#07133B] outline-none focus:border-[#0A4FE8]" aria-label="Pipeline year">
              {years.map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => setMonthView({ ...monthView, month: "all" })} aria-pressed={monthView.month === "all"} className={`inline-flex h-10 items-center rounded-xl px-4 text-sm font-semibold ${monthView.month === "all" ? "bg-[#0A4FE8] text-white" : "border border-slate-200 text-slate-700 hover:border-[#0A4FE8]"}`}>All time</button>
        </div>
        <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1" role="tablist" aria-label={`Outreach by month in ${monthView.year}`}>
          {MONTHS.map((name, index) => {
            const month = index + 1;
            const active = monthView.month === month;
            const reached = outreachByMonth[keyFor(monthView.year, month)] || 0;
            const current = monthView.year === thisMonth.year && month === thisMonth.month;
            return (
              <button key={name} type="button" role="tab" aria-selected={active} onClick={() => setMonthView({ year: monthView.year, month })}
                title={`${MONTH_NAMES[index]} ${monthView.year}: ${reached} prospect${reached === 1 ? "" : "s"} first emailed`}
                className={`flex min-w-[3.75rem] flex-1 flex-col items-center rounded-xl px-2 py-2 text-sm transition ${active ? "bg-[#0A4FE8] font-semibold text-white" : `text-slate-600 hover:bg-slate-50 ${current ? "ring-1 ring-inset ring-[#0A4FE8]/30" : ""}`}`}>
                {name}
                <span className={`mt-0.5 text-[11px] ${active ? "text-white/80" : reached ? "text-slate-500" : "text-slate-300"}`}>{reached || "-"}</span>
              </button>
            );
          })}
        </div>
        <p className="px-1 text-xs text-slate-400">The number under each month is how many prospects were first emailed that month.</p>
      </section>

      {monthFigures && monthView.month !== "all" && (
        <section className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {monthFigures.map((figure) => (
            <div key={figure.stage} className="rounded-2xl border border-blue-100 bg-blue-50/50 p-3">
              <span className="block text-xs font-semibold text-slate-500">{figure.label}</span>
              <span className="mt-1 block text-2xl font-bold text-[#07133B]">{figure.total}</span>
              <span className="block text-[11px] text-slate-400">in {MONTH_NAMES[(monthView.month as number) - 1]} {monthView.year}</span>
            </div>
          ))}
        </section>
      )}

      {/* Levels a client moves through. Toggle any mix; one level opens its stages. */}
      <section className="mb-4 rounded-2xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-2">
          <LevelChip label={monthView.month === "all" ? "Everyone" : "Active this month"} total={inMonth.length} active={levels.length === 0} onClick={() => { setLevels([]); setStageFilter("all"); }} />
          {PIPELINE_LEVELS.map((level) => (
            <LevelChip key={level.key} label={level.label} hint={level.hint} total={counts[`level:${level.key}`] || 0} active={levels.includes(level.key)} tone={level.key} onClick={() => toggleLevel(level.key)} />
          ))}
        </div>
        {singleLevel && singleLevel.stages.length > 1 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
            <span className="me-1 text-xs text-slate-400">{singleLevel.label}:</span>
            <SubChip label="All" active={stageFilter === "all"} onClick={() => setStageFilter("all")} />
            {singleLevel.stages.map((key) => (
              <SubChip key={key} label={`${STAGE_LABEL[key]} · ${counts[key] || 0}`} active={stageFilter === key} onClick={() => setStageFilter(stageFilter === key ? "all" : key)} />
            ))}
          </div>
        )}
      </section>

      {/* The search box alone asks for 220px and the three chips another 420,
          so on a phone the bar stacks: search, then the chips as a strip that
          scrolls sideways, then the sort select. `sm:contents` dissolves the
          strip back into this row from the small breakpoint up, so the desktop
          bar is the same single wrapping line it always was. */}
      <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:min-w-[220px] sm:max-w-sm sm:flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search name, company, email or website" className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-[#0A4FE8]" />
        </div>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:contents">
          <ToggleChip icon={Clock} label={`Gone quiet · ${quietCount}`} active={quiet} onClick={() => setQuiet(!quiet)} />
          <ToggleChip icon={BellRing} label={`Follow-up due · ${dueCount}`} active={followUpDue} onClick={() => setFollowUpDue(!followUpDue)} />
          <ToggleChip icon={Mail} label="Has an email" active={withEmail} onClick={() => setWithEmail(!withEmail)} />
        </div>
        <select value={sortBy} onChange={(event) => setSortBy(event.target.value as typeof sortBy)} aria-label="Sort prospects" className="h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-600 outline-none focus:border-[#0A4FE8] sm:w-auto">
          <option value="recent">Latest activity first</option>
          <option value="furthest">Closest to closing first</option>
          <option value="quiet">Quietest first</option>
          <option value="name">Name A to Z</option>
        </select>
        <span className="text-xs text-slate-400 sm:ms-auto">
          {visible.length} of {inMonth.length}
          {activeFilterCount > 0 && <button type="button" onClick={clearFilters} className="ms-2 font-semibold text-[#0A4FE8] hover:underline">Clear filters</button>}
        </span>
      </div>

      <section className="overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-sm">
        {loading ? (
          <div className="grid place-items-center py-20"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
        ) : visible.length === 0 ? (
          <p className="px-5 py-16 text-center text-sm text-slate-400">
            {rows.length === 0 ? "Nothing on the checklist yet. Shortlist a company in prospect generation to start the pipeline." : "No prospect matches this view."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[940px] text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-500">
                <tr>
                  <th className="px-5 py-3">Prospect</th>
                  <th className="px-4 py-3">Stage</th>
                  <th className="px-4 py-3">Progress</th>
                  <th className="px-4 py-3">Last touch</th>
                  <th className="px-4 py-3">Next step</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setOpenId(row.id)}
                    tabIndex={0}
                    role="button"
                    aria-label={`Open ${row.company_name || row.display_name}`}
                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setOpenId(row.id); } }}
                    className="cursor-pointer hover:bg-blue-50/60 focus:bg-blue-50/60 focus:outline-none"
                  >
                    <td className="px-5 py-3">
                      <span className="block font-semibold text-[#07133B]">{row.company_name || row.display_name}</span>
                      <span className="block truncate text-xs text-slate-400">{row.email || row.display_name}</span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ${STAGE_TONE[row.stage]}`}>{STAGE_LABEL[row.stage]}</span>
                    </td>
                    <td className="px-4 py-3"><StageTrack reached={row.reached} /></td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">
                      {day(row.last_touch_at) || "Never"}
                      {row.idle_days !== null && row.idle_days >= IDLE_WARNING_DAYS && row.stage !== "project_completed" && row.stage !== "lost" && (
                        <span className="ms-2 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-700">
                          <Clock className="h-3 w-3" />{row.idle_days}d quiet
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {nextSteps(row)[0] ? (() => {
                        const step = nextSteps(row)[0];
                        const Icon = step.icon;
                        return (
                          <button type="button" onClick={(event) => { event.stopPropagation(); void act(row, step); }} disabled={working === `${row.id}:${step.kind}`}
                            className="inline-flex min-h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#0A4FE8] px-2.5 text-xs font-semibold text-[#0A4FE8] hover:bg-[#0A4FE8]/5 disabled:opacity-50">
                            {working === `${row.id}:${step.kind}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Icon className="h-3.5 w-3.5" />} {step.label}
                          </button>
                        );
                      })() : <span className="text-xs text-slate-400">{row.next_action || "-"}</span>}
                    </td>
                    <td className="px-5 py-3 text-right"><span className="inline-flex items-center gap-1 text-xs font-semibold text-[#0A4FE8]">Open <ChevronRight className="h-3.5 w-3.5" /></span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {open && (
        <ClientPanel
          row={open}
          working={working}
          onClose={() => setOpenId("")}
          onStep={(step) => void act(open, step)}
        />
      )}
      {composeFor && <FirstEmailComposer
        company={composeFor}
        onClose={() => setComposeFor(null)}
        onSent={(next) => { setNotice(next); void load(true); }}
      />}
      {proposalFor && proposalSource && <ProposalPreviewModal
        source={proposalSource}
        label={proposalFor.company_name || proposalFor.display_name}
        onClose={() => setProposalFor(null)}
        onGenerated={(proposalId) => router.push(`/admin/deals/proposals?proposal=${encodeURIComponent(proposalId)}`)}
      />}
    </main>
  );
}

const LEVEL_DOT: Record<string, string> = {
  cold: "bg-slate-400", engaged: "bg-sky-500", proposal: "bg-amber-500", closing: "bg-violet-500", won: "bg-emerald-500", lost: "bg-rose-500",
};

function LevelChip({ label, hint, total, active, tone, onClick }: { label: string; hint?: string; total: number; active: boolean; tone?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={hint} aria-pressed={active}
      className={`inline-flex h-10 items-center gap-2 rounded-xl border px-3.5 text-sm transition ${active ? "border-[#0A4FE8] bg-[#0A4FE8] text-white" : "border-slate-200 bg-white text-slate-700 hover:border-blue-200"}`}>
      {tone && <span className={`h-2 w-2 rounded-full ${active ? "bg-white" : LEVEL_DOT[tone]}`} />}
      <span className="font-medium">{label}</span>
      <span className={`rounded-md px-1.5 text-xs font-semibold ${active ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"}`}>{total}</span>
    </button>
  );
}

function SubChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`h-8 rounded-lg px-2.5 text-xs font-medium ${active ? "bg-blue-50 text-[#0A4FE8] ring-1 ring-inset ring-[#0A4FE8]/40" : "text-slate-600 hover:bg-slate-50"}`}>
      {label}
    </button>
  );
}

function ToggleChip({ icon: Icon, label, active, onClick }: { icon: typeof Mail; label: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3 text-sm ${active ? "border-[#0A4FE8] bg-blue-50 font-semibold text-[#0A4FE8]" : "border-slate-200 bg-white text-slate-600 hover:border-blue-200"}`}>
      <Icon className="h-3.5 w-3.5" /> {label}
    </button>
  );
}

/** A compact read of how far along a prospect is, one notch per stage. */
function StageTrack({ reached }: { reached: PipelineStage[] }) {
  return (
    <span className="flex gap-1">
      {PIPELINE_STAGES.map((stage) => (
        <span
          key={stage.key}
          title={`${stage.label}: ${reached.includes(stage.key) ? "reached" : "not yet"}`}
          className={`h-1.5 w-4 rounded-full ${reached.includes(stage.key) ? "bg-[#0A4FE8]" : "bg-slate-200"}`}
        />
      ))}
    </span>
  );
}

type PanelTab = "overview" | "conversations" | "proposals" | "timeline";

/**
 * The client, opened from the pipeline: how to reach them, the road to closing
 * with the next step ready to run, every conversation so far, the proposals
 * they have had, and the full timeline.
 */
function ClientPanel({ row, working, onClose, onStep }: {
  row: PipelineProspect;
  working: string;
  onClose: () => void;
  onStep: (step: NextStep) => void;
}) {
  const [tab, setTab] = useState<PanelTab>("overview");
  const [detail, setDetail] = useState<PipelineContactDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [copied, setCopied] = useState("");

  useEffect(() => {
    let cancelled = false;
    setDetail(null); setLoadError(""); setTab("overview");
    void (async () => {
      try {
        const response = await fetch(`/api/admin/deals?resource=pipeline_detail&id=${encodeURIComponent(row.id)}`, { cache: "no-store" });
        const json = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(json.error || "The client details could not be loaded.");
        if (!cancelled) setDetail(json.detail);
      } catch (issue) {
        if (!cancelled) setLoadError(issue instanceof Error ? issue.message : "The client details could not be loaded.");
      }
    })();
    return () => { cancelled = true; };
  }, [row.id]);

  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(value); window.setTimeout(() => setCopied(""), 1500); } catch { /* clipboard blocked */ }
  };

  /** Re-reads the card so a detail just added or removed shows at once. */
  const reloadDetail = async () => {
    const response = await fetch(`/api/admin/deals?resource=pipeline_detail&id=${encodeURIComponent(row.id)}`, { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.ok) setDetail(payload.detail);
  };

  const addContactPoint = async (kind: string, value: string, label: string) => {
    try {
      const response = await fetch("/api/admin/deals/contact-points", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prospectId: row.id, kind, value, label }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "That could not be added.");
      await reloadDetail();
      return true;
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That could not be added.");
      return false;
    }
  };

  const removeContactPoint = async (id: string, value: string) => {
    if (!(await appConfirm({
      title: "Remove this detail?",
      message: `${value} comes off this prospect. Anything research found stays.`,
      confirmLabel: "Remove",
      destructive: true,
    }))) return;
    try {
      const response = await fetch("/api/admin/deals/contact-points", {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "That could not be removed.");
      await reloadDetail();
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That could not be removed.");
    }
  };

  /** The id of a hand-added point, when this value is one. */
  const addedId = (kind: string, value: string) => detail?.addedContacts
    .find((entry) => entry.kind === kind && entry.value.toLowerCase() === value.toLowerCase())?.id || null;

  const steps = nextSteps(row);
  const currentIndex = PIPELINE_STAGES.findIndex((stage) => stage.key === row.stage);
  const level = PIPELINE_LEVELS.find((entry) => entry.key === levelOf(row.stage));
  const tabs: Array<{ key: PanelTab; label: string; count?: number }> = [
    { key: "overview", label: "Overview" },
    { key: "conversations", label: "Conversations", count: detail?.conversations.length },
    { key: "proposals", label: "Proposals", count: detail?.proposals.length },
    { key: "timeline", label: "Timeline", count: row.events.length },
  ];

  return (
    <div className="layer-modal-top fixed inset-0 flex justify-end bg-[#07133B]/50 backdrop-blur-sm" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
      <aside role="dialog" aria-modal="true" aria-label={row.company_name || row.display_name} className="flex h-full w-full max-w-2xl flex-col bg-white shadow-[0_28px_80px_rgba(7,19,59,0.28)]">
        <div className="border-b border-slate-100 px-5 pt-5 sm:px-7">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-bold text-[#07133B]">{row.company_name || row.display_name}</h2>
              <p className="mt-0.5 truncate text-xs text-slate-400">{[row.email, row.website?.replace(/^https?:\/\/(www\.)?/, "")].filter(Boolean).join(" · ") || row.display_name}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ${STAGE_TONE[row.stage]}`}>{STAGE_LABEL[row.stage]}</span>
                {level && <span className="inline-flex items-center gap-1.5 text-xs text-slate-500"><span className={`h-2 w-2 rounded-full ${LEVEL_DOT[level.key]}`} />{level.label}</span>}
                {row.stage_reached_at && <span className="text-xs text-slate-400">since {day(row.stage_reached_at)}</span>}
              </div>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-5 w-5" /></button>
          </div>
          <div className="-mb-px mt-4 flex gap-1 overflow-x-auto" role="tablist">
            {tabs.map((entry) => (
              <button key={entry.key} type="button" role="tab" aria-selected={tab === entry.key} onClick={() => setTab(entry.key)}
                className={`whitespace-nowrap border-b-2 px-3 pb-2.5 text-sm ${tab === entry.key ? "border-[#0A4FE8] font-semibold text-[#0A4FE8]" : "border-transparent text-slate-500 hover:text-slate-700"}`}>
                {entry.label}{typeof entry.count === "number" ? <span className="ms-1.5 text-xs text-slate-400">{entry.count}</span> : null}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-7">
          {loadError && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{loadError}</p>}

          {tab === "overview" && (
            <>
              {/* The road to a closed sale: done, where they are, and what is next. */}
              <section className="rounded-2xl border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-[#07133B]">Road to closing</h3>
                {row.stage === "lost" ? (
                  <p className="mt-2 text-sm text-rose-600">This prospect is marked as not going ahead.</p>
                ) : (
                  // An explicit template rather than grid-cols-5: the shared
                  // phone stylesheet flattens the named multi-column classes to
                  // one column, which would stack the ten stage markers down
                  // the panel instead of reading as a ladder.
                  <ol className="mt-3 grid grid-cols-[repeat(5,minmax(0,1fr))] gap-1 sm:grid-cols-[repeat(10,minmax(0,1fr))]">
                    {PIPELINE_STAGES.map((stage, index) => {
                      const done = row.reached.includes(stage.key);
                      const current = stage.key === row.stage;
                      return (
                        <li key={stage.key} title={`${stage.label}: ${stage.hint}`} className="flex flex-col items-center gap-1 text-center">
                          <span className={`grid h-6 w-6 place-items-center rounded-full text-[10px] font-semibold ${current ? "bg-[#0A4FE8] text-white ring-4 ring-blue-100" : done ? "bg-blue-100 text-[#0A4FE8]" : "border border-slate-200 text-slate-400"}`}>
                            {done && !current ? <Check className="h-3 w-3" /> : index + 1}
                          </span>
                          <span className={`text-[10px] leading-tight ${current ? "font-semibold text-[#07133B]" : done ? "text-slate-600" : "text-slate-400"}`}>{stage.label}</span>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {steps.length === 0 && detail && <BusinessHoursBadge clock={detail.clock} className="mt-4" />}
                {steps.length > 0 && (
                  <div className="mt-4 rounded-xl bg-blue-50/70 p-3">
                    <p className="text-xs text-slate-600">
                      <span className="font-semibold text-[#07133B]">Next: </span>
                      {currentIndex >= 0 && currentIndex < PIPELINE_STAGES.length - 1 ? `move them to ${PIPELINE_STAGES[currentIndex + 1].label.toLowerCase()}. ` : ""}
                      {row.next_action ? `Noted: ${row.next_action}` : ""}
                      {row.follow_up_at ? ` Follow up ${day(row.follow_up_at)}.` : ""}
                    </p>
                    {/* Right where the email is sent from: is it their working day? */}
                    {detail ? <BusinessHoursBadge clock={detail.clock} className="mt-2.5" /> : !loadError && (
                      <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs text-slate-400"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking their local time</p>
                    )}
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {steps.map((step, index) => {
                        const Icon = step.icon;
                        const busy = working === `${row.id}:${step.kind}`;
                        return (
                          <button key={step.label} type="button" onClick={() => onStep(step)} disabled={busy || Boolean(working)}
                            className={`inline-flex min-h-9 items-center gap-2 rounded-xl px-3.5 text-sm font-semibold disabled:opacity-50 ${index === 0 ? "bg-[#0A4FE8] text-white" : "border border-slate-200 bg-white text-slate-700 hover:border-[#0A4FE8]"}`}>
                            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />} {step.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-[#07133B]">Contact</h3>
                {!detail && !loadError ? (
                  <div className="grid h-24 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
                ) : detail ? (
                  <div className="mt-3 space-y-4">
                    <ContactGroup icon={Mail} title="Emails" empty="No email on file yet."
                      action={<AddContactPoint kind="email" label="New email address" placeholder="name@company.com" onAdd={addContactPoint} />}>
                      {detail.emails.map((entry) => (
                        <ContactLine key={entry.email} primary={entry.email} secondary={entry.label} href={`mailto:${entry.email}`} copied={copied === entry.email} onCopy={() => void copy(entry.email)}
                          onRemove={addedId("email", entry.email) ? () => void removeContactPoint(addedId("email", entry.email)!, entry.email) : undefined} />
                      ))}
                    </ContactGroup>
                    <ContactGroup icon={Phone} title="Phone" empty="No phone number on file yet."
                      action={<AddContactPoint kind="phone" label="New phone number" placeholder="+234 801 234 5678" onAdd={addContactPoint} />}>
                      {detail.phones.map((entry) => {
                        const digits = entry.phone.replace(/\D/g, "");
                        return (
                          <ContactLine key={entry.phone} primary={entry.phone} secondary={entry.label} href={`tel:${entry.phone.replace(/[^\d+]/g, "")}`} copied={copied === entry.phone} onCopy={() => void copy(entry.phone)}
                            onRemove={addedId("phone", entry.phone) ? () => void removeContactPoint(addedId("phone", entry.phone)!, entry.phone) : undefined}
                            extra={digits.length >= 8 ? <a href={`https://wa.me/${digits}`} target="_blank" rel="noreferrer" className="text-xs font-semibold text-emerald-600 hover:underline">WhatsApp</a> : null} />
                        );
                      })}
                    </ContactGroup>
                    <ContactGroup icon={Globe} title="Social media" empty="No social accounts found yet."
                      action={<AddContactPoint kind="social" label="New profile link" placeholder="linkedin.com/company/..." onAdd={addContactPoint} />}>
                      {detail.socials.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {detail.socials.map((entry) => {
                            const added = addedId("social", entry.url);
                            return (
                              <span key={entry.url} className="inline-flex items-center">
                                <a href={entry.url} target="_blank" rel="noreferrer" title={entry.url}
                                  className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                                  {entry.platform} <ExternalLink className="h-3 w-3" />
                                </a>
                                {added ? (
                                  <button type="button" onClick={() => void removeContactPoint(added, entry.url)}
                                    aria-label={`Remove ${entry.url}`}
                                    className="ml-1 grid h-6 w-6 place-items-center rounded-md text-slate-400 hover:text-rose-600">
                                    <RemoveIcon className="h-3 w-3" />
                                  </button>
                                ) : null}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </ContactGroup>
                    {detail.people.length > 0 && (
                      <ContactGroup icon={UserRound} title="People" empty="">
                        {detail.people.map((person) => (
                          <div key={`${person.name}-${person.email}`} className="rounded-xl bg-slate-50 px-3 py-2">
                            <p className="text-sm font-medium text-[#07133B]">{person.name}{person.title ? <span className="font-normal text-slate-500"> · {person.title}</span> : null}</p>
                            <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-slate-500">
                              {person.email && <a href={`mailto:${person.email}`} className="hover:text-[#0A4FE8]">{person.email}</a>}
                              {person.phone && <a href={`tel:${person.phone.replace(/[^\d+]/g, "")}`} className="hover:text-[#0A4FE8]">{person.phone}</a>}
                              {person.linkedin && <a href={person.linkedin} target="_blank" rel="noreferrer" className="hover:text-[#0A4FE8]">LinkedIn</a>}
                            </p>
                          </div>
                        ))}
                      </ContactGroup>
                    )}
                    {(detail.location || detail.industry) && (
                      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                        {detail.location && <span className="inline-flex items-center gap-1"><MapPin className="h-3.5 w-3.5" />{detail.location}</span>}
                        {detail.industry && <span className="inline-flex items-center gap-1"><Building2 className="h-3.5 w-3.5" />{detail.industry}</span>}
                      </p>
                    )}
                  </div>
                ) : null}
              </section>

              <div className="flex flex-wrap gap-2">
                {row.company_id && <Link href={`/admin/deals/prospect-generation?company=${row.company_id}`} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8]"><Building2 className="h-3.5 w-3.5" /> Company research</Link>}
                <Link href="/admin/deals/prospects" className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8]"><ClipboardCheck className="h-3.5 w-3.5" /> Checklist entry</Link>
                {row.audit_id && <Link href={`/admin/deals/brand-audits?audit=${row.audit_id}`} className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8]"><FileText className="h-3.5 w-3.5" /> Brand audit</Link>}
                {row.website && <a href={row.website} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8]"><ExternalLink className="h-3.5 w-3.5" /> Website</a>}
              </div>
            </>
          )}

          {tab === "conversations" && (
            <>
              <LogConversation prospectId={row.id} onLogged={setDetail} />
              {!detail && !loadError ? (
                <div className="grid h-24 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
              ) : detail && detail.conversations.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-400">No conversations yet. Emails and proposals sent from Deals appear here, and so does anything you log above.</p>
              ) : (
                <ol className="space-y-3">
                  {detail?.conversations.map((entry) => <ConversationItem key={entry.id} entry={entry} />)}
                </ol>
              )}
            </>
          )}

          {tab === "proposals" && (
            !detail && !loadError ? (
              <div className="grid h-24 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
            ) : detail && detail.proposals.length === 0 ? (
              <div className="py-6 text-center">
                <p className="text-sm text-slate-400">No proposal has been raised for this client yet.</p>
                {steps.some((step) => step.kind === "proposal") && (
                  <button type="button" onClick={() => onStep(steps.find((step) => step.kind === "proposal")!)} className="mt-3 inline-flex min-h-9 items-center gap-2 rounded-xl bg-[#0A4FE8] px-3.5 text-sm font-semibold text-white"><FileText className="h-4 w-4" /> Draft a proposal</button>
                )}
              </div>
            ) : (
              <ul className="space-y-2">
                {detail?.proposals.map((proposal) => (
                  <li key={proposal.id}>
                    <Link href={`/admin/deals/proposals?proposal=${proposal.id}`} className="block rounded-2xl border border-slate-200 p-4 hover:border-[#0A4FE8]">
                      <div className="flex items-start justify-between gap-3">
                        <p className="min-w-0 font-medium text-[#07133B]">{proposal.title}</p>
                        <span className="shrink-0 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold capitalize text-slate-600">{proposal.stage.replace(/_/g, " ")}</span>
                      </div>
                      <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                        <span>{proposal.sent_at ? `Sent ${day(proposal.sent_at)}${proposal.send_count > 1 ? ` (${proposal.send_count} times)` : ""}` : "Not sent yet"}</span>
                        <span>{proposal.first_viewed_at ? `Opened ${day(proposal.first_viewed_at)} · ${proposal.view_count} view${proposal.view_count === 1 ? "" : "s"}` : proposal.sent_at ? "Not opened yet" : ""}</span>
                        {proposal.value ? <span>{proposal.currency || ""} {proposal.value.toLocaleString()}</span> : null}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            )
          )}

          {tab === "timeline" && (
            row.events.length === 0 ? (
              <p className="text-sm text-slate-400">Nothing recorded yet.</p>
            ) : (
              <ol className="space-y-3">
                {row.events.map((event, index) => (
                  <li key={`${event.occurred_at}-${index}`} className="flex gap-3 text-sm">
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${event.stage ? "bg-[#0A4FE8]" : "bg-slate-300"}`} />
                    <span className="min-w-0">
                      <span className="font-medium text-[#07133B]">{event.event_type}</span>
                      {event.detail ? <span className="text-slate-600"> · {event.detail}</span> : null}
                      <span className="block text-xs text-slate-400">{when(event.occurred_at)} · from {event.source}</span>
                    </span>
                  </li>
                ))}
              </ol>
            )
          )}
        </div>
      </aside>
    </div>
  );
}

function ContactGroup({ icon: Icon, title, empty, action, children }: { icon: typeof Mail; title: string; empty: string; action?: React.ReactNode; children: React.ReactNode }) {
  const items = Array.isArray(children) ? children.filter(Boolean) : children ? [children] : [];
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500"><Icon className="h-3.5 w-3.5" /> {title}</p>
        {action}
      </div>
      {items.length ? <div className="space-y-1.5">{children}</div> : empty ? <p className="text-xs text-slate-400">{empty}</p> : null}
    </div>
  );
}

/**
 * Adding a detail to a prospect by hand.
 *
 * Collapsed to a single "Add" until it is wanted, because the card is read far
 * more often than it is written to.
 */
function AddContactPoint({ kind, label, placeholder, onAdd }: {
  kind: "email" | "phone" | "social";
  label: string;
  placeholder: string;
  onAdd: (kind: string, value: string, note: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 text-xs font-semibold text-[#0A4FE8] hover:underline">
        <Plus className="h-3 w-3" /> Add
      </button>
    );
  }

  return (
    <form
      className="flex w-full flex-col gap-1.5"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!value.trim() || busy) return;
        setBusy(true);
        const ok = await onAdd(kind, value.trim(), note.trim());
        setBusy(false);
        if (ok) { setValue(""); setNote(""); setOpen(false); }
      }}
    >
      <div className="flex gap-1.5">
        <input autoFocus value={value} onChange={(event) => setValue(event.target.value)} placeholder={placeholder}
          aria-label={label}
          className="h-8 min-w-0 flex-1 rounded-lg border border-slate-200 px-2 text-xs outline-none focus:border-[#0A4FE8]" />
        <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="What it is"
          aria-label={`What this ${kind} is for`}
          className="h-8 w-24 rounded-lg border border-slate-200 px-2 text-xs outline-none focus:border-[#0A4FE8]" />
      </div>
      <div className="flex gap-1.5">
        <button type="submit" disabled={busy || !value.trim()}
          className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#0A4FE8] px-2.5 text-[11px] font-semibold text-white disabled:opacity-50">
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />} Save
        </button>
        <button type="button" onClick={() => { setOpen(false); setValue(""); setNote(""); }}
          className="h-7 rounded-lg px-2 text-[11px] font-semibold text-slate-500 hover:text-slate-700">
          Cancel
        </button>
      </div>
    </form>
  );
}

function ContactLine({ primary, secondary, href, copied, onCopy, extra, onRemove }: { primary: string; secondary: string; href: string; copied: boolean; onCopy: () => void; extra?: React.ReactNode; onRemove?: () => void }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-slate-50 px-3 py-2">
      <div className="min-w-0 flex-1">
        <a href={href} className="block truncate text-sm font-medium text-[#07133B] hover:text-[#0A4FE8]">{primary}</a>
        <p className="truncate text-[11px] text-slate-400">{secondary}</p>
      </div>
      {extra}
      <button type="button" onClick={onCopy} aria-label={`Copy ${primary}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white hover:text-[#0A4FE8]">
        {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      {onRemove ? (
        // Only on a detail the team typed in. A researched one comes back on
        // the next pass, so offering to remove it would be a false promise.
        <button type="button" onClick={onRemove} aria-label={`Remove ${primary}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white hover:text-rose-600">
          <RemoveIcon className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}

function ConversationItem({ entry }: { entry: PipelineContactDetail["conversations"][number] }) {
  const [expanded, setExpanded] = useState(false);
  const inbound = entry.direction === "inbound";
  // A logged entry names how it happened; what Deals sent itself was an email.
  const channel = entry.kind === "logged"
    ? CONVERSATION_CHANNELS.find((item) => item.key === entry.channel)?.label || "Note"
    : "Email";
  const long = entry.body.length > 280;
  return (
    <li className={`rounded-2xl border p-4 ${inbound ? "border-emerald-100 bg-emerald-50/40" : "border-slate-200 bg-white"}`}>
      <div className="flex items-start gap-3">
        <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full ${inbound ? "bg-emerald-100 text-emerald-700" : "bg-blue-50 text-[#0A4FE8]"}`}>
          {inbound ? <ArrowDownLeft className="h-3.5 w-3.5" /> : <ArrowUpRight className="h-3.5 w-3.5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-[#07133B]">{entry.title}</p>
          <p className="mt-0.5 text-xs text-slate-400">
            {channel} · {when(entry.at)}{entry.actor ? ` · ${entry.actor}` : ""}
          </p>
          {entry.people.length > 0 && <p className="mt-1 truncate text-xs text-slate-500">To {entry.people.join(", ")}</p>}
          {entry.body && (
            <p className="mt-2 whitespace-pre-line text-sm text-slate-600">
              {long && !expanded ? `${entry.body.slice(0, 280).trim()}...` : entry.body}
              {long && <button type="button" onClick={() => setExpanded(!expanded)} className="ms-1 text-xs font-semibold text-[#0A4FE8]">{expanded ? "Show less" : "Read all"}</button>}
            </p>
          )}
          {entry.kind === "outreach" && !entry.body && <p className="mt-1 text-xs text-slate-400">The email text was not kept for messages sent before this view existed.</p>}
        </div>
      </div>
    </li>
  );
}

/**
 * Writes a conversation onto the client's record. The unsent note is kept in
 * this browser (text only) so a refresh does not lose it.
 */
function LogConversation({ prospectId, onLogged }: { prospectId: string; onLogged: (detail: PipelineContactDetail) => void }) {
  const draftKey = `cds-pipeline-log:${prospectId}`;
  const [channel, setChannel] = useState<string>("call");
  const [direction, setDirection] = useState<"outbound" | "inbound">("outbound");
  const [summary, setSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(draftKey) || "null");
      if (saved && typeof saved.summary === "string") {
        setSummary(saved.summary); if (saved.channel) setChannel(saved.channel); if (saved.direction) setDirection(saved.direction);
      } else { setSummary(""); }
    } catch { /* storage unavailable */ }
  }, [draftKey]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        if (summary.trim()) window.localStorage.setItem(draftKey, JSON.stringify({ summary, channel, direction }));
        else window.localStorage.removeItem(draftKey);
      } catch { /* storage unavailable */ }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draftKey, summary, channel, direction]);

  const save = async () => {
    if (!summary.trim()) return;
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/admin/deals", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "log_conversation", id: prospectId, channel, direction, summary }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The conversation could not be saved.");
      setSummary("");
      try { window.localStorage.removeItem(draftKey); } catch { /* storage unavailable */ }
      if (json.detail) onLogged(json.detail);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The conversation could not be saved.");
    } finally { setSaving(false); }
  };

  return (
    <section className="rounded-2xl border border-slate-200 p-4">
      <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#07133B]"><MessageSquareText className="h-4 w-4 text-[#0A4FE8]" /> Log a conversation</h3>
      <div className="mt-3 flex flex-wrap gap-2">
        <select value={channel} onChange={(event) => setChannel(event.target.value)} aria-label="Channel" className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-700 outline-none focus:border-[#0A4FE8]">
          {CONVERSATION_CHANNELS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
        </select>
        <div className="inline-flex rounded-lg border border-slate-200 p-0.5">
          {(["outbound", "inbound"] as const).map((value) => (
            <button key={value} type="button" onClick={() => setDirection(value)} aria-pressed={direction === value}
              className={`h-8 rounded-md px-2.5 text-xs font-medium ${direction === value ? "bg-[#0A4FE8] text-white" : "text-slate-600"}`}>
              {value === "outbound" ? "We reached out" : "They reached us"}
            </button>
          ))}
        </div>
      </div>
      <textarea value={summary} onChange={(event) => setSummary(event.target.value.slice(0, 2000))} rows={3}
        placeholder="What was said, what they want, and what happens next."
        className="mt-2 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0A4FE8]" />
      {error && <p className="mt-1 text-xs text-rose-600">{error}</p>}
      <div className="mt-2 flex justify-end">
        <button type="button" onClick={() => void save()} disabled={saving || !summary.trim()} className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-50">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Save
        </button>
      </div>
    </section>
  );
}
