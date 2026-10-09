"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Loader2, Send, Upload, X } from "lucide-react";
import { appToast } from "@/lib/app-notify";

type ThreadFile = { id: string; file_name: string; relative_path: string; file_kind: string; version: number; url: string };
type ThreadComment = { id: string; version: number; author_kind: string; author_name: string; kind: string; body: string; created_at: string };
type Thread = {
  delivery: { id: string; title: string; status: string; current_version: number; published_version: number; folder_title: string | null; revision_note: string | null };
  versions: Array<{ version: number; note: string | null; created_by: string | null; created_at: string }>;
  files: ThreadFile[];
  comments: ThreadComment[];
};

export type AdminThreadDelivery = {
  id: string;
  title: string;
  delivery_type: string;
  description: string | null;
  project_id: string | null;
  external_url: string | null;
};

function when(value: string) {
  return new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * One delivery's thread for staff: every version, what the client said, a
 * reply box, and sending the next version, which keeps the earlier ones.
 */
export function AdminDeliveryThread({ delivery, onClose, onChanged }: { delivery: AdminThreadDelivery; onClose: () => void; onChanged: () => void }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [version, setVersion] = useState(0);
  const [reply, setReply] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [versionNote, setVersionNote] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const response = await fetch(`/api/admin/clients/deliveries/${delivery.id}/thread`, { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) { setError(json.error || "The thread could not be loaded."); return; }
    setThread(json);
    setVersion(json.delivery.current_version || 1);
  }, [delivery.id]);
  useEffect(() => { void load(); }, [load]);

  const sendReply = async () => {
    if (!reply.trim()) return;
    setBusy("reply"); setError("");
    try {
      const response = await fetch(`/api/admin/clients/deliveries/${delivery.id}/thread`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: reply }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The reply could not be sent.");
      setReply("");
      await load();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The reply could not be sent.");
    } finally { setBusy(""); }
  };

  const sendNewVersion = async () => {
    if (!files.length) { setError("Add the new version's files first."); return; }
    setBusy("version"); setError("");
    try {
      const payload = new FormData();
      payload.set("intent", "update");
      payload.set("as_new_version", "1");
      payload.set("version_note", versionNote);
      payload.set("delivery_id", delivery.id);
      payload.set("delivery_type", delivery.delivery_type);
      payload.set("title", delivery.title);
      payload.set("description", delivery.description || "");
      payload.set("project_id", delivery.project_id || "");
      payload.set("external_url", delivery.external_url || "");
      for (const file of files) {
        payload.append("files", file, file.name);
        payload.append("file_paths", file.name);
      }
      const response = await fetch("/api/admin/clients/deliveries", { method: "POST", body: payload });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || (response.status === 413 ? "These files are too large to send at once. Send fewer at a time." : "The new version could not be sent."));
      setFiles([]); setVersionNote("");
      appToast({ message: "New version sent. The client has been notified.", kind: "success" });
      await load();
      onChanged();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The new version could not be sent.");
    } finally { setBusy(""); }
  };

  const versionFiles = useMemo(() => (thread?.files || []).filter((file) => file.version === version), [thread, version]);

  return (
    <div className="layer-modal-top fixed inset-0 flex justify-end bg-[#07133B]/50 backdrop-blur-sm" onMouseDown={(event) => { if (event.currentTarget === event.target && !busy) onClose(); }}>
      <aside role="dialog" aria-modal="true" aria-label={`${delivery.title} thread`} className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            {thread?.delivery.folder_title && <p className="text-xs font-semibold text-[#0A4FE8]">{thread.delivery.folder_title}</p>}
            <h2 className="truncate text-lg font-bold text-[#07133B]">{delivery.title}</h2>
          </div>
          <button type="button" onClick={onClose} disabled={Boolean(busy)} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
          {!thread ? <Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /> : <>
            {thread.delivery.status === "revision_requested" && <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800"><p className="font-semibold">The client asked for changes.</p>{thread.delivery.revision_note && <p className="mt-1 whitespace-pre-wrap">{thread.delivery.revision_note}</p>}</div>}
            <div className="flex flex-wrap gap-1.5">
              {thread.versions.map((entry) => (
                <button key={entry.version} type="button" onClick={() => setVersion(entry.version)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${version === entry.version ? "bg-[#0A4FE8] text-white" : "border border-slate-200 text-slate-600"}`}>
                  Version {entry.version}{entry.version > thread.delivery.published_version ? " (not sent yet)" : ""}
                </button>
              ))}
            </div>
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {versionFiles.length === 0 ? <li className="col-span-full text-sm text-slate-500">No files in this version yet.</li> : versionFiles.map((file) => (
                <li key={file.id} className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                  {file.file_kind === "image"
                    // eslint-disable-next-line @next/next/no-img-element
                    ? <img src={file.url} alt={file.file_name} loading="lazy" className="aspect-[4/3] w-full object-cover" />
                    : <span className="grid aspect-[4/3] place-items-center text-slate-400"><FileText className="h-7 w-7" /></span>}
                  <span className="block truncate px-2 py-1.5 text-xs text-slate-600">{file.relative_path}</span>
                </li>
              ))}
            </ul>

            <div>
              <h3 className="text-sm font-bold text-[#07133B]">Conversation</h3>
              {thread.comments.length === 0 ? <p className="mt-2 text-sm text-slate-500">The client has not commented yet.</p> : (
                <ol className="mt-3 space-y-3">{thread.comments.map((comment) => (
                  <li key={comment.id} className={`rounded-2xl p-3 text-sm ${comment.author_kind === "client" ? "bg-blue-50/60" : "bg-slate-50"}`}>
                    <p className="text-xs text-slate-500"><span className="font-semibold text-[#07133B]">{comment.author_name}</span>{comment.kind === "approval" ? " approved it" : comment.kind === "revision_request" ? " asked for changes" : ""} · version {comment.version} · {when(comment.created_at)}</p>
                    {comment.body && <p className="mt-1 whitespace-pre-wrap leading-6 text-slate-700">{comment.body}</p>}
                  </li>
                ))}</ol>
              )}
              <div className="mt-3 flex gap-2">
                <textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={2} placeholder="Reply to the client" className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0A4FE8]" />
                <button type="button" onClick={() => void sendReply()} disabled={Boolean(busy) || !reply.trim()} className="inline-flex items-center gap-1.5 self-end rounded-xl bg-[#0A4FE8] px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy === "reply" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Reply</button>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 p-4">
              <h3 className="text-sm font-bold text-[#07133B]">Send a new version</h3>
              <p className="mt-0.5 text-xs text-slate-500">The files the client already has are kept as the previous version. They are notified when the new one arrives.</p>
              <label className="mt-3 flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 py-4 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8]">
                <Upload className="h-4 w-4" /> {files.length ? `${files.length} file${files.length === 1 ? "" : "s"} selected` : "Choose files"}
                <input type="file" multiple className="hidden" onChange={(event) => setFiles(Array.from(event.target.files || []))} />
              </label>
              <input value={versionNote} onChange={(event) => setVersionNote(event.target.value)} placeholder="What changed (optional, the client sees this)" className="mt-2 h-10 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
              <button type="button" onClick={() => void sendNewVersion()} disabled={Boolean(busy) || !files.length} className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-50">{busy === "version" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Send version {(thread.delivery.current_version || 1) + (thread.delivery.current_version > thread.delivery.published_version ? 0 : 1)}</button>
            </div>
          </>}
        </div>
      </aside>
    </div>
  );
}
