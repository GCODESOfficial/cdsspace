"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, Loader2, ShieldOff, X } from "lucide-react";
import { appAlert, appConfirm, appToast } from "@/lib/app-notify";
import { DEVELOPER_TIERS, productName } from "@/lib/developer-api";

type Application = {
  id: string;
  applicant_name: string;
  company_name: string | null;
  email: string;
  website: string | null;
  role_description: string | null;
  use_case: string;
  products: string[];
  tier: string;
  expected_monthly_calls: number;
  status: "pending" | "approved" | "rejected";
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
};

type ApiKey = {
  id: string;
  application_id: string | null;
  name: string;
  key_prefix: string;
  products: string[];
  tier: string;
  scopes: string[];
  rate_limit_per_minute: number;
  status: "active" | "revoked";
  last_used_at: string | null;
  created_at: string;
  email: string | null;
  company_name: string | null;
};

const STATUS_TONE: Record<string, string> = {
  pending: "bg-amber-50 text-amber-700 ring-amber-200",
  approved: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  rejected: "bg-rose-50 text-rose-700 ring-rose-200",
  active: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  revoked: "bg-slate-100 text-slate-500 ring-slate-200",
};

export default function DeveloperAccessPage() {
  const [applications, setApplications] = useState<Application[]>([]);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ secret: string; label: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/developer", { cache: "no-store", credentials: "include" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The requests could not be loaded.");
      setApplications(json.applications || []);
      setKeys(json.keys || []);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The requests could not be loaded.");
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function patch(body: Record<string, unknown>, working: string) {
    setBusy(working);
    try {
      const response = await fetch("/api/admin/developer", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "That change could not be saved.");
      await load();
      return true;
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "That change could not be saved.");
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function setTier(application: Application, tier: string) {
    if (tier === application.tier) return;
    const ok = await patch({ applicationId: application.id, tier }, `tier:${application.id}`);
    if (ok) appToast({ message: `Moved to the ${tier} plan. Active keys were re-rated.`, kind: "success" });
  }

  async function issueKey(application: Application) {
    if (!(await appConfirm({
      title: `Issue a key to ${application.company_name || application.applicant_name}?`,
      message: `${application.products.map(productName).join(", ")} on the ${application.tier} plan. The secret is shown once and cannot be recovered.`,
      confirmLabel: "Issue key",
    }))) return;
    setBusy(`issue:${application.id}`);
    try {
      const response = await fetch("/api/admin/developer", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationId: application.id, tier: application.tier, products: application.products }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The key could not be issued.");
      setCopied(false);
      setIssued({ secret: json.secret, label: application.company_name || application.applicant_name });
      await load();
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The key could not be issued.");
    } finally {
      setBusy(null);
    }
  }

  async function revoke(key: ApiKey) {
    if (!(await appConfirm({
      title: "Revoke this key?",
      message: `${key.key_prefix}… stops working immediately for ${key.email || "this developer"}. This cannot be undone.`,
      confirmLabel: "Revoke",
      destructive: true,
    }))) return;
    const ok = await patch({ keyId: key.id }, `revoke:${key.id}`);
    if (ok) appToast({ message: "Key revoked.", kind: "success" });
  }

  async function copySecret() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.secret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // The secret is on screen to read if the clipboard is refused.
    }
  }

  const pending = applications.filter((entry) => entry.status === "pending");

  return (
    <main className="mx-auto max-w-[1500px] p-4 sm:p-6 lg:p-8">
      <header className="mb-6">
        <p className="text-xs font-semibold text-[#0A4FE8]">Developer</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#07133B]">API access</h1>
        <p className="mt-1 text-sm text-slate-500">
          Requests to build on cMeet, Chat and Create Studio. Set the plan, then issue a key scoped to what was asked for.
        </p>
      </header>

      {loading ? (
        <div className="grid h-64 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : (
        <>
          <section className="mb-8">
            <h2 className="mb-3 text-sm font-bold text-[#07133B]">
              Requests {pending.length > 0 && <span className="ml-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-200">{pending.length} waiting</span>}
            </h2>
            {applications.length === 0 && (
              <p className="rounded-2xl border border-dashed border-slate-200 p-10 text-center text-sm text-slate-400">
                No requests yet.
              </p>
            )}
            <div className="space-y-3">
              {applications.map((application) => (
                <article key={application.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-bold text-[#07133B] break-words">{application.company_name || application.applicant_name}</h3>
                        <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ${STATUS_TONE[application.status]}`}>{application.status}</span>
                        {application.products.map((product) => (
                          <span key={product} className="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-[#0A4FE8]">{productName(product)}</span>
                        ))}
                      </div>
                      <p className="mt-1 text-xs text-slate-500 break-words">
                        {application.applicant_name} · <a href={`mailto:${application.email}`} className="hover:text-[#0A4FE8]">{application.email}</a>
                        {application.website && <> · <a href={application.website} target="_blank" rel="noopener noreferrer" className="hover:text-[#0A4FE8]">{application.website.replace(/^https?:\/\//, "")}</a></>}
                        {application.expected_monthly_calls > 0 && <> · expects {application.expected_monthly_calls.toLocaleString()} requests a month</>}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                      <div className="flex max-w-full overflow-x-auto rounded-xl border border-slate-200 p-1 sm:inline-flex sm:overflow-visible">
                        {DEVELOPER_TIERS.map((tier) => (
                          <button
                            key={tier.key}
                            type="button"
                            onClick={() => void setTier(application, tier.key)}
                            disabled={busy === `tier:${application.id}`}
                            title={tier.blurb}
                            className={`min-h-10 shrink-0 rounded-lg px-3 text-[11px] font-semibold transition disabled:opacity-50 sm:min-h-8 ${application.tier === tier.key ? "bg-[#0A4FE8] text-white" : "text-slate-600 hover:bg-slate-50"}`}
                          >
                            {tier.name}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => void issueKey(application)}
                        disabled={busy === `issue:${application.id}`}
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3 text-[11px] font-semibold text-white transition hover:bg-[#083FC0] disabled:opacity-50 sm:min-h-9"
                      >
                        {busy === `issue:${application.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                        Issue key
                      </button>
                      {application.status !== "rejected" && (
                        <button
                          type="button"
                          onClick={() => void patch({ applicationId: application.id, status: "rejected" }, `reject:${application.id}`)}
                          disabled={busy === `reject:${application.id}`}
                          className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-[11px] font-semibold text-slate-600 transition hover:border-rose-200 hover:text-rose-600 disabled:opacity-50 sm:min-h-9"
                        >
                          <X className="h-3.5 w-3.5" /> Decline
                        </button>
                      )}
                    </div>
                  </div>

                  {application.role_description && (
                    <p className="mt-4 text-[12.5px] leading-6 text-slate-600"><span className="font-semibold text-[#07133B]">What they do: </span>{application.role_description}</p>
                  )}
                  <p className="mt-2 whitespace-pre-line text-[12.5px] leading-6 text-slate-600"><span className="font-semibold text-[#07133B]">Why they want it: </span>{application.use_case}</p>

                  <p className="mt-3 text-[11px] text-slate-400">
                    Received {new Date(application.created_at).toLocaleString()}
                    {application.reviewed_by && <> · reviewed by {application.reviewed_by}</>}
                  </p>
                </article>
              ))}
            </div>
          </section>

          <section>
            <h2 className="mb-3 text-sm font-bold text-[#07133B]">Issued keys</h2>
            {keys.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-slate-200 p-10 text-center text-sm text-slate-400">No key has been issued yet.</p>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
                <table className="w-full min-w-[860px] text-left">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Key</th>
                      <th className="px-5 py-3">Developer</th>
                      <th className="px-5 py-3">APIs</th>
                      <th className="px-5 py-3">Plan</th>
                      <th className="px-5 py-3">Last used</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {keys.map((key) => (
                      <tr key={key.id} className="text-[12px] text-slate-600">
                        <td className="whitespace-nowrap px-5 py-3 font-mono text-[11px] text-[#07133B]">{key.key_prefix}…</td>
                        <td className="px-5 py-3">{key.company_name || key.email || "Unknown"}</td>
                        <td className="px-5 py-3">{(key.products || []).map(productName).join(", ") || "none"}</td>
                        <td className="whitespace-nowrap px-5 py-3">{key.tier} · {key.rate_limit_per_minute}/min</td>
                        <td className="whitespace-nowrap px-5 py-3">{key.last_used_at ? new Date(key.last_used_at).toLocaleDateString() : "never"}</td>
                        <td className="px-5 py-3"><span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ${STATUS_TONE[key.status]}`}>{key.status}</span></td>
                        <td className="px-5 py-3 text-right">
                          {key.status === "active" && (
                            <button
                              type="button"
                              onClick={() => void revoke(key)}
                              disabled={busy === `revoke:${key.id}`}
                              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-[11px] font-semibold text-slate-600 transition hover:border-rose-200 hover:text-rose-600 disabled:opacity-50 sm:min-h-8"
                            >
                              <ShieldOff className="h-3.5 w-3.5" /> Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {issued && (
        <div className="layer-modal fixed inset-0 grid place-items-center bg-[#07123F]/60 p-4 backdrop-blur-sm" onClick={() => setIssued(null)}>
          <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-3xl bg-white p-5 shadow-2xl sm:p-6" onClick={(event) => event.stopPropagation()}>
            <h3 className="text-lg font-bold text-[#07133B]">Key issued to {issued.label}</h3>
            <p className="mt-1 text-[12.5px] leading-6 text-slate-500">
              Copy it now and send it to the developer over a channel they trust. We store only a hash, so this is the
              one and only time it can be read.
            </p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-[#F7F9FC] p-3">
              <code className="min-w-0 flex-1 break-all font-mono text-[12px] text-[#07133B]">{issued.secret}</code>
              <button
                type="button"
                onClick={() => void copySecret()}
                className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[11px] font-bold transition sm:min-h-9 ${copied ? "bg-emerald-500 text-white" : "bg-[#0A4FE8] text-white hover:bg-[#083FC0]"}`}
              >
                {copied ? <><Check className="h-4 w-4" /> Copied</> : <><Copy className="h-4 w-4" /> Copy</>}
              </button>
            </div>
            <button type="button" onClick={() => setIssued(null)} className="mt-5 inline-flex min-h-10 items-center rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              Done
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
