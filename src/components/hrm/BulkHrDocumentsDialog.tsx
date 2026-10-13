"use client";

import { useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, FileText, FolderUp, Loader2, Plus, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import { HR_RECORD_TYPE_LABELS, type HrRecordType } from "@/lib/hr-personnel";

/**
 * Upload HR documents for several team members in one sitting: pick a team
 * member, tick the document types they need, add the files, repeat for the
 * next person, then save.
 *
 * The ticked types are the checklist for that person: each one is a slot that
 * must hold at least one file before Save. Files can be added per slot, or all
 * at once, in which case they are matched to the ticked types by file name and
 * then in order.
 *
 * Each file is sent as soon as it is chosen and waits on the server as an
 * unsaved draft, so a refresh or a closed tab loses nothing; reopening the
 * dialog shows them again. Save publishes them to the personnel register.
 */
export type StagedHrDocument = {
  id: string;
  team_member_id: string;
  record_type: HrRecordType;
  title: string;
  file_name?: string | null;
  size_bytes?: number | string | null;
};

type Member = { id: string; full_name: string; department?: string | null };
type StagedFile = { key: string; name: string; size: number; type: HrRecordType; state: "uploading" | "done" | "error"; id?: string; error?: string };
type Group = { key: string; memberId: string; types: HrRecordType[]; files: StagedFile[] };

const MAX_BYTES = 25 * 1024 * 1024;
const ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const newKey = () => Math.random().toString(36).slice(2);

// Words in a file name that say which document it is.
const NAME_HINTS: Array<[RegExp, HrRecordType]> = [
  [/\bnda\b|non[\s_-]?disclosure/i, "nda"],
  [/\bip\b|intellectual/i, "ip_protection"],
  [/bank|statement/i, "bank_statement"],
  [/promotion/i, "promotion"],
  [/demotion/i, "demotion"],
  [/leave/i, "leave_approval"],
  [/disciplin|warning/i, "disciplinary_action"],
  [/appraisal|performance|review/i, "performance_review"],
  [/appreciation|commendation/i, "appreciation"],
  [/employment|contract|offer/i, "employment_contract"],
];

function readableSize(bytes: number) {
  if (!bytes) return "";
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function post(body: Record<string, unknown>) {
  const response = await fetch("/api/admin/hr/compliance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) throw new Error(payload.error || "That did not work. Try again.");
  return payload;
}

export function BulkHrDocumentsDialog({ members, types, staged, onClose, onChanged }: {
  members: Member[];
  types: readonly HrRecordType[];
  staged: StagedHrDocument[];
  onClose: () => void;
  /** Called after anything is saved or discarded, so the page can reload. */
  onChanged: () => void | Promise<void>;
}) {
  const defaultType = types.includes("employment_contract") ? "employment_contract" : types[0];
  const emptyGroup = (): Group => ({ key: newKey(), memberId: "", types: [defaultType], files: [] });
  const [groups, setGroups] = useState<Group[]>(() => {
    const restored = new Map<string, Group>();
    for (const record of staged) {
      if (!restored.has(record.team_member_id)) restored.set(record.team_member_id, { key: record.team_member_id, memberId: record.team_member_id, types: [], files: [] });
      const group = restored.get(record.team_member_id)!;
      if (!group.types.includes(record.record_type)) group.types.push(record.record_type);
      group.files.push({ key: record.id, id: record.id, name: record.file_name || record.title, size: Number(record.size_bytes || 0), type: record.record_type, state: "done" });
    }
    return restored.size ? Array.from(restored.values()) : [emptyGroup()];
  });
  const [saving, setSaving] = useState(false);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const allFiles = useMemo(() => groups.flatMap((group) => group.files), [groups]);
  const ready = allFiles.filter((file) => file.state === "done" && file.id);
  const uploading = allFiles.some((file) => file.state === "uploading");
  const hasFile = (group: Group, type: HrRecordType) => group.files.some((file) => file.type === type && file.state !== "error");
  const missingFor = (group: Group) => group.types.filter((type) => !hasFile(group, type));
  const activeGroups = groups.filter((group) => group.memberId);
  const expected = activeGroups.reduce((total, group) => total + group.types.length, 0);
  const filled = activeGroups.reduce((total, group) => total + group.types.filter((type) => hasFile(group, type)).length, 0);
  const incomplete = activeGroups.filter((group) => missingFor(group).length > 0);
  const memberName = (id: string) => members.find((member) => member.id === id)?.full_name || "this team member";

  const update = (groupKey: string, change: (group: Group) => Group) =>
    setGroups((current) => current.map((group) => (group.key === groupKey ? change(group) : group)));
  const patchFile = (groupKey: string, fileKey: string, patch: Partial<StagedFile>) =>
    update(groupKey, (group) => ({ ...group, files: group.files.map((file) => (file.key === fileKey ? { ...file, ...patch } : file)) }));

  /**
   * Sends the picked files. With `forType` they all fill that slot. Without
   * it they are spread over the ticked types: first by what the file name
   * says, then into the slots that are still empty, in checklist order.
   */
  const addFiles = async (group: Group, picked: FileList | null, forType?: HrRecordType) => {
    if (!picked?.length) return;
    if (!group.memberId) { toast.error("Choose the team member first."); return; }
    if (!group.types.length) { toast.error("Tick at least one document type first."); return; }

    const open = group.types.filter((type) => !hasFile(group, type));
    const assign = (name: string): HrRecordType => {
      if (forType) return forType;
      const hinted = NAME_HINTS.find(([pattern, type]) => pattern.test(name) && group.types.includes(type))?.[1];
      const chosen = hinted && open.includes(hinted) ? hinted : open[0] || hinted || group.types[0];
      const index = open.indexOf(chosen);
      if (index >= 0) open.splice(index, 1);
      return chosen;
    };

    const queue: Array<{ entry: StagedFile; file: File }> = [];
    for (const file of Array.from(picked)) {
      const entry: StagedFile = { key: newKey(), name: file.name, size: file.size, type: forType || group.types[0], state: "uploading" };
      if (!/\.(pdf|docx)$/i.test(file.name)) { entry.state = "error"; entry.error = "Only PDF or DOCX files"; }
      else if (file.size > MAX_BYTES) { entry.state = "error"; entry.error = "Larger than 25 MB"; }
      else entry.type = assign(file.name);
      queue.push({ entry, file });
    }
    update(group.key, (item) => ({ ...item, files: [...item.files, ...queue.map((job) => job.entry)] }));

    // One at a time: steady progress, and no burst of large uploads at once.
    for (const { entry, file } of queue) {
      if (entry.state === "error") continue;
      try {
        const form = new FormData();
        form.set("staged", "1");
        form.set("team_member_id", group.memberId);
        form.set("record_type", entry.type);
        form.set("title", file.name.replace(/\.(pdf|docx)$/i, "").replace(/[_]+/g, " ").trim().slice(0, 200) || HR_RECORD_TYPE_LABELS[entry.type]);
        form.set("event_date", new Date().toISOString().slice(0, 10));
        form.set("file", file, file.name);
        const response = await fetch("/api/admin/hr/compliance/upload", { method: "POST", body: form });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.ok) throw new Error(payload.error || (response.status === 413 ? "The file is too large" : "Upload failed"));
        patchFile(group.key, entry.key, { state: "done", id: String(payload.record.id) });
      } catch (issue) {
        patchFile(group.key, entry.key, { state: "error", error: issue instanceof Error ? issue.message : "Upload failed" });
      }
    }
  };

  const discard = async (files: StagedFile[]) => {
    const ids = files.map((file) => file.id).filter(Boolean);
    if (ids.length) { await post({ action: "discard_staged", ids }); void onChanged(); }
  };

  const removeFile = async (group: Group, file: StagedFile) => {
    try {
      await discard([file]);
      update(group.key, (item) => ({ ...item, files: item.files.filter((entry) => entry.key !== file.key) }));
    } catch (issue) {
      toast.error(issue instanceof Error ? issue.message : "The file could not be removed.");
    }
  };

  const removeGroup = async (group: Group) => {
    try {
      await discard(group.files);
      setGroups((current) => { const next = current.filter((item) => item.key !== group.key); return next.length ? next : [emptyGroup()]; });
    } catch (issue) {
      toast.error(issue instanceof Error ? issue.message : "The team member could not be removed.");
    }
  };

  /** Ticking adds a slot; unticking removes the slot and any files in it. */
  const toggleType = async (group: Group, type: HrRecordType) => {
    if (!group.types.includes(type)) { update(group.key, (item) => ({ ...item, types: [...item.types, type] })); return; }
    const inSlot = group.files.filter((file) => file.type === type);
    if (inSlot.some((file) => file.state === "uploading")) { toast.error("Wait for the upload to finish first."); return; }
    try {
      await discard(inSlot);
      update(group.key, (item) => ({ ...item, types: item.types.filter((entry) => entry !== type), files: item.files.filter((file) => file.type !== type) }));
    } catch (issue) {
      toast.error(issue instanceof Error ? issue.message : "The document type could not be removed.");
    }
  };

  const moveFile = async (group: Group, file: StagedFile, type: HrRecordType) => {
    if (!file.id || type === file.type) return;
    try {
      await post({ action: "retype_staged", id: file.id, record_type: type });
      patchFile(group.key, file.key, { type });
    } catch (issue) {
      toast.error(issue instanceof Error ? issue.message : "The document could not be moved.");
    }
  };

  const save = async () => {
    if (!ready.length || uploading) return;
    if (incomplete.length) {
      const group = incomplete[0];
      toast.error(`${memberName(group.memberId)} still needs: ${missingFor(group).map((type) => HR_RECORD_TYPE_LABELS[type]).join(", ")}. Add the file or untick the type.`);
      return;
    }
    setSaving(true);
    try {
      const result = await post({ action: "save_staged", ids: ready.map((file) => file.id) });
      const people = new Set(activeGroups.filter((group) => group.files.some((file) => file.state === "done")).map((group) => group.memberId)).size;
      toast.success(`${result.saved} document${result.saved === 1 ? "" : "s"} saved for ${people} team member${people === 1 ? "" : "s"}.`);
      await onChanged();
      onClose();
    } catch (issue) {
      toast.error(issue instanceof Error ? issue.message : "The documents could not be saved.");
    } finally { setSaving(false); }
  };

  const fileRow = (group: Group, file: StagedFile) => (
    <li key={file.key} className="flex items-center gap-2.5 rounded-xl bg-slate-50 px-3 py-2">
      {file.state === "uploading" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0A4FE8]" />
        : file.state === "done" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
        : <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-medium text-[#0D1B39]">{file.name}</span>
        <span className={`block text-[11px] ${file.state === "error" ? "text-rose-600" : "text-slate-500"}`}>
          {file.state === "uploading" ? "Uploading" : file.state === "error" ? file.error : ["Uploaded", readableSize(file.size)].filter(Boolean).join(" · ")}
        </span>
      </span>
      {file.state === "done" && group.types.length > 1 && (
        <select value={file.type} onChange={(event) => void moveFile(group, file, event.target.value as HrRecordType)} aria-label={`Document type for ${file.name}`} className="h-8 max-w-[9.5rem] shrink-0 rounded-lg border border-slate-200 bg-white px-2 text-[11px] text-slate-600 outline-none focus:border-blue-300">
          {group.types.map((type) => <option key={type} value={type}>{HR_RECORD_TYPE_LABELS[type]}</option>)}
        </select>
      )}
      {file.state !== "uploading" && (
        <button type="button" onClick={() => void removeFile(group, file)} aria-label={`Remove ${file.name}`} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white hover:text-rose-600"><X className="h-4 w-4" /></button>
      )}
    </li>
  );

  return (
    <div className="layer-modal fixed inset-0 grid place-items-center overflow-y-auto bg-slate-950/45 p-3 backdrop-blur-sm" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Upload team HR documents" className="my-auto w-full max-w-2xl overflow-hidden rounded-3xl bg-white shadow-2xl">
        <div className="flex items-start gap-3 border-b border-slate-100 px-5 py-4 md:px-6">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><FolderUp className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] font-semibold text-[#0D1B39]">Upload team HR documents</h2>
            <p className="text-[11.5px] text-slate-500">Choose a team member, tick the documents they need, add the PDF or DOCX files, then save. Files you add are kept here until you save or remove them.</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="rounded-lg p-2 text-slate-400 hover:bg-slate-50"><X className="h-4 w-4" /></button>
        </div>

        <div className="max-h-[68dvh] space-y-4 overflow-y-auto px-5 py-5 md:px-6">
          {groups.map((group, index) => {
            const locked = group.files.some((file) => file.state !== "error");
            const taken = new Set(groups.filter((other) => other.key !== group.key).map((other) => other.memberId));
            const missing = missingFor(group);
            const failed = group.files.filter((file) => file.state === "error" && !group.types.includes(file.type));
            return (
              <section key={group.key} className="rounded-2xl border border-slate-200 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[12px] font-semibold text-slate-500">Team member {index + 1}</h3>
                  {groups.length > 1 && (
                    <button type="button" onClick={() => void removeGroup(group)} className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /> Remove</button>
                  )}
                </div>

                <label className="mt-2 block">
                  <span className="mb-1.5 block text-[11px] font-semibold text-slate-600">Team member</span>
                  <select value={group.memberId} disabled={locked} onChange={(event) => update(group.key, (item) => ({ ...item, memberId: event.target.value }))} className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-[13px] text-slate-700 outline-none focus:border-blue-300 disabled:bg-slate-50">
                    <option value="">Choose a team member</option>
                    {members.map((member) => <option key={member.id} value={member.id} disabled={taken.has(member.id)}>{member.full_name}{member.department ? ` · ${member.department}` : ""}</option>)}
                  </select>
                </label>
                {locked && <p className="mt-1.5 text-[11px] text-slate-400">Remove the files below to change the team member.</p>}

                <fieldset className="mt-3">
                  <legend className="mb-1.5 text-[11px] font-semibold text-slate-600">Documents to upload <span className="font-normal text-slate-400">· tick every type this person needs</span></legend>
                  <div className="flex flex-wrap gap-1.5">
                    {types.map((type) => {
                      const checked = group.types.includes(type);
                      return (
                        <label key={type} className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] ${checked ? "border-[#0A4FE8] bg-blue-50 font-semibold text-[#0A4FE8]" : "border-slate-200 text-slate-600 hover:border-blue-200"}`}>
                          <input type="checkbox" checked={checked} onChange={() => void toggleType(group, type)} className="h-3.5 w-3.5 accent-[#0A4FE8]" />
                          {HR_RECORD_TYPE_LABELS[type]}
                        </label>
                      );
                    })}
                  </div>
                </fieldset>

                {group.types.length > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={!group.memberId}
                      onClick={() => inputs.current[`${group.key}:all`]?.click()}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => { event.preventDefault(); void addFiles(group, event.dataTransfer.files); }}
                      className="mt-3 flex min-h-16 w-full items-center justify-center gap-3 rounded-2xl border border-dashed border-blue-200 bg-blue-50/40 p-3 text-center text-[12px] text-slate-600 hover:border-[#0A4FE8] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Upload className="h-5 w-5 shrink-0 text-[#0A4FE8]" />
                      {group.memberId ? `Add all ${group.types.length} documents at once (choose or drop them here)` : "Choose a team member to add their files"}
                    </button>
                    <input ref={(node) => { inputs.current[`${group.key}:all`] = node; }} type="file" multiple className="hidden" accept={ACCEPT} onChange={(event) => { void addFiles(group, event.target.files); event.target.value = ""; }} />
                    {group.memberId && <p className="mt-1.5 text-[11px] text-slate-400">Files are matched to the ticked types by name, then in order. Use the menu beside a file to move it.</p>}
                  </>
                )}

                <div className="mt-3 space-y-2.5">
                  {group.types.map((type) => {
                    const inSlot = group.files.filter((file) => file.type === type);
                    const slotKey = `${group.key}:${type}`;
                    return (
                      <div
                        key={type}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => { event.preventDefault(); event.stopPropagation(); void addFiles(group, event.dataTransfer.files, type); }}
                        className={`rounded-xl border p-3 ${missing.includes(type) ? "border-amber-200 bg-amber-50/40" : "border-slate-200"}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[#0D1B39]">{HR_RECORD_TYPE_LABELS[type]}</span>
                          <span className="flex items-center gap-2">
                            {missing.includes(type) && <span className="text-[11px] font-medium text-amber-700">Needs a file</span>}
                            <button type="button" disabled={!group.memberId} onClick={() => inputs.current[slotKey]?.click()} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-semibold text-[#0A4FE8] hover:border-[#0A4FE8] disabled:opacity-50">
                              <Upload className="h-3.5 w-3.5" /> {inSlot.length ? "Add another" : "Choose file"}
                            </button>
                          </span>
                        </div>
                        {inSlot.length > 0 && <ul className="mt-2 space-y-1.5">{inSlot.map((file) => fileRow(group, file))}</ul>}
                        <input ref={(node) => { inputs.current[slotKey] = node; }} type="file" multiple className="hidden" accept={ACCEPT} onChange={(event) => { void addFiles(group, event.target.files, type); event.target.value = ""; }} />
                      </div>
                    );
                  })}
                  {!group.types.length && <p className="rounded-xl bg-slate-50 px-3 py-4 text-center text-[12px] text-slate-500">Tick at least one document type above.</p>}
                  {failed.length > 0 && <ul className="space-y-1.5">{failed.map((file) => fileRow(group, file))}</ul>}
                </div>
              </section>
            );
          })}

          <button type="button" onClick={() => setGroups((current) => [...current, emptyGroup()])} className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-4 text-[12.5px] font-semibold text-slate-600 hover:border-blue-200 hover:text-[#0A4FE8]">
            <Plus className="h-4 w-4" /> Add another team member
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-4 md:px-6">
          <p className="text-[12px] text-slate-500">
            {uploading ? "Uploading files" : expected ? `${filled} of ${expected} document${expected === 1 ? "" : "s"} added for ${activeGroups.length} team member${activeGroups.length === 1 ? "" : "s"}` : "Choose a team member to begin"}
          </p>
          <button type="button" onClick={() => void save()} disabled={saving || uploading || !ready.length} className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-[13px] font-semibold text-white disabled:opacity-60">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Save documents
          </button>
        </div>
      </div>
    </div>
  );
}
