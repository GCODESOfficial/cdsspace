"use client";

/**
 * Requests a member makes of the company.
 *
 * One page for all of them: the form for the kind they picked in the header
 * menu, and the list of what they have already asked for with the answer
 * attached. A request is a thing with a state, not a message that may or may
 * not have been read, which is the whole point of moving these off chat.
 *
 * The form saves itself as a draft while it is being written, so a long case
 * for a role review survives a refresh or a closed laptop. Nothing reaches a
 * reviewer until Send is pressed.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft, BadgeDollarSign, BedDouble, BookOpen, Check, CircleHelp, Clock3, Inbox, Laptop,
  Loader2, MessageSquare, Plane, Send, X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { appConfirm } from "@/lib/app-notify";
import {
  REQUEST_KINDS,
  REQUEST_STATUS_LABELS,
  isOpenRequest,
  missingForSubmit,
  requestKind,
  type RequestField,
  type RequestKind,
} from "@/lib/team-requests";

const ICONS: Record<string, LucideIcon> = {
  overnight_stay: BedDouble,
  book: BookOpen,
  role_review: BadgeDollarSign,
  equipment: Laptop,
  time_off: Plane,
  other: CircleHelp,
};

type RequestRow = {
  id: string;
  kind: string;
  subject: string;
  details: string;
  fields: Record<string, string>;
  status: string;
  submitted_at: string | null;
  decided_at: string | null;
  decided_by: string | null;
  decision_note: string | null;
  created_at: string;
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

const TONES: Record<string, string> = {
  draft: "bg-slate-100 text-slate-600",
  submitted: "bg-blue-50 text-[#0A4FE8]",
  in_review: "bg-blue-50 text-[#0A4FE8]",
  needs_info: "bg-amber-50 text-amber-700",
  approved: "bg-emerald-50 text-emerald-700",
  declined: "bg-rose-50 text-rose-700",
  withdrawn: "bg-slate-100 text-slate-500",
};

function when(value: string | null) {
  if (!value) return "";
  return new Date(value).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export default function TeamRequestsPage() {
  const router = useRouter();
  const params = useSearchParams();
  const requested = params.get("new") || "";

  const [rows, setRows] = useState<RequestRow[]>([]);
  const [events, setEvents] = useState<RequestEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<RequestKind | "">("");
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [sending, setSending] = useState(false);
  const [openId, setOpenId] = useState("");
  const [reply, setReply] = useState("");
  const dirty = useRef(false);

  const spec = kind ? requestKind(kind) : null;

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/team/requests", { credentials: "include", cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (response.ok && json.ok) {
        setRows(json.requests || []);
        setEvents(json.events || []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // The header menu opens this page with a kind already chosen. An unfinished
  // draft of that kind is what the form opens on, so nobody retypes a case
  // they already started writing.
  useEffect(() => {
    if (!requested || !requestKind(requested)) return;
    setKind(requested as RequestKind);
    const draft = rows.find((row) => row.kind === requested && row.status === "draft");
    setSubject(draft?.subject || "");
    setDetails(draft?.details || "");
    setFields(draft?.fields || {});
    dirty.current = false;
  }, [requested, rows]);

  /** Saves the draft, quietly, a moment after typing stops. */
  const saveDraft = useCallback(async () => {
    if (!kind) return;
    setSaveState("saving");
    try {
      const response = await fetch("/api/team/requests", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", kind, subject, details, fields }),
      });
      if (!response.ok) throw new Error();
      setSaveState("saved");
      dirty.current = false;
    } catch {
      setSaveState("error");
    }
  }, [details, fields, kind, subject]);

  useEffect(() => {
    if (!kind || !dirty.current) return;
    if (!subject.trim() && !details.trim() && !Object.keys(fields).length) return;
    const timer = window.setTimeout(() => void saveDraft(), 1200);
    return () => window.clearTimeout(timer);
  }, [subject, details, fields, kind, saveDraft]);

  const setField = (key: string, value: string) => {
    dirty.current = true;
    setFields((current) => ({ ...current, [key]: value }));
  };

  const send = async () => {
    if (!kind || !spec) return;
    const missing = missingForSubmit(kind, { subject, details, fields });
    if (missing.length) { toast.error(`Fill these in first: ${missing.join(", ")}.`); return; }
    setSending(true);
    try {
      const response = await fetch("/api/team/requests", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submit", kind, subject, details, fields }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "That could not be sent.");
      toast.success("Sent. You will see the answer here.");
      setKind(""); setSubject(""); setDetails(""); setFields({}); setSaveState("idle");
      router.replace("/team/requests");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "That could not be sent.");
    } finally {
      setSending(false);
    }
  };

  const withdraw = async (row: RequestRow) => {
    const go = await appConfirm({
      title: "Withdraw this request?",
      message: `"${row.subject || requestKind(row.kind)?.label}" will be taken off the review list. You can ask again later.`,
      confirmLabel: "Withdraw",
      destructive: true,
    });
    if (!go) return;
    const response = await fetch("/api/team/requests", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "withdraw", id: row.id }),
    });
    if (response.ok) { toast.success("Withdrawn."); await load(); }
    else toast.error("That could not be withdrawn.");
  };

  const sendReply = async (row: RequestRow) => {
    if (!reply.trim()) return;
    const response = await fetch("/api/team/requests", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reply", id: row.id, body: reply }),
    });
    if (response.ok) { setReply(""); toast.success("Sent."); await load(); }
    else toast.error("That could not be sent.");
  };

  const open = useMemo(() => rows.filter((row) => isOpenRequest(row.status)), [rows]);
  const settled = useMemo(() => rows.filter((row) => !isOpenRequest(row.status) && row.status !== "draft"), [rows]);
  const drafts = useMemo(() => rows.filter((row) => row.status === "draft"), [rows]);

  return (
    // The portal shell already supplies the phone gutter, so this page adds
    // horizontal padding only from sm: up.
    <main className="mx-auto w-full max-w-4xl py-6 sm:px-6">
      <header className="mb-6">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-[#0A4FE8]">Team</p>
        <h1 className="mt-1 text-2xl font-bold text-[#07133B]">Requests</h1>
        <p className="mt-1 text-sm text-slate-500">
          Ask for a night in the office, a book, equipment, time off, or a review of your role and pay. Every request keeps its answer.
        </p>
      </header>

      {/* The form, when a kind has been chosen from the header menu. */}
      {spec && (
        <>
        <button
          type="button"
          onClick={() => { setKind(""); router.replace("/team/requests"); }}
          className="mb-3 inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> All requests
        </button>
        <section className="mb-6 rounded-2xl border border-blue-100 bg-white p-5 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-[#07133B]">{spec.label}</h2>
              <p className="mt-0.5 text-xs text-slate-500">{spec.blurb}</p>
            </div>
            <button type="button" onClick={() => { setKind(""); router.replace("/team/requests"); }}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-50" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>

          <label className="mt-4 block">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600">{spec.subjectLabel}</span>
            <input
              value={subject}
              onChange={(event) => { dirty.current = true; setSubject(event.target.value); }}
              placeholder={spec.subjectPlaceholder}
              className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
            />
          </label>

          {spec.fields.length > 0 && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {(spec.fields as readonly RequestField[]).map((field) => (
                <label key={field.key} className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-slate-600">
                    {field.label}{field.required ? "" : <span className="font-normal text-slate-400"> (optional)</span>}
                  </span>
                  {field.type === "select" ? (
                    <select
                      value={fields[field.key] || ""}
                      onChange={(event) => setField(field.key, event.target.value)}
                      className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
                    >
                      <option value="">Choose one</option>
                      {(field.options || []).map((option) => <option key={option} value={option}>{option}</option>)}
                    </select>
                  ) : (
                    <input
                      type={field.type}
                      value={fields[field.key] || ""}
                      onChange={(event) => setField(field.key, event.target.value)}
                      className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
                    />
                  )}
                  {field.hint && <span className="mt-1 block text-[11px] text-slate-400">{field.hint}</span>}
                </label>
              ))}
            </div>
          )}

          <label className="mt-3 block">
            <span className="mb-1.5 block text-xs font-semibold text-slate-600">{spec.detailsLabel}</span>
            <textarea
              value={details}
              onChange={(event) => { dirty.current = true; setDetails(event.target.value); }}
              placeholder={spec.detailsPlaceholder}
              rows={5}
              className="w-full rounded-xl border border-slate-200 p-3 text-sm leading-6 outline-none focus:border-[#0A4FE8]"
            />
          </label>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span className="min-w-0 text-xs text-slate-400">
              {saveState === "saving" ? "Saving" : saveState === "saved" ? "Saved as a draft" : saveState === "error" ? "Could not save the draft" : "Not sent yet"}
            </span>
            <button type="button" onClick={() => void send()} disabled={sending}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-60 sm:shrink-0">
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send request
            </button>
          </div>
        </section>
        </>
      )}

      {!spec && (
        <section className="mb-6 grid gap-2 sm:grid-cols-2">
          {REQUEST_KINDS.map((entry) => {
            const Icon = ICONS[entry.key] || Inbox;
            const draft = drafts.find((row) => row.kind === entry.key);
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => router.replace(`/team/requests?new=${entry.key}`)}
                className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-[#0A4FE8]"
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><Icon className="h-4 w-4" /></span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-[#07133B]">{entry.label}</span>
                  <span className="mt-0.5 block text-xs leading-5 text-slate-500">{entry.blurb}</span>
                  {draft && <span className="mt-1 block text-[11px] font-semibold text-amber-700">You have an unfinished draft</span>}
                </span>
              </button>
            );
          })}
        </section>
      )}

      {loading ? (
        <p className="py-10 text-center text-sm text-slate-400"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" /> Loading your requests</p>
      ) : (
        <>
          {open.length > 0 && (
            <RequestList title="Waiting on an answer" rows={open} events={events} openId={openId} setOpenId={setOpenId}
              reply={reply} setReply={setReply} onReply={sendReply} onWithdraw={withdraw} />
          )}
          {settled.length > 0 && (
            <RequestList title="Answered" rows={settled} events={events} openId={openId} setOpenId={setOpenId}
              reply={reply} setReply={setReply} onReply={sendReply} onWithdraw={withdraw} />
          )}
          {!open.length && !settled.length && (
            <p className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center text-sm text-slate-400">
              You have not made a request yet.
            </p>
          )}
        </>
      )}
    </main>
  );
}

function RequestList({
  title, rows, events, openId, setOpenId, reply, setReply, onReply, onWithdraw,
}: {
  title: string;
  rows: RequestRow[];
  events: RequestEvent[];
  openId: string;
  setOpenId: (id: string) => void;
  reply: string;
  setReply: (value: string) => void;
  onReply: (row: RequestRow) => void;
  onWithdraw: (row: RequestRow) => void;
}) {
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold text-[#07133B]">{title}</h2>
      <ul className="space-y-2">
        {rows.map((row) => {
          const spec = requestKind(row.kind);
          const Icon = ICONS[row.kind] || Inbox;
          const expanded = openId === row.id;
          const thread = events.filter((entry) => entry.request_id === row.id && entry.event_type === "comment");
          return (
            <li key={row.id} className="rounded-2xl border border-slate-200 bg-white p-4">
              <button type="button" onClick={() => setOpenId(expanded ? "" : row.id)} className="flex w-full items-start gap-3 text-left">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-50 text-slate-500"><Icon className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-[#07133B]">{row.subject || spec?.label}</span>
                  <span className="mt-0.5 block text-[11px] text-slate-400">
                    {spec?.label}{row.submitted_at ? ` · sent ${when(row.submitted_at)}` : ""}
                  </span>
                </span>
                <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10.5px] font-semibold ${TONES[row.status] || "bg-slate-100 text-slate-600"}`}>
                  {REQUEST_STATUS_LABELS[row.status] || row.status}
                </span>
              </button>

              {expanded && (
                <div className="mt-3 border-t border-slate-100 pt-3">
                  {Object.keys(row.fields || {}).length > 0 && (
                    <dl className="mb-3 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                      {((spec?.fields || []) as readonly RequestField[]).filter((field) => row.fields[field.key]).map((field) => (
                        <div key={field.key} className="flex gap-1.5">
                          <dt className="text-slate-400">{field.label}:</dt>
                          <dd className="font-medium text-slate-700">{row.fields[field.key]}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  <p className="whitespace-pre-line text-sm leading-6 text-slate-700">{row.details}</p>

                  {row.decision_note && (
                    <div className={`mt-3 rounded-xl p-3 text-sm leading-6 ${row.status === "approved" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                      <p className="text-[11px] font-semibold uppercase tracking-wide opacity-70">
                        {row.status === "approved" ? "Approved" : "Declined"}{row.decided_by ? ` by ${row.decided_by}` : ""}{row.decided_at ? ` · ${when(row.decided_at)}` : ""}
                      </p>
                      <p className="mt-1">{row.decision_note}</p>
                    </div>
                  )}

                  {thread.length > 0 && (
                    <ul className="mt-3 space-y-2">
                      {thread.map((entry) => (
                        <li key={entry.id} className={`rounded-xl px-3 py-2 text-xs leading-5 ${entry.actor_kind === "admin" ? "bg-blue-50 text-[#07133B]" : "bg-slate-50 text-slate-700"}`}>
                          <span className="block text-[10.5px] font-semibold text-slate-500">
                            {entry.actor_kind === "admin" ? entry.actor_name || "Management" : "You"} · {when(entry.created_at)}
                          </span>
                          <span className="mt-0.5 block">{entry.body}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {isOpenRequest(row.status) && (
                    <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                      <input
                        value={reply}
                        onChange={(event) => setReply(event.target.value)}
                        placeholder={row.status === "needs_info" ? "Answer their question" : "Add something to this request"}
                        className="h-10 min-w-0 flex-1 rounded-xl border border-slate-200 px-3 text-xs outline-none focus:border-[#0A4FE8]"
                      />
                      <div className="flex gap-2 sm:shrink-0">
                        <button type="button" onClick={() => onReply(row)} disabled={!reply.trim()}
                          className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3 text-xs font-semibold text-white disabled:opacity-50 sm:flex-none">
                          <MessageSquare className="h-3.5 w-3.5" /> Send
                        </button>
                        <button type="button" onClick={() => onWithdraw(row)}
                          className="inline-flex h-10 flex-1 items-center justify-center rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600 sm:flex-none">
                          Withdraw
                        </button>
                      </div>
                    </div>
                  )}

                  {row.status === "approved" && (
                    <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
                      <Check className="h-3.5 w-3.5" /> Approved{row.decided_at ? ` on ${when(row.decided_at)}` : ""}
                    </p>
                  )}
                  {row.status === "submitted" && (
                    <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                      <Clock3 className="h-3.5 w-3.5" /> Nobody has opened it yet.
                    </p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
