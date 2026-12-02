"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, ExternalLink, FileText, FolderOpen, Loader2, MessageSquare, PenLine, Send, Share2, Users, X } from "lucide-react";
import { appToast } from "@/lib/app-notify";

type FolderDelivery = {
  id: string; title: string; description: string | null; status: string; current_version: number; published_version: number;
  published_at: string | null; updated_at: string; url: string; file_count: number; comment_count: number;
  last_client_review: string | null; owner_name: string | null; shared: boolean;
};
type FolderGroup = { folder: { id: string; title: string; kind: string; period_month: string | null } | null; deliveries: FolderDelivery[] };
type ThreadFile = { id: string; file_name: string; relative_path: string; mime_type: string | null; file_kind: string; version: number; url: string };
type ThreadComment = { id: string; version: number; author_kind: string; author_name: string; kind: string; body: string; created_at: string };
type Thread = {
  delivery: { id: string; title: string; description: string | null; status: string; current_version: number; published_version: number; visible_version: number; folder_title: string | null; revision_note: string | null; public_token: string };
  versions: Array<{ version: number; note: string | null; created_at: string }>;
  files: ThreadFile[];
  comments: ThreadComment[];
  role: "owner" | "teammate";
};
type Teammate = { id: string; email: string; status: string; member_name: string | null };

const DRAFT_KEY = (id: string) => `cds.delivery-comment.${id}`;

function when(value: string | null) {
  return value ? new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
}

function reviewLabel(delivery: FolderDelivery) {
  if (delivery.status === "revision_requested") return { text: "Changes requested", tone: "bg-amber-50 text-amber-700" };
  if (delivery.last_client_review === "approval") return { text: "Approved", tone: "bg-emerald-50 text-emerald-700" };
  return { text: "Awaiting your review", tone: "bg-blue-50 text-[#0A4FE8]" };
}

export default function ClientDeliveriesPage() {
  const [groups, setGroups] = useState<FolderGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openFolder, setOpenFolder] = useState<string>("");
  const [openId, setOpenId] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/client/delivery-folders", { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Your deliveries could not be loaded.");
      setGroups(json.folders || []);
      setError("");
      setOpenFolder((current) => current || (json.folders?.[0]?.folder?.id ?? (json.folders?.length ? "unfiled" : "")));
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Your deliveries could not be loaded.");
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  return (
    <main className="mx-auto max-w-[1200px] p-4 sm:p-7">
      <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-[#07133B] sm:text-3xl">Deliveries</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">Your designs, filed by month. Open one to see every version, leave comments, approve it, or ask for changes.</p>
        </div>
        <Link href="/dashboard/team" className="inline-flex w-fit min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8]"><Users className="h-4 w-4" /> Your team</Link>
      </header>

      {error && <p className="mb-4 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</p>}
      {loading ? <div className="grid place-items-center py-20"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
        : groups.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center text-sm text-slate-500">Nothing has been delivered yet. Your designs will appear here, month by month, as they are sent.</div>
        : <div className="space-y-3">
          {groups.map((group) => {
            const key = group.folder?.id || "unfiled";
            const open = openFolder === key;
            const awaiting = group.deliveries.filter((delivery) => !delivery.shared && delivery.status !== "revision_requested" && delivery.last_client_review !== "approval").length;
            return (
              <section key={key} className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <button type="button" onClick={() => setOpenFolder(open ? "" : key)} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-4 text-left sm:px-5">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><FolderOpen className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold text-[#07133B]">{group.folder?.title || "Other deliveries"}</span>
                    <span className="block text-xs text-slate-500">{group.deliveries.length} design{group.deliveries.length === 1 ? "" : "s"}{awaiting ? ` · ${awaiting} awaiting your review` : ""}</span>
                  </span>
                  <ChevronRight className={`h-4 w-4 shrink-0 text-slate-400 transition ${open ? "rotate-90" : ""}`} />
                </button>
                {open && <ul className="divide-y divide-slate-100 border-t border-slate-100">
                  {group.deliveries.map((delivery) => {
                    const review = reviewLabel(delivery);
                    return (
                      <li key={delivery.id}>
                        <button type="button" onClick={() => setOpenId(delivery.id)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3 text-left hover:bg-blue-50/40 sm:gap-y-3 sm:px-5">
                          <span className="w-full min-w-0 sm:w-auto sm:flex-1">
                            <span className="block truncate font-semibold text-[#07133B]">{delivery.title}</span>
                            <span className="block text-xs text-slate-500">
                              {[when(delivery.published_at || delivery.updated_at), `${delivery.file_count} file${delivery.file_count === 1 ? "" : "s"}`, delivery.published_version > 1 ? `version ${delivery.published_version}` : "", delivery.shared ? `shared by ${delivery.owner_name || "a teammate"}` : ""].filter(Boolean).join(" · ")}
                            </span>
                          </span>
                          {delivery.comment_count > 0 && <span className="inline-flex shrink-0 items-center gap-1 text-xs text-slate-500"><MessageSquare className="h-3.5 w-3.5" />{delivery.comment_count}</span>}
                          <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${review.tone}`}>{review.text}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>}
              </section>
            );
          })}
        </div>}

      {openId && <DeliveryThread id={openId} onClose={() => setOpenId("")} onChanged={() => void load()} />}
    </main>
  );
}

function DeliveryThread({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState("");
  const [shareOpen, setShareOpen] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/client/deliveries/${id}/thread`, { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) { setError(json.error || "This delivery could not be opened."); return; }
    setThread(json);
    setVersion((current) => current || json.delivery.visible_version || 1);
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  // An unsent comment survives a refresh. Text only.
  useEffect(() => { try { setDraft(window.localStorage.getItem(DRAFT_KEY(id)) || ""); } catch { /* storage unavailable */ } }, [id]);
  useEffect(() => { try { if (draft) window.localStorage.setItem(DRAFT_KEY(id), draft); else window.localStorage.removeItem(DRAFT_KEY(id)); } catch { /* storage unavailable */ } }, [id, draft]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const send = async (kind: "comment" | "approval" | "revision_request") => {
    if (kind !== "approval" && !draft.trim()) { setError(kind === "revision_request" ? "Say what you would like changed." : "Write a comment first."); return; }
    setBusy(kind); setError("");
    try {
      const response = await fetch(`/api/client/deliveries/${id}/thread`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, body: draft }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Your message could not be sent.");
      setDraft("");
      await load();
      onChanged();
      appToast({ message: kind === "approval" ? "Approved. Thank you." : kind === "revision_request" ? "Your changes were sent to the team." : "Comment sent.", kind: "success" });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Your message could not be sent.");
    } finally { setBusy(""); }
  };

  const files = useMemo(() => (thread?.files || []).filter((file) => file.version === version), [thread, version]);
  const changesRequested = thread?.delivery.status === "revision_requested";

  return (
    <div className="layer-modal-top fixed inset-0 flex justify-end bg-[#07133B]/50 backdrop-blur-sm" onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}>
      <aside role="dialog" aria-modal="true" aria-label={thread?.delivery.title || "Delivery"} className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            {thread?.delivery.folder_title && <p className="text-xs font-semibold text-[#0A4FE8]">{thread.delivery.folder_title}</p>}
            <h2 className="truncate text-lg font-bold text-[#07133B]">{thread?.delivery.title || "Loading"}</h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {thread?.role === "owner" && <button type="button" onClick={() => setShareOpen((value) => !value)} className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:border-[#0A4FE8]"><Share2 className="h-3.5 w-3.5" /> <span className="hidden sm:inline">Share with your team</span><span className="sm:hidden">Share</span></button>}
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
          {!thread ? <Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /> : <>
            {shareOpen && <ShareMenu deliveryId={id} folderTitle={thread.delivery.folder_title} onDone={() => setShareOpen(false)} />}
            {thread.delivery.description && <p className="whitespace-pre-wrap text-sm leading-6 text-slate-600">{thread.delivery.description}</p>}
            {changesRequested && <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">You asked for changes. The team is preparing version {thread.delivery.current_version}; you will be notified when it is ready.</p>}

            {thread.versions.length > 1 && (
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Versions">
                {thread.versions.map((entry) => (
                  <button key={entry.version} type="button" role="tab" aria-selected={version === entry.version} onClick={() => setVersion(entry.version)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${version === entry.version ? "bg-[#0A4FE8] text-white" : "border border-slate-200 text-slate-600 hover:border-[#0A4FE8]"}`}>
                    Version {entry.version}{entry.version === thread.delivery.visible_version ? " (latest)" : ""}
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {files.length === 0 ? <p className="col-span-full text-sm text-slate-500">No files in this version.</p> : files.map((file) => (
                <a key={file.id} href={file.url} target="_blank" rel="noopener noreferrer" className="group overflow-hidden rounded-xl border border-slate-200 bg-slate-50 hover:border-[#0A4FE8]">
                  {file.file_kind === "image"
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={file.url} alt={file.file_name} loading="lazy" className="aspect-[4/3] w-full object-cover" />
                    : <span className="grid aspect-[4/3] place-items-center text-slate-400"><FileText className="h-8 w-8" /></span>}
                  <span className="flex items-center gap-1 truncate px-2.5 py-2 text-xs font-medium text-slate-700">{file.relative_path}<ExternalLink className="h-3 w-3 shrink-0 opacity-0 group-hover:opacity-100" /></span>
                </a>
              ))}
            </div>

            <div>
              <h3 className="text-sm font-bold text-[#07133B]">Conversation</h3>
              {thread.comments.length === 0 ? <p className="mt-2 text-sm text-slate-500">No comments yet. Tell us what you think.</p> : (
                <ol className="mt-3 space-y-3">
                  {thread.comments.map((comment) => (
                    <li key={comment.id} className={`rounded-2xl p-3 text-sm ${comment.author_kind === "client" ? "bg-blue-50/60" : "bg-slate-50"}`}>
                      <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-semibold text-[#07133B]">{comment.author_name}</span>
                        {comment.kind === "approval" && <span className="rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700">Approved</span>}
                        {comment.kind === "revision_request" && <span className="rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-700">Asked for changes</span>}
                        <span>version {comment.version} · {when(comment.created_at)}</span>
                      </p>
                      {comment.body && <p className="mt-1 whitespace-pre-wrap leading-6 text-slate-700">{comment.body}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </>}
        </div>

        {thread && <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-4">
          <textarea value={draft} onChange={(event) => setDraft(event.target.value)} rows={3} placeholder="Comment on this design, or describe the changes you would like" className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-[#0A4FE8]" />
          <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={() => void send("comment")} disabled={Boolean(busy)} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8] disabled:opacity-50">{busy === "comment" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Comment</button>
            {!changesRequested && <button type="button" onClick={() => void send("revision_request")} disabled={Boolean(busy)} className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-amber-300 bg-white px-4 text-sm font-semibold text-amber-700 hover:bg-amber-50 disabled:opacity-50">{busy === "revision_request" ? <Loader2 className="h-4 w-4 animate-spin" /> : <PenLine className="h-4 w-4" />} Request changes</button>}
            {!changesRequested && <button type="button" onClick={() => void send("approval")} disabled={Boolean(busy)} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-50">{busy === "approval" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve</button>}
          </div>
        </div>}
      </aside>
    </div>
  );
}

/** Share this delivery, or its whole month, with a teammate who has joined. */
function ShareMenu({ deliveryId, folderTitle, onDone }: { deliveryId: string; folderTitle: string | null; onDone: () => void }) {
  const [members, setMembers] = useState<Teammate[] | null>(null);
  const [scope, setScope] = useState<"delivery" | "folder">("delivery");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    void fetch("/api/client/team", { cache: "no-store" }).then((response) => response.json()).then((json) => setMembers((json.members || []).filter((member: Teammate) => member.status === "active"))).catch(() => setMembers([]));
  }, []);
  const share = async (member: Teammate) => {
    setBusy(member.id);
    try {
      const response = await fetch(`/api/client/deliveries/${deliveryId}/share`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ team_member_id: member.id, scope }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "It could not be shared.");
      appToast({ message: `Shared with ${member.member_name || member.email}.`, kind: "success" });
      onDone();
    } catch (issue) {
      appToast({ message: issue instanceof Error ? issue.message : "It could not be shared.", kind: "error" });
    } finally { setBusy(""); }
  };
  return (
    <div className="rounded-2xl border border-blue-100 bg-blue-50/50 p-4">
      <p className="text-sm font-semibold text-[#07133B]">Share with your team</p>
      <p className="mt-0.5 text-xs text-slate-500">It appears on their dashboard. Only teammates who have accepted your invitation are listed.</p>
      {folderTitle && <div className="mt-3 flex gap-2 text-xs">
        <button type="button" onClick={() => setScope("delivery")} className={`rounded-lg px-3 py-1.5 font-semibold ${scope === "delivery" ? "bg-[#0A4FE8] text-white" : "border border-slate-200 bg-white text-slate-600"}`}>This design</button>
        <button type="button" onClick={() => setScope("folder")} className={`rounded-lg px-3 py-1.5 font-semibold ${scope === "folder" ? "bg-[#0A4FE8] text-white" : "border border-slate-200 bg-white text-slate-600"}`}>All of {folderTitle}</button>
      </div>}
      <div className="mt-3 space-y-2">
        {members === null ? <Loader2 className="h-4 w-4 animate-spin text-[#0A4FE8]" />
          : members.length === 0 ? <p className="text-sm text-slate-500">No teammates yet. <Link href="/dashboard/team" className="font-semibold text-[#0A4FE8]">Invite someone</Link> first.</p>
          : members.map((member) => (
            <button key={member.id} type="button" onClick={() => void share(member)} disabled={Boolean(busy)} className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-sm hover:border-[#0A4FE8] disabled:opacity-50">
              <span className="min-w-0 truncate"><span className="font-semibold text-[#07133B]">{member.member_name || member.email}</span> <span className="text-xs text-slate-500">{member.email}</span></span>
              {busy === member.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Share2 className="h-4 w-4 text-[#0A4FE8]" />}
            </button>
          ))}
      </div>
    </div>
  );
}
