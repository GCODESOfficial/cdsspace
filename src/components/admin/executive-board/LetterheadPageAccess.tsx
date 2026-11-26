"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, ChevronUp, Loader2, LockKeyhole, Users } from "lucide-react";

type Candidate = { memberKey: string; email: string; name: string; roleTitle: string | null };

/**
 * Which sub-admins may open this page.
 *
 * Only the super admin sees this card: the endpoint refuses anyone else, and a
 * refusal simply hides it rather than showing an error, because a sub-admin
 * working here has done nothing wrong.
 *
 * Access granted here is additive. It does not touch the roles screen, and it
 * does not let anyone see the super admin's letters: documents stay private
 * until they are shared one by one.
 */
export function LetterheadPageAccess() {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [granted, setGranted] = useState<string[]>([]);
  const [visible, setVisible] = useState(false);
  // Access changes rarely, so the list stays folded away until it is wanted.
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/executive-board/letterhead/access", { cache: "no-store" });
      if (!response.ok) return; // Not the super admin: the card stays hidden.
      const payload = await response.json().catch(() => ({}));
      setCandidates(payload.candidates || []);
      setGranted(payload.granted || []);
      setVisible(true);
    } catch {
      // Leave the card hidden rather than reporting a failure nobody can act on.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function save(next: string[]) {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/executive-board/letterhead/access", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberKeys: next }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Access could not be saved.");
      setGranted(payload.granted || next);
      setNotice(next.length ? `${next.length} sub-admin${next.length === 1 ? "" : "s"} can open this page.` : "Only you can open this page.");
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Access could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  function toggle(memberKey: string) {
    const next = granted.includes(memberKey)
      ? granted.filter((key) => key !== memberKey)
      : [...granted, memberKey];
    setGranted(next);
    void save(next);
  }

  if (loading || !visible) return null;

  return (
    <section className="mt-4 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]">
            <Users className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-semibold text-[#07133B]">Who can use this page</h2>
            <p className="mt-1 max-w-2xl text-[12px] leading-5 text-slate-500">
              Choose the sub-admins who may open the letterhead page and write their own official letters.
              You see every document created here; they see only their own, and any you share with them.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {saving && <Loader2 className="h-4 w-4 animate-spin text-[#0A4FE8]" />}
          <span className="text-[11.5px] text-slate-500">
            {granted.length ? `${granted.length} sub-admin${granted.length === 1 ? "" : "s"}` : "Only you"}
          </span>
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            aria-controls="letterhead-page-access-list"
            className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#CFE0FF] bg-[#F6F9FF] sm:h-9 px-3 text-xs font-semibold text-[#0A4FE8] transition hover:bg-blue-50"
          >
            {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            {expanded ? "Hide access" : "Manage access"}
          </button>
        </div>
      </div>

      <div id="letterhead-page-access-list" className={`p-4 sm:p-5 ${expanded ? "" : "hidden"}`}>
        {candidates.length === 0 ? (
          <p className="text-[12px] text-slate-400">No active sub-admins yet.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {candidates.map((candidate) => {
              const checked = granted.includes(candidate.memberKey);
              return (
                <label
                  key={candidate.memberKey}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 transition ${checked ? "border-[#0A4FE8] bg-blue-50/60" : "border-slate-200 hover:border-blue-200"}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={saving}
                    onChange={() => toggle(candidate.memberKey)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[#0A4FE8]"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-[12.5px] font-semibold text-[#07133B]">{candidate.name}</span>
                    <span className="block truncate text-[11px] text-slate-500">{candidate.email}</span>
                    {candidate.roleTitle && <span className="block truncate text-[10.5px] text-slate-400">{candidate.roleTitle}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        {(notice || error) && (
          <p className={`mt-3 inline-flex items-center gap-1.5 text-[11.5px] ${error ? "text-rose-600" : "text-emerald-700"}`}>
            {error ? <LockKeyhole className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
            {error || notice}
          </p>
        )}
      </div>
    </section>
  );
}
