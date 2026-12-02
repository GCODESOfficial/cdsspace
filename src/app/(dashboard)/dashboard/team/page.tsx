"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, Mail, Trash2, UserPlus, Users } from "lucide-react";
import { appConfirm, appToast } from "@/lib/app-notify";

type Member = { id: string; email: string; status: "invited" | "active"; member_name: string | null; invited_at: string; accepted_at: string | null };
type Invitation = { id: string; status: string; invite_token: string; owner_name: string | null };

/**
 * The client's team: people invited by email who can see the deliveries the
 * client shares with them. Invitations addressed to this account are accepted
 * here too, including straight from the link in the invitation email.
 */
export default function ClientTeamPage() {
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/client/team", { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (response.ok) { setMembers(json.members || []); setInvitations(json.invitations || []); }
    setLoading(false);
  }, []);

  const accept = useCallback(async (input: { token?: string; id?: string }) => {
    setBusy(`accept:${input.token || input.id}`);
    try {
      const response = await fetch("/api/client/team/accept", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The invitation could not be accepted.");
      appToast({ message: "Invitation accepted. Shared deliveries now appear under Deliveries.", kind: "success" });
      await load();
    } catch (issue) {
      appToast({ message: issue instanceof Error ? issue.message : "The invitation could not be accepted.", kind: "error" });
    } finally { setBusy(""); }
  }, [load]);

  useEffect(() => {
    void load();
    // Arriving from the invitation email accepts it straight away.
    const token = new URLSearchParams(window.location.search).get("invite");
    if (token) {
      void accept({ token });
      const params = new URLSearchParams(window.location.search);
      params.delete("invite");
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${params.toString() ? `?${params}` : ""}`);
    }
  }, [load, accept]);

  const invite = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy("invite");
    try {
      const response = await fetch("/api/client/team", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The invitation could not be sent.");
      appToast({ message: json.warning || `Invitation sent to ${email}.`, kind: json.warning ? "error" : "success" });
      setEmail("");
      await load();
    } catch (issue) {
      appToast({ message: issue instanceof Error ? issue.message : "The invitation could not be sent.", kind: "error" });
    } finally { setBusy(""); }
  };

  const remove = async (member: Member) => {
    if (!(await appConfirm({ title: "Remove teammate?", message: `${member.member_name || member.email} will no longer see anything you shared.`, confirmLabel: "Remove" }))) return;
    setBusy(member.id);
    await fetch("/api/client/team", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: member.id }) }).catch(() => undefined);
    setBusy("");
    await load();
  };

  return (
    <main className="mx-auto max-w-[900px] p-4 sm:p-7">
      <h1 className="text-2xl font-bold text-[#07133B] sm:text-3xl">Your team</h1>
      <p className="mt-1 max-w-2xl text-sm text-slate-500">Invite colleagues by email. They can see, comment on, and review the deliveries you share with them from their own dashboard.</p>

      {invitations.filter((entry) => entry.status === "invited").map((entry) => (
        <div key={entry.id} className="mt-5 flex flex-col items-start gap-3 rounded-2xl border border-blue-100 bg-blue-50/60 p-4 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <span className="min-w-0"><span className="font-semibold text-[#07133B]">{entry.owner_name || "A client"}</span> invited you to their team.</span>
          <button type="button" onClick={() => void accept({ id: entry.id })} disabled={Boolean(busy)} className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-50">{busy === `accept:${entry.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Accept</button>
        </div>
      ))}

      <form onSubmit={invite} className="mt-6 flex flex-col gap-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:flex-row">
        <label className="flex-1">
          <span className="sr-only">Teammate&apos;s email</span>
          <input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="colleague@company.com" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
        </label>
        <button type="submit" disabled={busy === "invite"} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-50">{busy === "invite" ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />} Invite</button>
      </form>

      <section className="mt-5 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {loading ? <div className="grid place-items-center py-12"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
          : members.length === 0 ? <p className="flex items-center justify-center gap-2 px-4 py-12 text-sm text-slate-500"><Users className="h-4 w-4" /> No teammates yet.</p>
          : <ul className="divide-y divide-slate-100">{members.map((member) => (
            <li key={member.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
              <span className="w-full min-w-0 sm:w-auto sm:flex-1">
                <span className="block truncate font-semibold text-[#07133B]">{member.member_name || member.email}</span>
                <span className="flex min-w-0 items-center gap-1 text-xs text-slate-500"><Mail className="h-3 w-3 shrink-0" /><span className="truncate">{member.email}</span></span>
              </span>
              <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${member.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>{member.status === "active" ? "Joined" : "Invited"}</span>
              <button type="button" onClick={() => void remove(member)} disabled={busy === member.id} aria-label={`Remove ${member.email}`} className="ms-auto grid h-10 w-10 shrink-0 place-items-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 sm:ms-0 sm:h-9 sm:w-9"><Trash2 className="h-4 w-4" /></button>
            </li>
          ))}</ul>}
      </section>
    </main>
  );
}
