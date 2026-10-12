"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Users, X } from "lucide-react";

type Candidate = { memberKey: string; email: string; name: string; roleTitle: string | null };

/**
 * Who else may see one Executive Board letter.
 *
 * Documents are private to whoever wrote them (the super admin excepted, who
 * sees the board's correspondence in full). Naming a sub-admin here is what
 * lets them open it, and removing them takes it away again.
 */
export function LetterheadShareDialog({
  letterheadId,
  title,
  onClose,
}: {
  letterheadId: string;
  title: string;
  onClose: () => void;
}) {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [shared, setShared] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/create/letterheads/${letterheadId}/share`, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Sharing could not be loaded.");
      setCandidates(payload.candidates || []);
      setShared(payload.shared || []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Sharing could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [letterheadId]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function toggle(memberKey: string) {
    const next = shared.includes(memberKey) ? shared.filter((key) => key !== memberKey) : [...shared, memberKey];
    setShared(next);
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/create/letterheads/${letterheadId}/share`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberKeys: next }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Sharing could not be saved.");
      setShared(payload.shared || next);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Sharing could not be saved.");
      void load();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="layer-modal fixed inset-0 flex items-end justify-center bg-[#07133B]/60 p-3 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label={`Share ${title}`} className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[#07133B]">
              <Users className="h-4 w-4 text-[#0A4FE8]" /> Share this document
            </h2>
            <p className="mt-1 truncate text-[11.5px] text-slate-500">{title}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {saving && <Loader2 className="h-4 w-4 animate-spin text-[#0A4FE8]" />}
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="grid place-items-center py-10"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
          ) : candidates.length === 0 ? (
            <p className="text-[12px] text-slate-400">No sub-admins to share with yet.</p>
          ) : (
            <div className="space-y-2">
              {candidates.map((candidate) => {
                const checked = shared.includes(candidate.memberKey);
                return (
                  <label
                    key={candidate.memberKey}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${checked ? "border-[#0A4FE8] bg-blue-50/60" : "border-slate-200 hover:border-blue-200"}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={saving}
                      onChange={() => void toggle(candidate.memberKey)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-[#0A4FE8]"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-[12.5px] font-semibold text-[#07133B]">{candidate.name}</span>
                      <span className="block truncate text-[11px] text-slate-500">{candidate.email}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          {error && <p className="mt-3 text-[11.5px] text-rose-600">{error}</p>}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-100 bg-slate-50/70 px-5 py-3">
          <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
            <Check className="h-3.5 w-3.5 text-emerald-600" />
            {shared.length ? `Shared with ${shared.length}` : "Private to you"}
          </span>
          <button type="button" onClick={onClose} className="h-9 rounded-xl bg-[#0A4FE8] px-4 text-[12px] font-semibold text-white hover:bg-[#083EC0]">Done</button>
        </div>
      </div>
    </div>
  );
}
