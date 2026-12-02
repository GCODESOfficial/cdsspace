"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, KeyRound, Loader2, RefreshCw } from "lucide-react";
import { appAlert, appConfirm } from "@/lib/app-notify";
import { productName } from "@/lib/developer-api";

type Application = {
  id: string;
  company_name: string | null;
  products: string[];
  tier: string;
  status: "pending" | "approved" | "rejected";
  review_note: string | null;
  created_at: string;
};

type ApiKey = {
  id: string;
  name: string;
  key_prefix: string;
  products: string[];
  tier: string;
  scopes: string[];
  rate_limit_per_minute: number;
  status: "active" | "revoked";
  last_used_at: string | null;
  created_at: string;
};

export default function ClientDeveloperPage() {
  const [applications, setApplications] = useState<Application[]>([]);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/client/developer", { cache: "no-store", credentials: "include" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "Your API access could not be loaded.");
      setApplications(json.applications || []);
      setKeys(json.keys || []);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "Your API access could not be loaded.");
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function rotate(key: ApiKey) {
    if (!(await appConfirm({
      title: "Rotate this key?",
      message: "A new secret is issued and this one stops working immediately. Anything still using the old key will start failing.",
      confirmLabel: "Rotate key",
      destructive: true,
    }))) return;
    setBusy(key.id);
    try {
      const response = await fetch("/api/client/developer", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: key.id }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The key could not be rotated.");
      setCopied(false);
      setFresh(json.secret);
      await load();
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The key could not be rotated.");
    } finally {
      setBusy(null);
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // The secret stays on screen to read if the clipboard is refused.
    }
  }

  const active = keys.filter((key) => key.status === "active");
  const pending = applications.filter((entry) => entry.status === "pending");

  return (
    <div className="p-5 sm:p-7">
      <header className="mb-6">
        <p className="text-xs font-semibold text-[#0A4FE8]">Developer</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#07133B]">Your API keys</h1>
        <p className="mt-1 text-sm text-slate-500">
          Keys for the CDS Space tools you were approved for. Rotate one yourself if it is ever exposed.
        </p>
      </header>

      {loading ? (
        <div className="grid h-56 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : (
        <div className="space-y-6">
          {pending.length > 0 && (
            <section className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
              <h2 className="text-sm font-bold text-amber-900">Request under review</h2>
              <p className="mt-1 text-[12.5px] leading-6 text-amber-800">
                We are looking at your request for {pending[0].products.map(productName).join(", ")}. You will get an
                email with your key once it is approved, and it will appear here.
              </p>
            </section>
          )}

          {active.length === 0 && pending.length === 0 && (
            <section className="rounded-2xl border border-dashed border-slate-200 p-10 text-center">
              <KeyRound className="mx-auto h-7 w-7 text-slate-300" />
              <p className="mt-3 text-sm text-slate-500">You have no API key yet.</p>
              <Link href="/Developer" className="mt-4 inline-flex min-h-10 items-center rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#083FC0]">
                Request API access
              </Link>
            </section>
          )}

          {keys.map((key) => (
            <section key={key.id} className={`rounded-2xl border bg-white p-5 shadow-sm ${key.status === "revoked" ? "border-slate-200 opacity-60" : "border-slate-200"}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-bold text-[#07133B]">{key.name}</h2>
                    <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ${key.status === "active" ? "bg-emerald-50 text-emerald-700 ring-emerald-200" : "bg-slate-100 text-slate-500 ring-slate-200"}`}>
                      {key.status}
                    </span>
                    {(key.products || []).map((product) => (
                      <span key={product} className="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-semibold text-[#0A4FE8]">{productName(product)}</span>
                    ))}
                  </div>
                  <p className="mt-1.5 font-mono text-[12px] text-slate-500">{key.key_prefix}…</p>
                  <p className="mt-1 text-[11.5px] text-slate-400">
                    {key.tier} plan · {key.rate_limit_per_minute} requests a minute ·{" "}
                    {key.last_used_at ? `last used ${new Date(key.last_used_at).toLocaleDateString()}` : "never used"}
                  </p>
                </div>
                {key.status === "active" && (
                  <button
                    type="button"
                    onClick={() => void rotate(key)}
                    disabled={busy === key.id}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-[11px] font-semibold text-slate-600 transition hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-50"
                  >
                    {busy === key.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                    Rotate
                  </button>
                )}
              </div>
              {key.status === "active" && (
                <div className="mt-4 rounded-xl bg-[#0D1B39] p-3">
                  <code className="font-mono text-[11.5px] text-blue-100">Authorization: Bearer &lt;your key&gt;</code>
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      {fresh && (
        <div className="layer-modal fixed inset-0 grid place-items-center bg-[#07123F]/60 p-4 backdrop-blur-sm" onClick={() => setFresh(null)}>
          <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h2 className="text-lg font-bold text-[#07133B]">Your new key</h2>
            <p className="mt-1 text-[12.5px] leading-6 text-slate-500">
              Copy it now. We keep only a hash, so it cannot be shown again. The key it replaced has already stopped
              working.
            </p>
            <div className="mt-4 flex items-center gap-2 rounded-xl border border-slate-200 bg-[#F7F9FC] p-3">
              <code className="min-w-0 flex-1 break-all font-mono text-[12px] text-[#07133B]">{fresh}</code>
              <button
                type="button"
                onClick={() => void copy(fresh)}
                className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[11px] font-bold transition ${copied ? "bg-emerald-500 text-white" : "bg-[#0A4FE8] text-white hover:bg-[#083FC0]"}`}
              >
                {copied ? <><Check className="h-4 w-4" /> Copied</> : <><Copy className="h-4 w-4" /> Copy</>}
              </button>
            </div>
            <button type="button" onClick={() => setFresh(null)} className="mt-5 inline-flex min-h-10 items-center rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-600 hover:bg-slate-50">
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
