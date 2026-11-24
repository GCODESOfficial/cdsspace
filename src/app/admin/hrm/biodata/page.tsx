"use client";

/**
 * Biodata, from the company's side.
 *
 * The list is the point. The question this page answers is "who has not done
 * it, and how late are they", so that is what it opens on, with the people
 * who are overdue first. Reading one person's record is the secondary use.
 *
 * What is shown of a record depends on who is looking. A salary account is
 * only visible to finance, and the identification number only in full to
 * whoever manages these records. Both are masked otherwise, with enough left
 * to tell two of them apart.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BadgeCheck, Clock3, IdCard, Loader2, Lock, Search, Unlock, X } from "lucide-react";
import { toast } from "sonner";

type Summary = {
  team_member_id: string;
  full_name: string;
  email: string | null;
  job_title: string | null;
  status: "submitted" | "due" | "overdue" | "not_started";
  due_at: string | null;
  submitted_at: string | null;
  missing_count: number;
};

type Referee = { name: string; occupation: string; phone: string; email: string; relationship: string };
type Contact = { name: string; relationship: string; phone: string; alternate_phone: string; address: string };
type Allergy = { substance: string; trigger: string; reaction: string };

type BiodataRecord = {
  team_member_id: string;
  status: string;
  submitted_at: string | null;
  date_of_birth: string | null;
  place_of_birth: string | null;
  village: string | null;
  lga: string | null;
  state_of_origin: string | null;
  nationality: string | null;
  home_address: string | null;
  personal_phone: string | null;
  id_type: string | null;
  id_number: string | null;
  referees: Referee[];
  emergency_contacts: Contact[];
  allergies: Allergy[];
  health_notes: string | null;
  passport_path: string | null;
  signature_path: string | null;
  bank_name: string | null;
  bank_account_name: string | null;
  bank_account_number: string | null;
  bank_locked: boolean;
};

const STATUS_LABEL: Record<string, { label: string; tone: string }> = {
  submitted: { label: "Complete", tone: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  due: { label: "In progress", tone: "bg-amber-50 text-amber-800 border-amber-200" },
  overdue: { label: "Overdue", tone: "bg-rose-50 text-rose-700 border-rose-200" },
  not_started: { label: "Not started", tone: "bg-slate-100 text-slate-600 border-slate-200" },
};

function Detail({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className="mt-0.5 text-sm text-[#07133B]">{value || <span className="text-slate-400">Not given</span>}</p>
    </div>
  );
}

export default function AdminBiodataPage() {
  const [members, setMembers] = useState<Summary[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  /**
   * The photograph, opened large.
   *
   * A passport photograph is here to be checked against a person, and a
   * thumbnail a hundred pixels wide cannot be checked against anything.
   */
  const [viewingPassport, setViewingPassport] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "outstanding">("outstanding");
  const [openFor, setOpenFor] = useState<Summary | null>(null);
  const [record, setRecord] = useState<BiodataRecord | null>(null);
  const [recordLoading, setRecordLoading] = useState(false);
  const [canUnlock, setCanUnlock] = useState(false);
  const [unlockReason, setUnlockReason] = useState("");
  const [unlocking, setUnlocking] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/hrm/biodata", { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "This could not be loaded.");
      setMembers(json.members || []);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "This could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const openRecord = async (member: Summary) => {
    setOpenFor(member);
    setRecord(null);
    setUnlockReason("");
    setRecordLoading(true);
    try {
      const response = await fetch(`/api/admin/hrm/biodata?member=${member.team_member_id}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "This record could not be opened.");
      setRecord(json.record);
      setCanUnlock(Boolean(json.can_unlock_bank));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "This record could not be opened.");
      setOpenFor(null);
    } finally {
      setRecordLoading(false);
    }
  };

  const unlockBank = async () => {
    if (!openFor) return;
    setUnlocking(true);
    try {
      const response = await fetch("/api/admin/hrm/biodata", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "unlock_bank", team_member_id: openFor.team_member_id, reason: unlockReason }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "These could not be unlocked.");
      toast.success("Account details unlocked. The member can enter them again.");
      await openRecord(openFor);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "These could not be unlocked.");
    } finally {
      setUnlocking(false);
    }
  };

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return members
      .filter((member) => (filter === "all" ? true : member.status !== "submitted"))
      .filter((member) => !term || `${member.full_name} ${member.email || ""}`.toLowerCase().includes(term))
      // Overdue first: this page exists to show who has not done it.
      .sort((a, b) => {
        const rank = { overdue: 0, not_started: 1, due: 2, submitted: 3 } as Record<string, number>;
        return (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.full_name.localeCompare(b.full_name);
      });
  }, [members, query, filter]);

  const counts = useMemo(() => ({
    outstanding: members.filter((member) => member.status !== "submitted").length,
    overdue: members.filter((member) => member.status === "overdue").length,
    complete: members.filter((member) => member.status === "submitted").length,
  }), [members]);

  return (
    <>
    <main className="mx-auto max-w-[1400px] p-4 sm:p-7">
      <header className="mb-6">
        <p className="text-sm font-semibold text-[#0A4FE8]">HRM</p>
        <h1 className="mt-1 text-3xl font-bold text-[#07133B]">Biodata</h1>
        <p className="mt-2 text-sm text-slate-500">
          The core record each team member keeps for themselves. Everyone has seven days from first opening it.
        </p>
      </header>

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {[
          { label: "Still outstanding", value: counts.outstanding, icon: Clock3, tone: "text-amber-700" },
          { label: "Overdue", value: counts.overdue, icon: AlertTriangle, tone: "text-rose-700" },
          { label: "Complete", value: counts.complete, icon: BadgeCheck, tone: "text-emerald-700" },
        ].map((card) => (
          <div key={card.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center gap-2">
              <card.icon className={`h-4 w-4 ${card.tone}`} />
              <p className="text-xs font-semibold text-slate-600">{card.label}</p>
            </div>
            <p className="mt-2 text-2xl font-semibold text-[#07133B]">{card.value}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name or email"
            className="h-11 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-[#0A4FE8]"
          />
        </div>
        {(["outstanding", "all"] as const).map((value) => (
          <button
            key={value}
            type="button"
            onClick={() => setFilter(value)}
            className={`h-11 whitespace-nowrap rounded-xl px-4 text-sm font-semibold ${
              filter === value ? "bg-[#0A4FE8] text-white" : "border border-slate-200 bg-white text-slate-500"
            }`}
          >
            {value === "outstanding" ? "Outstanding" : "Everyone"}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="grid place-items-center py-24"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : visible.length === 0 ? (
        <div className="grid min-h-60 place-items-center rounded-[24px] border border-dashed border-slate-200 bg-white text-center">
          <div>
            <IdCard className="mx-auto h-7 w-7 text-slate-300" />
            <p className="mt-3 text-sm text-slate-400">
              {filter === "outstanding" ? "Everyone has completed their biodata." : "No team members match that search."}
            </p>
          </div>
        </div>
      ) : (
        <ul className="space-y-2.5">
          {visible.map((member) => {
            const status = STATUS_LABEL[member.status];
            return (
              <li key={member.team_member_id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-[#07133B]">{member.full_name}</p>
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${status.tone}`}>{status.label}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {[member.job_title, member.email].filter(Boolean).join(" · ") || "No role recorded"}
                    {member.status !== "submitted" && member.missing_count > 0 && ` · ${member.missing_count} still to fill in`}
                    {member.status === "submitted" && member.submitted_at && ` · completed ${new Date(member.submitted_at).toLocaleDateString()}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void openRecord(member)}
                  className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                >
                  View record
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {openFor && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true">
          <div className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-[24px] bg-white p-6 shadow-xl">
            <div className="mb-5 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-[#07133B]">{openFor.full_name}</h2>
                <p className="mt-0.5 text-sm text-slate-500">{openFor.job_title || "Team member"}</p>
              </div>
              <button type="button" onClick={() => setOpenFor(null)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>

            {recordLoading ? (
              <div className="grid place-items-center py-16"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
            ) : !record ? (
              <p className="text-sm text-slate-500">This record could not be read.</p>
            ) : (
              <div className="space-y-5">
                {record.passport_path && (
                  <div className="w-28">
                    <button
                      type="button"
                      onClick={() => setViewingPassport(`/api/admin/hrm/biodata/file/${record.team_member_id}/passport`)}
                      title={`See ${openFor.full_name}'s photograph larger`}
                      className="block overflow-hidden rounded-xl border border-slate-200 transition hover:border-[#0A4FE8]"
                    >
                      <img
                        src={`/api/admin/hrm/biodata/file/${record.team_member_id}/passport`}
                        alt={`${openFor.full_name}`}
                        className="h-28 w-28 object-cover"
                      />
                    </button>
                    <p className="mt-1 text-center text-[11px] text-slate-400">Tap to see it larger</p>
                  </div>
                )}

                <section>
                  <h3 className="mb-3 text-xs font-semibold text-slate-500">Basic details</h3>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Detail label="Date of birth" value={record.date_of_birth} />
                    <Detail label="Phone" value={record.personal_phone} />
                    <Detail label="Nationality" value={record.nationality} />
                    <Detail label="Place of birth" value={record.place_of_birth} />
                    <Detail label="State of origin" value={record.state_of_origin} />
                    <Detail label="Local government area" value={record.lga} />
                    <Detail label="Village or home town" value={record.village} />
                    <Detail label="Identification" value={record.id_type ? `${record.id_type.replace(/_/g, " ")}: ${record.id_number || ""}` : null} />
                  </div>
                  <div className="mt-3"><Detail label="Home address" value={record.home_address} /></div>
                </section>

                <section>
                  <h3 className="mb-3 text-xs font-semibold text-slate-500">Emergency contacts</h3>
                  <div className="space-y-2">
                    {record.emergency_contacts.filter((entry) => entry.name).map((entry, index) => (
                      <div key={index} className="rounded-xl border border-slate-200 p-3 text-sm">
                        <p className="font-semibold text-[#07133B]">{entry.name} <span className="font-normal text-slate-500">{entry.relationship}</span></p>
                        <p className="mt-0.5 text-slate-600">{[entry.phone, entry.alternate_phone].filter(Boolean).join(" · ")}</p>
                        {entry.address && <p className="mt-0.5 text-xs text-slate-500">{entry.address}</p>}
                      </div>
                    ))}
                    {!record.emergency_contacts.some((entry) => entry.name) && <p className="text-sm text-slate-400">None given yet.</p>}
                  </div>
                </section>

                <section>
                  <h3 className="mb-3 text-xs font-semibold text-slate-500">Health</h3>
                  {record.allergies.filter((entry) => entry.substance).length > 0 ? (
                    <div className="space-y-2">
                      {record.allergies.filter((entry) => entry.substance).map((entry, index) => (
                        <div key={index} className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm">
                          <p className="font-semibold text-rose-900">{entry.substance}</p>
                          {entry.trigger && <p className="mt-0.5 text-rose-800">Set off by: {entry.trigger}</p>}
                          {entry.reaction && <p className="mt-0.5 text-rose-800">Reaction: {entry.reaction}</p>}
                        </div>
                      ))}
                    </div>
                  ) : <p className="text-sm text-slate-400">No allergies recorded.</p>}
                  <div className="mt-3"><Detail label="Other health notes" value={record.health_notes} /></div>
                </section>

                <section>
                  <h3 className="mb-3 text-xs font-semibold text-slate-500">References</h3>
                  <div className="space-y-2">
                    {record.referees.filter((entry) => entry.name).map((entry, index) => (
                      <div key={index} className="rounded-xl border border-slate-200 p-3 text-sm">
                        <p className="font-semibold text-[#07133B]">{entry.name} <span className="font-normal text-slate-500">{entry.occupation}</span></p>
                        <p className="mt-0.5 text-slate-600">{[entry.phone, entry.email].filter(Boolean).join(" · ")}</p>
                        {entry.relationship && <p className="mt-0.5 text-xs text-slate-500">{entry.relationship}</p>}
                      </div>
                    ))}
                    {!record.referees.some((entry) => entry.name) && <p className="text-sm text-slate-400">None given yet.</p>}
                  </div>
                </section>

                <section>
                  <h3 className="mb-3 text-xs font-semibold text-slate-500">Account details</h3>
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Detail label="Bank" value={record.bank_name} />
                      <Detail label="Account name" value={record.bank_account_name} />
                      <Detail label="Account number" value={record.bank_account_number} />
                    </div>
                    <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-500">
                      {record.bank_locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                      {record.bank_locked ? "Confirmed by the member and locked." : "Not confirmed. The member can still enter these."}
                    </p>

                    {canUnlock && record.bank_locked && (
                      <div className="mt-4 border-t border-slate-200 pt-4">
                        <label className="block">
                          <span className="mb-1.5 block text-xs font-semibold text-slate-600">Why are these being unlocked?</span>
                          <input
                            value={unlockReason}
                            onChange={(event) => setUnlockReason(event.target.value)}
                            placeholder="Kept with the record, alongside the details as they stand now"
                            className="h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-[#0A4FE8]"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={unlockBank}
                          disabled={unlocking || unlockReason.trim().length < 4}
                          className="mt-3 inline-flex h-10 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          {unlocking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Unlock className="h-4 w-4" />}
                          Unlock account details
                        </button>
                      </div>
                    )}
                  </div>
                </section>

                {record.signature_path && (
                  <section>
                    <h3 className="mb-3 text-xs font-semibold text-slate-500">Signature</h3>
                    <img
                      src={`/api/admin/hrm/biodata/file/${record.team_member_id}/signature`}
                      alt="Signature"
                      className="h-20 rounded-xl border border-slate-200 bg-white object-contain p-2"
                    />
                  </section>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </main>

    {viewingPassport && (
        <div
          className="layer-modal fixed inset-0 grid place-items-center bg-[#07133B]/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Passport photograph"
          onClick={() => setViewingPassport(null)}
        >
          <div className="relative max-h-full" onClick={(event) => event.stopPropagation()}>
            <img src={viewingPassport} alt="Passport photograph" className="max-h-[80dvh] max-w-full rounded-2xl border border-white/20 object-contain" />
            <button
              type="button"
              onClick={() => setViewingPassport(null)}
              aria-label="Close"
              className="absolute -right-2 -top-2 grid h-9 w-9 place-items-center rounded-full bg-white text-slate-600 shadow-lg hover:text-[#07133B]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
    )}
    </>
  );
}
