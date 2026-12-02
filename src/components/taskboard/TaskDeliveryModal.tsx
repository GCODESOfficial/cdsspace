"use client";

import { useEffect, useRef, useState } from "react";
import { Archive, FileStack, FileText, FolderOpen, ImagePlus, Loader2, ShieldCheck, Trash2, Upload, X } from "lucide-react";
import { TASK_DELIVERY_TONES, taskDeliveryBadge } from "@/lib/taskboard/delivery-status";

/**
 * Preparing a task's delivery without leaving the board.
 *
 * Everything the handover needs is here: the files or whole folders, the cover
 * the client sees first, and the send that puts it in front of the approvers.
 * The board used to send the reader to the deliveries desk to do this, which
 * is where handovers stalled and files ended up in chat instead.
 *
 * Sending submits for approval; it does not reach the client. Two admins, or
 * one super admin, release it, and the modal says so before it is pressed.
 *
 * Once a delivery has been submitted the modal becomes an update: it shows
 * the files already sent, and new files go in as the next version. The earlier
 * version is archived, not overwritten, and the update is approved afresh.
 */

type Chosen = { file: File; path: string };
type SentFile = { id: string; file_name: string; relative_path: string | null; file_size: number };
type Existing = { version: number; files: SentFile[]; archived: Array<{ version: number; file_count: number }> };

// A delivery in one of these states has been through "send" at least once.
const SUBMITTED_STATES = ["submitted", "published", "awaiting_account"];

const MAX_FILES = 200;

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function TaskDeliveryModal({
  portal,
  taskId,
  taskTitle,
  onClose,
  onSent,
}: {
  portal: "admin" | "team";
  taskId: string;
  taskTitle: string;
  onClose: () => void;
  onSent?: (summary: string, status: string) => void;
}) {
  const [existing, setExisting] = useState<Existing | null>(null);
  const [deliveryId, setDeliveryId] = useState<string | null>(null);
  const [status, setStatus] = useState<string>("draft");
  const [title, setTitle] = useState(taskTitle);
  const [description, setDescription] = useState("");
  const [chosen, setChosen] = useState<Chosen[]>([]);
  const [cover, setCover] = useState<{ file: File; preview: string } | null>(null);
  const [preparing, setPreparing] = useState(true);
  const [busy, setBusy] = useState<"save" | "send" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);

  // The draft is opened as the modal opens, so files have somewhere to go.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/taskboard/delivery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ portal, task_id: taskId }),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.delivery_id) throw new Error(payload.error || `The delivery could not be opened (${response.status}).`);
        if (cancelled) return;
        setDeliveryId(payload.delivery_id);
        setStatus(payload.status || "draft");
        if (payload.title) setTitle(payload.title);
        if (payload.existing) {
          setExisting({
            version: Number(payload.current_version || 1),
            files: Array.isArray(payload.current_files) ? payload.current_files : [],
            archived: Array.isArray(payload.archived_versions) ? payload.archived_versions : [],
          });
        }
        if (payload.summary && payload.status === "submitted") setNotice(payload.summary);
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "The delivery could not be opened.");
      } finally {
        if (!cancelled) setPreparing(false);
      }
    })();
    return () => { cancelled = true; };
  }, [portal, taskId]);

  useEffect(() => () => { if (cover?.preview) URL.revokeObjectURL(cover.preview); }, [cover?.preview]);

  function addFiles(list: FileList | null, keepPaths: boolean) {
    if (!list?.length) return;
    const incoming: Chosen[] = Array.from(list).map((file) => ({
      file,
      // A folder upload keeps its structure, so the client opens the same
      // tree the designer built.
      path: keepPaths ? (file.webkitRelativePath || file.name) : file.name,
    }));
    setChosen((current) => {
      const seen = new Set(current.map((entry) => entry.path));
      return [...current, ...incoming.filter((entry) => !seen.has(entry.path))].slice(0, MAX_FILES);
    });
    setError("");
  }

  async function submit(action: "save" | "send") {
    if (!deliveryId || busy) return;
    // A draft that was saved earlier already has its files on the server, so
    // reopening it to press send must not insist they be chosen again.
    const alreadySaved = !updating && (existing?.files.length || 0) > 0;
    if (action === "send" && !chosen.length && !alreadySaved && (status === "draft" || updating)) {
      setError(updating ? "Add the new files before sending the update." : "Add at least one file before sending this for approval.");
      return;
    }
    setBusy(action);
    setError("");
    try {
      const form = new FormData();
      form.set("portal", portal);
      form.set("delivery_id", deliveryId);
      form.set("title", title);
      form.set("description", description);
      if (action === "send") form.set("action", "send");
      for (const entry of chosen) {
        form.append("files", entry.file);
        form.append("relative_paths", entry.path);
      }
      if (cover) form.set("cover", cover.file);

      const response = await fetch("/api/taskboard/delivery/upload", { method: "POST", body: form, credentials: "include" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || `The delivery could not be saved (${response.status}).`);

      setChosen([]);
      setStatus(payload.status || status);
      if (action === "send") {
        onSent?.(payload.summary || "Submitted for approval.", payload.status || "submitted");
        onClose();
        return;
      }
      setNotice("Files saved to the delivery draft.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The delivery could not be saved.");
    } finally {
      setBusy(null);
    }
  }

  const totalBytes = chosen.reduce((sum, entry) => sum + entry.file.size, 0);
  const updating = SUBMITTED_STATES.includes(status);
  const badge = taskDeliveryBadge(status);

  return (
    <div
      className="layer-modal fixed inset-0 flex items-end justify-center bg-[#07133B]/60 p-3 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => { if (event.currentTarget === event.target && !busy) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label="Prepare this task's delivery" className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-[#07133B]">
              {updating ? "Update delivery" : "Work delivery"}
              {badge && !preparing && <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${TASK_DELIVERY_TONES[badge.tone]}`}>{badge.label}</span>}
            </h2>
            <p className="mt-0.5 truncate text-[11.5px] text-slate-500">{taskTitle}</p>
          </div>
          <button type="button" onClick={onClose} disabled={Boolean(busy)} aria-label="Close" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40">
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {preparing ? (
            <div className="grid min-h-40 place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
          ) : (
            <div className="space-y-4">
              {!updating && existing && existing.files.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <p className="text-xs font-semibold text-[#07133B]">Already in this draft <span className="font-normal text-slate-500">· {existing.files.length} {existing.files.length === 1 ? "file" : "files"}</span></p>
                  <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto">
                    {existing.files.map((file) => (
                      <li key={file.id} className="flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="flex min-w-0 items-center gap-1.5 text-slate-600"><FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" /><span className="truncate" title={file.relative_path || file.file_name}>{file.relative_path || file.file_name}</span></span>
                        <span className="shrink-0 tabular-nums text-slate-400">{formatBytes(Number(file.file_size || 0))}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-[11.5px] text-slate-500">Anything you add below joins these. You can send this draft for approval as it stands.</p>
                </div>
              )}
              {updating && existing && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <p className="text-xs font-semibold text-[#07133B]">Current delivery <span className="font-normal text-slate-500">· version {existing.version} · {existing.files.length} {existing.files.length === 1 ? "file" : "files"}</span></p>
                  {existing.files.length > 0 ? (
                    <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto">
                      {existing.files.map((file) => (
                        <li key={file.id} className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="flex min-w-0 items-center gap-1.5 text-slate-600"><FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" /><span className="truncate" title={file.relative_path || file.file_name}>{file.relative_path || file.file_name}</span></span>
                          <span className="shrink-0 tabular-nums text-slate-400">{formatBytes(Number(file.file_size || 0))}</span>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="mt-1.5 text-[11.5px] text-slate-500">This version was sent as a link, with no uploaded files.</p>}
                  <p className="mt-2 flex items-start gap-1.5 text-[11.5px] leading-snug text-slate-500">
                    <Archive className="mt-px h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>
                      When you send new files, these are kept as archived version {existing.version} and the new files become version {existing.version + 1}.
                      {status !== "submitted" ? " The client keeps the current version until the update is approved." : ""}
                      {existing.archived.length > 0 ? ` Already archived: ${existing.archived.map((entry) => `version ${entry.version} (${entry.file_count} ${entry.file_count === 1 ? "file" : "files"})`).join(", ")}.` : ""}
                    </span>
                  </p>
                </div>
              )}
              <label className="block">
                <span className="block text-xs font-semibold text-[#07133B]">What the client receives</span>
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
                />
              </label>
              <label className="block">
                <span className="block text-xs font-semibold text-[#07133B]">{updating ? "What changed in this update" : "A note with the work"} <span className="font-normal text-slate-400">(optional)</span></span>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder={updating ? "What is different from the previous version." : "What was done, and anything the client should open first."}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0A4FE8]"
                />
              </label>

              <div>
                <span className="block text-xs font-semibold text-[#07133B]">{updating ? "New files" : "Work files"}</span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <input ref={fileInput} type="file" multiple className="hidden" onChange={(event) => { addFiles(event.target.files, false); event.target.value = ""; }} />
                  {/* webkitdirectory is how a browser offers a whole folder. */}
                  <input
                    ref={folderInput}
                    type="file"
                    multiple
                    className="hidden"
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    {...({ webkitdirectory: "", directory: "" } as any)}
                    onChange={(event) => { addFiles(event.target.files, true); event.target.value = ""; }}
                  />
                  <button type="button" onClick={() => fileInput.current?.click()} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-3 text-[12.5px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                    <FileStack className="h-4 w-4" /> Add files
                  </button>
                  <button type="button" onClick={() => folderInput.current?.click()} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-3 text-[12.5px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                    <FolderOpen className="h-4 w-4" /> Add a folder
                  </button>
                </div>
                {chosen.length > 0 && (
                  <>
                    <p className="mt-2 text-[11.5px] text-slate-500">{chosen.length} {chosen.length === 1 ? "file" : "files"} · {formatBytes(totalBytes)}</p>
                    <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto rounded-xl border border-slate-100 bg-slate-50/60 p-2">
                      {chosen.map((entry) => (
                        <li key={entry.path} className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span className="min-w-0 truncate text-slate-600" title={entry.path}>{entry.path}</span>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className="tabular-nums text-slate-400">{formatBytes(entry.file.size)}</span>
                            <button type="button" onClick={() => setChosen((current) => current.filter((item) => item.path !== entry.path))} aria-label={`Remove ${entry.path}`} className="text-slate-400 hover:text-rose-600">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>

              <div>
                <span className="block text-xs font-semibold text-[#07133B]">Cover image <span className="font-normal text-slate-400">(optional)</span></span>
                <input ref={coverInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) setCover({ file, preview: URL.createObjectURL(file) });
                }} />
                {cover ? (
                  <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-slate-200 p-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={cover.preview} alt="Delivery cover" className="h-12 w-20 rounded-lg object-cover" />
                    <button type="button" onClick={() => coverInput.current?.click()} className="text-[12px] font-semibold text-slate-600 hover:text-[#0A4FE8]">Replace</button>
                    <button type="button" onClick={() => setCover(null)} className="text-[12px] font-semibold text-rose-600">Remove</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => coverInput.current?.click()} className="mt-1.5 inline-flex h-10 items-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 text-[12.5px] font-semibold text-slate-500 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                    <ImagePlus className="h-4 w-4" /> Add a cover
                  </button>
                )}
              </div>

              {notice && <p className="rounded-xl bg-blue-50 px-3 py-2 text-[11.5px] text-[#0A4FE8]">{notice}</p>}
              {error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-[11.5px] text-rose-700">{error}</p>}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
          <p className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            Two admins, or one super admin, approve before the client receives it.
          </p>
          <div className="flex items-center gap-2">
            {!updating && (
              <button
                type="button"
                onClick={() => void submit("save")}
                disabled={preparing || Boolean(busy) || !deliveryId}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-[12.5px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
              >
                {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Save draft
              </button>
            )}
            <button
              type="button"
              onClick={() => void submit("send")}
              disabled={preparing || Boolean(busy) || !deliveryId}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-[12.5px] font-semibold text-white hover:bg-[#083EC0] disabled:opacity-50"
            >
              {busy === "send" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} {updating ? "Send update for approval" : "Send for approval"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
