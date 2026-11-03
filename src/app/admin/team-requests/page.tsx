"use client";

/**
 * The team requests queue.
 *
 * A request is read, asked about, and then decided, so the page is built in
 * that order: the queue on the left, one request open on the right with the
 * member's own words, the conversation so far, and the two buttons that end
 * it. A decline asks for a reason before it will go through, because the
 * member reads that reason and decides from it whether to ask again.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BadgeDollarSign, BedDouble, BookOpen, CircleHelp, Inbox, Laptop, Loader2,
  MessageSquare, Plane, ThumbsDown, ThumbsUp,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
import {
  REQUEST_STATUS_LABELS,
  requestKind,
  type RequestField,
} from "@/lib/team-requests";

const ICONS: Record<string, LucideIcon> = {
  overnight_stay: BedDouble,
  book: BookOpen,
  role_review: BadgeDollarSign,
  equipment: Laptop,
  time_off: Plane,
  other: CircleHelp,
};

const TONES: Record<string, string> = {
  submitted: "bg-blue-50 text-[#0A4FE8]",
  in_review: "bg-blue-50 text-[#0A4FE8]",
  needs_info: "bg-amber-50 text-amber-700",
  approved: "bg-emerald-50 text-emerald-700",
  declined: "bg-rose-50 text-rose-700",
  withdrawn: "bg-slate-100 text-slate-500",
};

type RequestRow = {
  id: string;
  team_member_id: string;
  full_name: string;
  role_title: string | null;
  department: string | null;
  email: string;
  kind: string;
  subject: string;
  details: string;
  fields: Record<string, string>;
  status: string;
  submitted_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
};

type RequestEvent = {
  id: string;
  request_id: string;
  actor_kind: string;
  actor_name: string | null;
  event_type: string;
  body: string | null;
  created_at: string;
};

function when(value: string | null) {
  if (!value) return "";
  return new Date(value).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join("") || "?";
}

export default function AdminTeamRequestsPage() {
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [events, setEvents] = useState<RequestEvent[]>([]);
  const [counts, setCounts] = useState<Array<{ status: string; total: number }>>([]);
  const [filter, setFilter] = useState<"open" | "settled" | "all">("open");
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState("");
  const [note, setNote] = useState("");
  const [question, setQuestion] = useState("");

  const load = useCallback(async (status: string) => {
    setLoading(true);
    try {
      const response = await fetch(`/api/admin/team-requests?status=${status}`, { credentials: "include", cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "Could not load requests.");
      setRows(json.requests || []);
      setEvents(json.events || []);
      setCounts(json.counts || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load requests.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(filter); }, [filter, load]);

  // Opening a request marks it as being looked at, so the member stops
  // wondering whether anyone has seen it.
  useEffect(() => {
    if (!selectedId) return;
    const row = rows.find((entry) => entry.id === selectedId);
    if (row?.status !== "submitted") return;
    void fetch("/api/admin/team-requests", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "open", id: selectedId }),
    }).then(() => load(filter));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const selected = useMemo(() => rows.find((row) => row.id === selectedId) || null, [rows, selectedId]);
  const thread = useMemo(
    () => events.filter((entry) => entry.request_id === selectedId && (entry.event_type === "comment" || entry.event_type === "status_changed")),
    [events, selectedId],
  );
  const waiting = counts.filter((entry) => ["submitted", "in_review", "needs_info"].includes(entry.status))
    .reduce((sum, entry) => sum + Number(entry.total || 0), 0);

  async function act(action: string, payload: Record<string, unknown> = {}) {
    if (!selected) return;
    setWorking(action);
    try {
      const response = await fetch("/api/admin/team-requests", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: selected.id, ...payload }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "That could not be saved.");
      setNote(""); setQuestion("");
      await load(filter);
      toast.success(action === "decide" ? "The member has been told." : "Sent.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That could not be saved.");
    } finally {
      setWorking("");
    }
  }

  return (
    <main className="min-h-screen bg-[#F5F8FF] px-4 py-6 sm:px-6">
      <div className="mx-auto w-full max-w-6xl">
        <header className="mb-5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-[#0A4FE8]">HRM</p>
          <h1 className="mt-1 text-2xl font-bold text-[#07133B]">Team requests</h1>
          <p className="mt-1 text-sm text-slate-500">
            {waiting > 0
              ? `${waiting} ${waiting === 1 ? "request is" : "requests are"} waiting on an answer.`
              : "Nothing is waiting on an answer."}
          </p>
        </header>

        <div className="mb-4 inline-flex rounded-xl border border-slate-200 bg-white p-1">
          {([["open", "Waiting"], ["settled", "Answered"], ["all", "Everything"]] as const).map(([value, label]) => (
            <button key={value} type="button" onClick={() => { setFilter(value); setSelectedId(""); }}
              className={`inline-flex h-9 items-center rounded-lg px-3 text-xs font-semibold ${filter === value ? "bg-[#0A4FE8] text-white" : "text-slate-600"}`}>
              {label}
            </button>
          ))}
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,360px)_1fr]">
          <section className="rounded-2xl border border-slate-200 bg-white p-2">
            {loading ? (
              <p className="py-10 text-center text-sm text-slate-400"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading</p>
            ) : rows.length === 0 ? (
              <p className="py-10 text-center text-sm text-slate-400">Nothing here.</p>
            ) : (
              <ul className="space-y-1">
                {rows.map((row) => {
                  const Icon = ICONS[row.kind] || Inbox;
                  const active = row.id === selectedId;
                  return (
                    <li key={row.id}>
                      <button type="button" onClick={() => setSelectedId(row.id)}
                        className={`flex w-full items-start gap-3 rounded-xl p-3 text-left transition ${active ? "bg-blue-50" : "hover:bg-slate-50"}`}>
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-100 text-[10px] font-bold text-slate-600">
                          {initials(row.full_name)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-[#07133B]">{row.subject || requestKind(row.kind)?.label}</span>
                          <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-400">
                            <Icon className="h-3 w-3" /> {row.full_name} · {when(row.submitted_at)}
                          </span>
                        </span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${TONES[row.status] || "bg-slate-100 text-slate-600"}`}>
                          {REQUEST_STATUS_LABELS[row.status] || row.status}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5">
            {!selected ? (
              <p className="py-16 text-center text-sm text-slate-400">Open a request to read it.</p>
            ) : (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-[#07133B]">{selected.subject || requestKind(selected.kind)?.label}</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {requestKind(selected.kind)?.label} · {selected.full_name}
                      {selected.role_title ? `, ${selected.role_title}` : ""}
                      {selected.department ? ` · ${selected.department}` : ""}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400">Sent {when(selected.submitted_at)}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-1 text-[10.5px] font-semibold ${TONES[selected.status] || "bg-slate-100 text-slate-600"}`}>
                    {REQUEST_STATUS_LABELS[selected.status] || selected.status}
                  </span>
                </div>

                {Object.keys(selected.fields || {}).length > 0 && (
                  <dl className="mt-4 grid gap-x-6 gap-y-2 rounded-xl bg-slate-50 p-4 text-xs sm:grid-cols-2">
                    {((requestKind(selected.kind)?.fields || []) as readonly RequestField[])
                      .filter((field) => selected.fields[field.key])
                      .map((field) => (
                        <div key={field.key}>
                          <dt className="text-slate-400">{field.label}</dt>
                          <dd className="mt-0.5 font-semibold text-slate-700">{selected.fields[field.key]}</dd>
                        </div>
                      ))}
                  </dl>
                )}

                <p className="mt-4 whitespace-pre-line text-sm leading-6 text-slate-700">{selected.details}</p>

                {thread.length > 0 && (
                  <ul className="mt-4 space-y-2 border-t border-slate-100 pt-4">
                    {thread.map((entry) => (
                      <li key={entry.id} className={`rounded-xl px-3 py-2 text-xs leading-5 ${entry.actor_kind === "admin" ? "bg-blue-50 text-[#07133B]" : "bg-slate-50 text-slate-700"}`}>
                        <span className="block text-[10.5px] font-semibold text-slate-500">
                          {entry.actor_kind === "admin" ? entry.actor_name || "Management" : selected.full_name} · {when(entry.created_at)}
                          {entry.event_type === "status_changed" ? " · decision" : ""}
                        </span>
                        {entry.body && <span className="mt-0.5 block">{entry.body}</span>}
                      </li>
                    ))}
                  </ul>
                )}

                {selected.decision_note && !["submitted", "in_review", "needs_info"].includes(selected.status) && (
                  <div className={`mt-4 rounded-xl p-3 text-sm leading-6 ${selected.status === "approved" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                    <p className="text-[11px] font-semibold uppercase tracking-wide opacity-70">
                      {selected.status === "approved" ? "Approved" : "Declined"}
                      {selected.decided_by ? ` by ${selected.decided_by}` : ""}
                      {selected.decided_at ? ` · ${when(selected.decided_at)}` : ""}
                    </p>
                    <p className="mt-1">{selected.decision_note}</p>
                  </div>
                )}

                {["submitted", "in_review", "needs_info"].includes(selected.status) && (
                  <div className="mt-5 border-t border-slate-100 pt-4">
                    <label className="block">
                      <span className="mb-1.5 block text-xs font-semibold text-slate-600">Ask them something first</span>
                      <div className="flex flex-wrap gap-2">
                        <input value={question} onChange={(event) => setQuestion(event.target.value)}
                          placeholder="What would you need to know before deciding?"
                          className="h-10 min-w-0 flex-1 rounded-xl border border-slate-200 px-3 text-xs outline-none focus:border-[#0A4FE8]" />
                        <button type="button" onClick={() => void act("ask", { body: question })} disabled={!question.trim() || working === "ask"}
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-[#0A4FE8] px-3 text-xs font-semibold text-[#0A4FE8] disabled:opacity-50">
                          {working === "ask" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageSquare className="h-3.5 w-3.5" />} Ask
                        </button>
                      </div>
                    </label>

                    <label className="mt-4 block">
                      <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                        Your answer to them <span className="font-normal text-slate-400">(required to decline)</span>
                      </span>
                      <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3}
                        placeholder="What you decided and why. The member reads this."
                        className="w-full rounded-xl border border-slate-200 p-3 text-sm leading-6 outline-none focus:border-[#0A4FE8]" />
                    </label>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" onClick={() => void act("decide", { outcome: "approved", note })} disabled={working === "decide"}
                        className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-60">
                        {working === "decide" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ThumbsUp className="h-4 w-4" />} Approve
                      </button>
                      <button type="button" onClick={() => void act("decide", { outcome: "declined", note })} disabled={working === "decide"}
                        className="inline-flex h-11 items-center gap-2 rounded-xl border border-rose-200 px-5 text-sm font-semibold text-rose-700 disabled:opacity-60">
                        <ThumbsDown className="h-4 w-4" /> Decline
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
