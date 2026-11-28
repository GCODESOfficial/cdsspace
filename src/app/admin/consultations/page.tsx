'use client';

import { useEffect, useState } from "react";
import Link from "next/link";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Calendar, Mail, Phone, Building2, DollarSign, MessageSquare, Paperclip, Trash2, Search, Video, Check, ExternalLink, Loader2, CalendarClock, MapPin, MessageCircle, Send, Clock, FileText } from "lucide-react";
import { appConfirm } from "@/lib/app-notify";
import { useBulkSelection, BulkActionBar, BulkRowCheckbox, runBulkAction } from "@/components/ui/BulkSelection";
import { toast } from "sonner";
import { CMEET_TOPIC_SUGGESTIONS, normalizeCMeetTopic } from "@/lib/cmeet-links";
import { UniversalShareButton } from "@/components/share/UniversalShareButton";

type MeetingType = "none" | "cmeet" | "zoom" | "google_meet" | "other";

interface Consultation {
  id: string;
  full_name: string;
  email: string;
  company: string | null;
  budget_range: string | null;
  message: string | null;
  how_heard: string | null;
  file_urls: string[];
  status: "new" | "reviewing" | "scheduled" | "completed" | "archived";
  notes: string | null;
  scheduled_at: string | null;
  meeting_type?: MeetingType | null;
  meeting_link?: string | null;
  meeting_room_code?: string | null;
  meeting_topic?: string | null;
  whatsapp?: string | null;
  location?: string | null;
  topics?: string[] | null;
  preferred_days?: string[] | null;
  preferred_times?: string[] | null;
  email_sent_at?: string | null;
  // Set when the request came from the Kickoff Meet button on a proposal link.
  proposal_id?: string | null;
  proposal?: { id: string; title: string | null; brand_name: string | null; public_token: string } | null;
  created_at: string;
}

function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fullMeetingUrl(link: string | null | undefined) {
  if (!link) return "";
  if (/^https?:\/\//i.test(link)) return link;
  if (typeof window !== "undefined") return `${window.location.origin}${link}`;
  return link;
}
/**
 * The link to hand around in public, without the guest's own pass.
 *
 * A scheduled cMeet link carries ?g=<token>, which is the invited client's
 * proof of invitation and lets them walk past the lobby. Posting that to
 * LinkedIn or a WhatsApp group hands the same pass to everyone who reads it,
 * so the share sheet gets the plain room and the email below, which goes to
 * the one address on the request, keeps the token.
 */
function publicMeetingLink(link: string | null | undefined) {
  if (!link) return "";
  try {
    const url = new URL(link, "https://cdsspace.pro");
    url.searchParams.delete("g");
    return /^https?:\/\//i.test(link) ? url.toString() : `${url.pathname}${url.search}`;
  } catch {
    return link;
  }
}

function localDateTimeMin() {
  const d = new Date(Date.now() + 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const STATUS_STYLES: Record<string, string> = {
  new:        "bg-blue-50 text-blue-700 ring-1 ring-blue-200",
  reviewing:  "bg-amber-50 text-amber-700 ring-1 ring-amber-200",
  scheduled:  "bg-violet-50 text-violet-700 ring-1 ring-violet-200",
  completed:  "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200",
  archived:   "bg-gray-100 text-gray-600 ring-1 ring-gray-200",
};

/** Stable across renders, so the selection hook does not resubscribe each time. */
const consultationId = (item: Consultation) => item.id;

export default function ConsultationsPage() {
  const [bulkBusy, setBulkBusy] = useState(false);
  const [list, setList] = useState<Consultation[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<Consultation | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<string>("all");

  // Meeting scheduling (local edit state for the open request)
  const [meet, setMeet] = useState<{ scheduled_at: string; meeting_type: MeetingType; meeting_link: string; meeting_topic: string }>({ scheduled_at: "", meeting_type: "none", meeting_link: "", meeting_topic: "" });
  const [savingMeet, setSavingMeet] = useState(false);
  const [sendingInvite, setSendingInvite] = useState(false);

  // Email composer (review before send)
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [sendingEmail, setSendingEmail] = useState(false);

  useEffect(() => {
    if (active) {
      setMeet({
        scheduled_at: toLocalInput(active.scheduled_at),
        meeting_type: (active.meeting_type as MeetingType) || "none",
        meeting_link: active.meeting_link || "",
        meeting_topic: active.meeting_topic || `Consultation with ${active.full_name}`,
      });
      setEmailOpen(false);
    }
  }, [active]);

  const openComposer = () => {
    if (!active) return;
    setEmailSubject("Your CDS Space consultation");
    setEmailBody(defaultEmailBody(active));
    setEmailOpen(true);
  };

  const sendEmail = async () => {
    if (!active) return;
    if (!emailSubject.trim() || !emailBody.trim()) { toast.error("Add a subject and a message."); return; }
    setSendingEmail(true);
    const r = await fetch(`/api/admin/consultations/${active.id}/send-email`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject: emailSubject, body: emailBody }),
    });
    const d = await r.json().catch(() => ({}));
    setSendingEmail(false);
    if (!r.ok) { toast.error(d.error || "Could not send the email."); return; }
    if (d.consultation) setActive(d.consultation);
    setEmailOpen(false);
    load();
    toast.success(`Email sent to ${active.email}`);
  };

  const load = async () => {
    setLoading(true);
    const r = await fetch("/api/admin/consultations");
    const d = await r.json();
    setList(d.consultations ?? []); setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const updateStatus = async (id: string, status: string) => {
    await fetch(`/api/admin/consultations/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    if (active?.id === id) setActive({ ...active, status: status as Consultation["status"] });
    load();
  };
  const updateNotes = async (id: string, notes: string) => {
    await fetch(`/api/admin/consultations/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notes }) });
  };

  /**
   * Removing several requests at once.
   *
   * Each goes through the same single delete the detail panel uses, so the
   * permission check is the one already in place.
   */
  const removeSelected = async () => {
    const targets = selection.selectedItems;
    if (!targets.length) return;
    const names = targets.slice(0, 6).map((item) => item.full_name).join(", ");
    const rest = targets.length > 6 ? ` and ${targets.length - 6} more` : "";
    if (!(await appConfirm(`Delete ${targets.length} consultation ${targets.length === 1 ? "request" : "requests"}? ${names}${rest}.`))) return;
    setBulkBusy(true);
    const { done, failed } = await runBulkAction(targets, async (row) => {
      const response = await fetch(`/api/admin/consultations/${row.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("It could not be deleted.");
    });
    selection.clear();
    setBulkBusy(false);
    // Said with both numbers rather than as a flat success.
    if (failed.length) await appConfirm(`${done.length} deleted, ${failed.length} could not be: ${failed[0].error}`);
    setActive(null);
    load();
  };

  const remove = async (id: string) => {
    if (!(await appConfirm("Delete this consultation request?"))) return;
    await fetch(`/api/admin/consultations/${id}`, { method: "DELETE" });
    setActive(null); load();
  };

  const patchActive = async (id: string, patch: Record<string, unknown>): Promise<Consultation | null> => {
    const r = await fetch(`/api/admin/consultations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    const d = await r.json();
    if (!r.ok) { toast.error(d.error || "Failed"); return null; }
    return d.consultation as Consultation;
  };

  const sendMeetingInvite = async () => {
    if (!active) return;
    setSendingInvite(true);
    try {
      const r = await fetch(`/api/admin/consultations/${active.id}/send-invite`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "The invitation could not be sent.");
      toast.success(`Meeting link sent to ${d.sent_to || active.email}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The invitation could not be sent.");
    } finally {
      setSendingInvite(false);
    }
  };

  const saveMeeting = async () => {
    if (!active) return;
    const scheduledDate = meet.scheduled_at ? new Date(meet.scheduled_at) : null;
    const scheduledIso = scheduledDate && Number.isFinite(scheduledDate.getTime()) ? scheduledDate.toISOString() : null;
    const meetingTopic = normalizeCMeetTopic(meet.meeting_topic);
    if (meet.meeting_type !== "none" && !scheduledIso) {
      toast.error("Choose a future date and time for the meeting.");
      return;
    }
    if (scheduledIso && new Date(scheduledIso).getTime() <= Date.now()) {
      toast.error("The meeting time must be in the future.");
      return;
    }
    if (meet.meeting_type === "cmeet" && !meetingTopic) {
      toast.error("Add a meeting topic before scheduling cMeet.");
      return;
    }
    if (meet.meeting_type !== "none" && meet.meeting_type !== "cmeet" && !meet.meeting_link.trim()) {
      toast.error("Paste the meeting link (Zoom / Google Meet / other).");
      return;
    }
    setSavingMeet(true);
    const updated = await patchActive(active.id, meet.meeting_type === "cmeet"
      ? {
          generate_cmeet: true,
          scheduled_at: scheduledIso,
          meeting_topic: meetingTopic,
        }
      : {
          scheduled_at: meet.meeting_type === "none" ? null : scheduledIso,
          meeting_type: meet.meeting_type,
          meeting_link: meet.meeting_type === "none" ? null : meet.meeting_link.trim() || null,
          meeting_topic: meetingTopic || null,
        });
    setSavingMeet(false);
    if (updated) {
      setActive(updated);
      setMeet((m) => ({
        ...m,
        scheduled_at: toLocalInput(updated.scheduled_at),
        meeting_type: (updated.meeting_type as MeetingType) || "none",
        meeting_link: updated.meeting_link || "",
        meeting_topic: updated.meeting_topic || m.meeting_topic,
      }));
      load();
      toast.success(meet.meeting_type === "cmeet" ? "Consultation cMeet scheduled" : "Meeting saved");
    }
  };

  const filtered = list.filter((c) => {
    if (filter !== "all" && c.status !== filter) return false;
    const q = search.toLowerCase();
    if (!q) return true;
    return (
      c.full_name.toLowerCase().includes(q) ||
      c.email.toLowerCase().includes(q) ||
      (c.company ?? "").toLowerCase().includes(q)
    );
  });

  /** Which requests are ticked. Over the filtered rows, not the whole list. */
  const selection = useBulkSelection(filtered, consultationId);

  const counts = {
    all: list.length,
    new: list.filter((c) => c.status === "new").length,
    reviewing: list.filter((c) => c.status === "reviewing").length,
    scheduled: list.filter((c) => c.status === "scheduled").length,
    completed: list.filter((c) => c.status === "completed").length,
  };

  return (
    <div className="min-h-screen bg-[#F5F8FF] p-4 sm:p-6 lg:p-8">
      <div className="max-w-[1500px] mx-auto">
        <div className="mb-8">
          <h1 className="text-[26px] font-bold leading-tight tracking-tight text-gray-900 sm:text-[34px]">Consultation requests</h1>
          <p className="text-gray-500 mt-1">Sessions and consultations booked from the landing page.</p>
        </div>

        {/* filter pills */}
        <div className="mb-5 flex w-full items-center gap-1 overflow-x-auto rounded-2xl border border-white/70 bg-white/70 p-1.5 shadow-[0_10px_40px_rgba(15,40,90,0.06)] backdrop-blur-xl sm:inline-flex sm:w-auto">
          {(["all", "new", "reviewing", "scheduled", "completed"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setFilter(s)}
              className={`inline-flex min-h-10 items-center whitespace-nowrap rounded-xl px-4 py-2 text-sm font-medium capitalize transition sm:min-h-0 ${filter === s ? "bg-[#0A4FE8] text-white shadow-lg shadow-blue-600/30" : "text-gray-600 hover:bg-white/70"}`}
            >
              {s} <span className="ml-1 text-[11px] opacity-70">({counts[s]})</span>
            </button>
          ))}
        </div>

        {/* search */}
        <div className="mb-6 flex items-center gap-3 rounded-2xl border border-white/70 bg-white/70 p-4 shadow-[0_10px_40px_rgba(15,40,90,0.06)] backdrop-blur-xl">
          <Search className="ml-2 h-5 w-5 shrink-0 text-gray-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, email, or company…" className="min-w-0 flex-1 bg-transparent text-sm outline-none" />
          <span className="shrink-0 text-xs text-gray-500">{filtered.length} request{filtered.length === 1 ? "" : "s"}</span>
        </div>

        {loading ? (
          <div className="rounded-2xl bg-white/70 backdrop-blur-xl border border-white/70 p-10 text-center text-gray-500">Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl bg-white/70 backdrop-blur-xl border border-white/70 p-14 text-center">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 grid place-items-center mx-auto mb-4">
              <Calendar className="w-7 h-7 text-blue-600" />
            </div>
            <h3 className="text-lg font-semibold text-gray-900">No consultation requests yet</h3>
            <p className="text-gray-500 mt-1">When someone books a session, it will appear here.</p>
          </div>
        ) : (
          <div className="rounded-2xl bg-white/70 backdrop-blur-xl border border-white/70 shadow-[0_10px_40px_rgba(15,40,90,0.06)] overflow-hidden">
            <div className="px-4 pt-4">
              <BulkActionBar selection={selection} noun="request">
                <button
                  type="button"
                  onClick={removeSelected}
                  disabled={bulkBusy}
                  className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  <Trash2 className="h-4 w-4" />
                  {bulkBusy ? "Deleting..." : `Delete ${selection.selectedCount}`}
                </button>
              </BulkActionBar>
            </div>
            <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-white/50">
                <tr className="text-left text-[11px] font-semibold text-gray-500">
                  <th className="w-10 ps-4"><span className="sr-only">Select</span></th>
                  <th className="px-5 py-4">Name</th>
                  <th className="px-5 py-4">Email</th>
                  <th className="px-5 py-4">Company</th>
                  <th className="px-5 py-4">Submitted</th>
                  <th className="px-5 py-4">Status</th>
                  <th className="px-5 py-4"></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => (
                  <tr key={c.id} className={`border-t border-white/60 transition cursor-pointer ${selection.isSelected(c.id) ? "bg-blue-50" : "hover:bg-white/50"}`} onClick={() => setActive(c)}>
                    <td className="w-10 ps-4" onClick={(event) => event.stopPropagation()}>
                      <BulkRowCheckbox checked={selection.isSelected(c.id)} onChange={() => selection.toggle(c.id)} label={c.full_name} />
                    </td>
                    <td className="px-5 py-4 font-semibold text-gray-900">
                      {c.full_name}
                      {c.proposal_id && (
                        <span className="ml-2 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-100">Kickoff</span>
                      )}
                    </td>
                    <td className="px-5 py-4 text-gray-600">{c.email}</td>
                    <td className="px-5 py-4 text-gray-500">{c.company ?? "-"}</td>
                    <td className="px-5 py-4 text-gray-500">{new Date(c.created_at).toLocaleDateString()}</td>
                    <td className="px-5 py-4">
                      <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold capitalize ${STATUS_STYLES[c.status]}`}>{c.status}</span>
                    </td>
                    <td className="px-5 py-4 text-right">
                      <span className="text-blue-600 text-xs font-medium">View →</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </div>

      {/* Detail dialog */}
      <Dialog open={!!active} onOpenChange={(o) => { if (!o) setActive(null); }}>
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto border-0 bg-white p-0 shadow-2xl sm:rounded-2xl">
          {active && (
            <>
              <DialogHeader className="px-4 pb-3 pt-5 sm:px-7 sm:pt-7">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <DialogTitle className="break-words text-xl text-gray-900 sm:text-2xl">{active.full_name}</DialogTitle>
                    <p className="text-sm text-gray-500 mt-1">Submitted {new Date(active.created_at).toLocaleString()}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold capitalize ${STATUS_STYLES[active.status]}`}>{active.status}</span>
                </div>
              </DialogHeader>
              <div className="space-y-5 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-7 sm:pb-7">
                {active.proposal && (
                  <Link
                    href={`/admin/deals/proposals?proposal=${active.proposal.id}`}
                    className="flex items-center gap-2.5 rounded-xl border border-blue-100 bg-blue-50/70 px-4 py-3 text-sm font-semibold text-blue-800 transition hover:border-blue-300"
                  >
                    <FileText className="w-4 h-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">
                      Kickoff meet booked from proposal: {active.proposal.title || active.proposal.brand_name}
                    </span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  </Link>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Info icon={Mail} label="Email">{active.email}</Info>
                  {active.whatsapp && <Info icon={MessageCircle} label="WhatsApp">{active.whatsapp}</Info>}
                  {active.location && <Info icon={MapPin} label="Location">{active.location}</Info>}
                  {active.company && <Info icon={Building2} label="Company">{active.company}</Info>}
                  {active.budget_range && <Info icon={DollarSign} label="Budget">{active.budget_range}</Info>}
                  {active.how_heard && <Info icon={Phone} label="Heard via">{active.how_heard}</Info>}
                </div>

                {active.topics && active.topics.length > 0 && (
                  <div>
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-gray-500 mb-2">
                      <MessageSquare className="w-3.5 h-3.5" /> Topics
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {active.topics.map((t) => (
                        <span key={t} className="rounded-full bg-blue-50 text-blue-700 ring-1 ring-blue-100 px-2.5 py-1 text-[11px] font-semibold">{t}</span>
                      ))}
                    </div>
                  </div>
                )}

                {((active.preferred_days && active.preferred_days.length > 0) || (active.preferred_times && active.preferred_times.length > 0)) && (
                  <div className="rounded-xl bg-gray-50 border border-gray-100 p-4">
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-gray-500 mb-2">
                      <Clock className="w-3.5 h-3.5" /> Preferred meeting window
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {[...(active.preferred_days || []), ...(active.preferred_times || [])].map((w) => (
                        <span key={w} className="rounded-full bg-white text-gray-700 ring-1 ring-gray-200 px-2.5 py-1 text-[11px] font-medium">{w}</span>
                      ))}
                    </div>
                  </div>
                )}

                {active.message && (
                  <div className="rounded-xl bg-blue-50 border border-blue-100 p-4">
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-blue-700 mb-2">
                      <MessageSquare className="w-3.5 h-3.5" /> What they want to discuss
                    </div>
                    <p className="text-sm text-gray-800 whitespace-pre-line">{active.message}</p>
                  </div>
                )}

                {active.file_urls && active.file_urls.length > 0 && (
                  <div>
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-gray-500 mb-2">
                      <Paperclip className="w-3.5 h-3.5" /> Attachments ({active.file_urls.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {active.file_urls.map((url, i) => (
                        <a key={i} href={url} target="_blank" rel="noopener noreferrer" className="flex min-h-10 items-center gap-2 truncate rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 text-sm text-gray-700 transition hover:border-blue-300 hover:bg-blue-50">
                          <Paperclip className="w-4 h-4 text-gray-400 flex-shrink-0" />
                          <span className="truncate">{decodeURIComponent(url.split("/").pop() ?? `file-${i + 1}`)}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                {/* Schedule a meeting */}
                <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-[11px] font-semibold text-[#0A4FE8]">
                    <CalendarClock className="w-3.5 h-3.5" /> Schedule a meeting
                  </div>

                  <div>
                    <label className="text-[11px] font-medium text-gray-600">Meeting topic</label>
                    <input
                      type="text"
                      maxLength={120}
                      value={meet.meeting_topic}
                      onChange={(e) => setMeet({ ...meet, meeting_topic: e.target.value })}
                      placeholder={`Consultation with ${active.full_name}`}
                      className="mt-1.5 h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]"
                    />
                    <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Suggested meeting topics">
                      {[`Consultation with ${active.full_name}`, ...CMEET_TOPIC_SUGGESTIONS].map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          onClick={() => setMeet({ ...meet, meeting_topic: suggestion })}
                          className={`inline-flex min-h-9 items-center rounded-full border px-2.5 py-1 text-[10.5px] transition sm:min-h-0 ${
                            meet.meeting_topic === suggestion
                              ? "border-[#0A4FE8] bg-[#0A4FE8]/10 text-[#0A4FE8]"
                              : "border-gray-200 bg-white text-gray-500 hover:border-[#0A4FE8]/40 hover:text-[#0A4FE8]"
                          }`}
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] font-medium text-gray-600">Date and time</label>
                      <input
                        type="datetime-local"
                        min={localDateTimeMin()}
                        value={meet.scheduled_at}
                        onChange={(e) => setMeet({ ...meet, scheduled_at: e.target.value })}
                        className="mt-1.5 h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]"
                      />
                      <p className="mt-1 text-[10px] text-gray-400">Uses your current device time zone.</p>
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-gray-600">Meeting platform</label>
                      <Select value={meet.meeting_type} onValueChange={(v) => setMeet({ ...meet, meeting_type: v as MeetingType })}>
                        <SelectTrigger className="h-11 rounded-xl mt-1.5 bg-white"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">No meeting yet</SelectItem>
                          <SelectItem value="cmeet">cMeet (built-in)</SelectItem>
                          <SelectItem value="zoom">Zoom</SelectItem>
                          <SelectItem value="google_meet">Google Meet</SelectItem>
                          <SelectItem value="other">Other link</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {meet.meeting_type === "cmeet" && (
                    <div className="rounded-xl border border-blue-100 bg-white px-3 py-2.5">
                      <p className="text-[11px] font-medium text-[#0D1B39]">
                        {active.meeting_link && active.meeting_type === "cmeet" ? "The existing invitation link will stay active." : "The invitation link will be created when you schedule."}
                      </p>
                      <p className="mt-1 text-[10px] leading-4 text-gray-500">The client is registered as the invited guest, and changes to the topic or appointment time are synchronized with the cMeet room.</p>
                    </div>
                  )}

                  {(meet.meeting_type === "zoom" || meet.meeting_type === "google_meet" || meet.meeting_type === "other") && (
                    <div>
                      <label className="text-[11px] font-medium text-gray-600">
                        {meet.meeting_type === "zoom" ? "Zoom link" : meet.meeting_type === "google_meet" ? "Google Meet link" : "Meeting link"}
                      </label>
                      <input
                        type="url"
                        value={meet.meeting_link}
                        onChange={(e) => setMeet({ ...meet, meeting_link: e.target.value })}
                        placeholder="https://…"
                        className="mt-1.5 h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]"
                      />
                    </div>
                  )}

                  {/* Current saved link */}
                  {active.meeting_link && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-blue-100 bg-white px-3 py-2">
                      <Video className="h-4 w-4 shrink-0 text-[#0A4FE8]" />
                      <span className="w-full min-w-0 flex-1 truncate text-[13px] text-gray-700 sm:w-auto">{fullMeetingUrl(active.meeting_link)}</span>
                      <UniversalShareButton
                        title={meet.meeting_topic || `Consultation with ${active.full_name}`}
                        text={`Join the scheduled consultation with ${active.full_name}.`}
                        url={publicMeetingLink(active.meeting_link)}
                        label="Share"
                        className="h-10 min-h-10 rounded-lg px-2.5 text-[10.5px] shadow-none sm:h-8 sm:min-h-8"
                      />
                      {active.meeting_type === "cmeet" ? (
                        <Link href={active.meeting_link} target="_blank" className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-md p-1.5 hover:bg-gray-100 sm:min-h-0 sm:min-w-0" title="Open">
                          <ExternalLink className="w-4 h-4 text-gray-500" />
                        </Link>
                      ) : (
                        <a href={fullMeetingUrl(active.meeting_link)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-md p-1.5 hover:bg-gray-100 sm:min-h-0 sm:min-w-0" title="Open">
                          <ExternalLink className="w-4 h-4 text-gray-500" />
                        </a>
                      )}
                    </div>
                  )}

                  {/* Sending the link is a separate step from booking it: a
                      time can be moved several times before anybody is told. */}
                  {active.meeting_link && active.email && (
                    <button
                      type="button"
                      onClick={sendMeetingInvite}
                      disabled={sendingInvite}
                      className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#0A4FE8] bg-white px-4 py-2.5 text-sm font-semibold text-[#0A4FE8] hover:bg-blue-50 disabled:opacity-60 sm:w-auto sm:justify-start"
                    >
                      {sendingInvite ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
                      {sendingInvite ? "Sending the link" : "Email the link to the client"}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={saveMeeting}
                    disabled={savingMeet}
                    className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#083FC2] disabled:opacity-60 sm:w-auto sm:justify-start"
                  >
                    {savingMeet ? <Loader2 className="w-4 h-4 animate-spin" /> : <CalendarClock className="w-4 h-4" />}
                    {meet.meeting_type === "cmeet"
                      ? active.meeting_link && active.meeting_type === "cmeet" ? "Update scheduled cMeet" : "Schedule cMeet"
                      : "Save meeting"}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3">
                  <div>
                    <label className="text-xs text-gray-500">Status</label>
                    <Select value={active.status} onValueChange={(v) => updateStatus(active.id, v)}>
                      <SelectTrigger className="h-11 rounded-xl mt-1.5"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="new">New</SelectItem>
                        <SelectItem value="reviewing">Reviewing</SelectItem>
                        <SelectItem value="scheduled">Scheduled</SelectItem>
                        <SelectItem value="completed">Completed</SelectItem>
                        <SelectItem value="archived">Archived</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className="text-xs text-gray-500">Internal notes</label>
                    <Textarea
                      defaultValue={active.notes ?? ""}
                      onBlur={(e) => updateNotes(active.id, e.target.value)}
                      className="rounded-xl mt-1.5 min-h-[80px]"
                      placeholder="Add internal notes about this lead…"
                    />
                  </div>
                </div>

                {/* Email: review before send */}
                {emailOpen && (
                  <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-4 space-y-3">
                    <div className="flex items-center gap-2 text-[10px] font-semibold text-blue-700">
                      <Mail className="w-3.5 h-3.5" /> Review email to {active.email}
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-500">Subject</label>
                      <input
                        value={emailSubject}
                        onChange={(e) => setEmailSubject(e.target.value)}
                        className="mt-1.5 h-11 w-full rounded-xl border border-gray-200 bg-white px-3 text-sm outline-none focus:border-blue-400"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-gray-500">Message</label>
                      <Textarea
                        value={emailBody}
                        onChange={(e) => setEmailBody(e.target.value)}
                        className="rounded-xl mt-1.5 min-h-[160px] bg-white"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEmailOpen(false)}
                        className="inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-xl border border-gray-200 px-4 text-sm font-medium text-gray-600 transition hover:bg-gray-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={sendEmail}
                        disabled={sendingEmail}
                        className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-[#0A4FE8] px-5 text-sm font-medium text-white shadow-lg shadow-blue-600/30 transition hover:bg-[#083FC2] disabled:opacity-60"
                      >
                        {sendingEmail ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Send className="h-4 w-4 shrink-0" />}
                        Send email
                      </button>
                    </div>
                  </div>
                )}

                {/* Wraps instead of compressing: at narrow widths the labels used
                    to break mid-word and the buttons lost their fixed height. */}
                <div className="flex flex-col gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <button
                    type="button"
                    onClick={() => remove(active.id)}
                    className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-red-200 px-4 text-sm font-medium text-red-600 transition hover:border-red-300 hover:bg-red-50"
                  >
                    <Trash2 className="h-4 w-4 shrink-0" />
                    Delete
                  </button>

                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    {active.email_sent_at && (
                      <span className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-emerald-50 px-3 text-[11px] font-medium text-emerald-700">
                        <Check className="h-3 w-3 shrink-0" />
                        Sent {new Date(active.email_sent_at).toLocaleDateString()}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={openComposer}
                      className="inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-[#0A4FE8] px-5 text-sm font-medium text-white shadow-lg shadow-blue-600/30 transition hover:bg-[#083FC2]"
                    >
                      <Mail className="h-4 w-4 shrink-0" />
                      {active.email_sent_at ? "Send another email" : "Compose email"}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function defaultEmailBody(c: Consultation) {
  const lines = [`Hi ${c.full_name.split(" ")[0]},`, "", "Thank you for reaching out to CDS Space."];
  if (c.meeting_topic) {
    lines.push("", `Meeting topic: ${c.meeting_topic}`);
  }
  if (c.scheduled_at) {
    lines.push("", `Your consultation is scheduled for ${new Date(c.scheduled_at).toLocaleString()}.`);
  }
  if (c.meeting_link) {
    lines.push(`Join here: ${fullMeetingUrl(c.meeting_link)}`);
  }
  lines.push("", "Looking forward to speaking with you.", "", "Warm regards,", "CDS Space");
  return lines.join("\n");
}

function Info({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl bg-gray-50 border border-gray-100 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-semibold text-gray-500 mb-1">
        <Icon className="w-3.5 h-3.5" /> {label}
      </div>
      <div className="text-sm text-gray-900 font-medium break-all">{children}</div>
    </div>
  );
}
