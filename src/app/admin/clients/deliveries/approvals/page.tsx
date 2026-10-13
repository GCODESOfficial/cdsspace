"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Clock, FileStack, Loader2, RefreshCw, ShieldCheck, Undo2, UserCheck } from "lucide-react";
import { appAlert } from "@/lib/app-notify";
import { DeliveryReviewModal } from "@/components/deliveries/DeliveryReviewModal";

/**
 * The approval desk.
 *
 * Work submitted from the board or the deliveries desk waits here until two
 * admins, or one super admin, have looked at it. The queue shows who has
 * already signed off, so the second reviewer knows whether their approval is
 * the one that sends it.
 */

type Approval = { email: string; isSuperAdmin: boolean; note: string | null; at: string };
type QueueItem = {
  id: string;
  title: string;
  description: string | null;
  clientName: string | null;
  fileCount: number;
  submittedAt: string | null;
  submittedBy: string | null;
  version: number;
  state: { approvals: Approval[]; satisfied: boolean; outstanding: number; bySuperAdmin: boolean };
  summary: string;
};

const API = "/api/admin/clients/deliveries/approvals";

function when(value: string | null) {
  if (!value) return "just now";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "just now" : date.toLocaleString();
}

export default function DeliveryApprovalsPage() {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  /** The delivery being looked at, reviewed in place rather than elsewhere. */
  const [reviewing, setReviewing] = useState<QueueItem | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const response = await fetch(API, { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || "The approval queue could not be loaded.");
      setQueue(payload.queue || []);
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The approval queue could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function approve(item: QueueItem) {
    setBusy(item.id);
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "The approval could not be recorded.");
      await appAlert(payload.sent
        ? "Approved and sent to the client."
        : payload.summary || "Your approval is recorded. It still needs one more admin.");
      await load(true);
    } catch (reason) {
      await appAlert(reason instanceof Error ? reason.message : "The approval could not be recorded.");
    } finally {
      setBusy(null);
    }
  }

  async function withdraw(item: QueueItem) {
    setBusy(item.id);
    try {
      await fetch(`${API}?id=${encodeURIComponent(item.id)}`, { method: "DELETE" });
      await load(true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto max-w-[1100px] p-4 sm:p-7 lg:p-9">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/admin/clients/deliveries" className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-[#0A4FE8]">
          <ArrowLeft className="h-4 w-4" /> Deliveries
        </Link>
        <button type="button" onClick={() => void load()} className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 bg-white text-slate-500 hover:border-[#0A4FE8] hover:text-[#0A4FE8]" title="Refresh" aria-label="Refresh">
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      <header className="mt-4">
        <h1 className="text-2xl font-bold text-[#07133B]">Awaiting approval</h1>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-slate-500">
          Finished work waits here until two admins, or one super admin, have checked it. The person who submitted it cannot be one of them.
        </p>
      </header>

      {error && <p className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}

      {loading ? (
        <div className="mt-8 grid min-h-48 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : queue.length === 0 ? (
        <div className="mt-6 grid min-h-48 place-items-center rounded-2xl border border-dashed border-slate-200 bg-white text-center">
          <div>
            <ShieldCheck className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-[#07133B]">Nothing waiting on approval</p>
            <p className="mt-1 text-[12px] text-slate-400">Work submitted from the taskboard or the deliveries desk appears here.</p>
          </div>
        </div>
      ) : (
        <ul className="mt-5 space-y-3">
          {queue.map((item) => (
            <li key={item.id} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-[14.5px] font-semibold text-[#07133B]">{item.title}</h2>
                  <p className="mt-1 text-[11.5px] text-slate-500">
                    {item.clientName ? `For ${item.clientName}` : "No client attached yet"}
                    {" · "}{item.fileCount} {item.fileCount === 1 ? "file" : "files"}
                    {item.version > 1 ? ` · version ${item.version}` : ""}
                  </p>
                  <p className="mt-0.5 inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                    <Clock className="h-3 w-3" /> Submitted {when(item.submittedAt)}{item.submittedBy ? ` by ${item.submittedBy}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReviewing(item)}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-[12px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]"
                  >
                    <FileStack className="h-4 w-4" /> Review files
                  </button>
                  <button
                    type="button"
                    onClick={() => void approve(item)}
                    disabled={busy === item.id}
                    className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-[12px] font-semibold text-white hover:bg-[#083EC0] disabled:opacity-60"
                  >
                    {busy === item.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                    {item.state.outstanding === 1 && item.state.approvals.length === 1 ? "Approve and send" : "Approve"}
                  </button>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold ${item.state.approvals.length ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                  <UserCheck className="h-3.5 w-3.5" /> {item.summary}
                </span>
                {item.state.approvals.map((approval) => (
                  <span key={approval.email} className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 px-2.5 py-1 text-[11px] text-slate-600">
                    {approval.email}{approval.isSuperAdmin ? " (super admin)" : ""}
                  </span>
                ))}
                {item.state.approvals.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void withdraw(item)}
                    disabled={busy === item.id}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 hover:text-rose-600 disabled:opacity-50"
                    title="Withdraw your own approval"
                  >
                    <Undo2 className="h-3.5 w-3.5" /> Withdraw mine
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {reviewing && (
        <DeliveryReviewModal
          deliveryId={reviewing.id}
          summary={reviewing.summary}
          approving={busy === reviewing.id}
          onClose={() => setReviewing(null)}
          onApprove={async () => {
            const item = reviewing;
            await approve(item);
            setReviewing(null);
          }}
        />
      )}
    </main>
  );
}
