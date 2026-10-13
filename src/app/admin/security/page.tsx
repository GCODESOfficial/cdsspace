"use client";

import { useCallback, useEffect, useState } from "react";
import { Building2, Fingerprint, Loader2, Mail, Plus, Smartphone, Trash2 } from "lucide-react";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { appConfirm, appToast } from "@/lib/app-notify";

type Passkey = { id: string; label: string; createdAt: string; lastUsedAt: string | null };

function when(value: string | null) {
  return value ? new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "Never";
}

/**
 * Super admin only. Every web sign-in to this account needs a second step
 * after the password; this page manages the device passkeys used for it.
 */
export default function AdminSecurityPage() {
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [busy, setBusy] = useState("");
  const [label, setLabel] = useState("");
  const [supported, setSupported] = useState(true);
  const [firstVisit, setFirstVisit] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/admin/security/passkeys", { cache: "no-store" });
    if (response.status === 403) { setForbidden(true); setLoading(false); return; }
    const json = await response.json().catch(() => ({}));
    setPasskeys(json.passkeys || []);
    setLoading(false);
  }, []);

  useEffect(() => {
    setSupported(browserSupportsWebAuthn());
    setFirstVisit(new URLSearchParams(window.location.search).get("setup") === "passkey");
    void load();
  }, [load]);

  const call = async (method: "POST" | "DELETE", body: Record<string, unknown>) => {
    const response = await fetch("/api/admin/security/passkeys", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "That did not work. Try again.");
    return json;
  };

  const add = async () => {
    setBusy("add");
    try {
      const { options } = await call("POST", { action: "options" });
      let attestation;
      try {
        attestation = await startRegistration({ optionsJSON: options });
      } catch (issue) {
        const already = issue instanceof Error && issue.name === "InvalidStateError";
        throw new Error(already ? "This device already has a passkey for this account." : "The passkey prompt was cancelled or is not available on this device.");
      }
      const result = await call("POST", { action: "register", response: attestation, label });
      setPasskeys(result.passkeys || []);
      setLabel("");
      appToast({ message: "Passkey added. You can use it the next time you sign in.", kind: "success" });
    } catch (issue) {
      appToast({ message: issue instanceof Error ? issue.message : "The passkey could not be added.", kind: "error" });
    } finally { setBusy(""); }
  };

  const remove = async (passkey: Passkey) => {
    if (!(await appConfirm({ title: "Remove this passkey?", message: `"${passkey.label}" will no longer be able to finish a sign-in.`, confirmLabel: "Remove" }))) return;
    setBusy(passkey.id);
    try {
      const result = await call("DELETE", { id: passkey.id });
      setPasskeys(result.passkeys || []);
    } catch (issue) {
      appToast({ message: issue instanceof Error ? issue.message : "The passkey could not be removed.", kind: "error" });
    } finally { setBusy(""); }
  };

  if (forbidden) {
    return <main className="mx-auto max-w-[900px] p-4 sm:p-7"><p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">Only the super admin can manage sign-in security.</p></main>;
  }

  return (
    <main className="mx-auto max-w-[900px] p-4 sm:p-7">
      <h1 className="text-2xl font-bold text-[#07133B] sm:text-3xl">Admin security</h1>
      <p className="mt-1 max-w-2xl text-sm text-slate-500">Signing in to the super admin account on the web always needs a second step after the password: a device passkey, or a one-time code sent to one of the destinations below.</p>

      {firstVisit && passkeys.length === 0 && !loading && (
        <div className="mt-5 rounded-2xl border border-blue-100 bg-blue-50/60 p-4 text-sm text-[#07133B]">
          <p className="font-semibold">Add a passkey for faster, safer sign-ins</p>
          <p className="mt-1 text-slate-600">A passkey uses this device&apos;s fingerprint, face or screen lock. It cannot be phished or read from an inbox, which is why it is the recommended option.</p>
        </div>
      )}

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><Fingerprint className="h-5 w-5" /></span>
          <div>
            <h2 className="font-bold text-[#07133B]">Device passkeys</h2>
            <p className="text-xs text-slate-500">Register each device you sign in from. A passkey only works on the device, or synced account, that created it.</p>
          </div>
        </div>

        {loading ? <div className="grid place-items-center py-10"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
          : passkeys.length === 0 ? <p className="mt-4 rounded-xl bg-slate-50 px-4 py-6 text-center text-sm text-slate-500">No passkeys yet.</p>
          : <ul className="mt-4 divide-y divide-slate-100">{passkeys.map((passkey) => (
            <li key={passkey.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-[#07133B]">{passkey.label}</span>
                <span className="block text-xs text-slate-500">Added {when(passkey.createdAt)} · Last used {when(passkey.lastUsedAt)}</span>
              </span>
              <button type="button" onClick={() => void remove(passkey)} disabled={Boolean(busy)} aria-label={`Remove ${passkey.label}`} className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50">
                {busy === passkey.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </button>
            </li>
          ))}</ul>}

        {supported ? (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <label className="flex-1">
              <span className="sr-only">Name for this device</span>
              <input value={label} onChange={(event) => setLabel(event.target.value.slice(0, 60))} placeholder="Name for this device, for example MacBook Pro" className="h-11 w-full rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]" />
            </label>
            <button type="button" onClick={() => void add()} disabled={Boolean(busy)} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white disabled:opacity-50">
              {busy === "add" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add a passkey
            </button>
          </div>
        ) : <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">This browser does not support passkeys. Open this page in a current version of Chrome, Safari or Edge.</p>}
      </section>

      <section className="mt-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="font-bold text-[#07133B]">One-time code destinations</h2>
        <p className="mt-0.5 text-xs text-slate-500">Fixed on the server, so they cannot be changed from the sign-in screen or from this page.</p>
        <ul className="mt-3 grid gap-2 text-sm text-slate-700 sm:grid-cols-3">
          <li className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5"><Mail className="h-4 w-4 text-[#0A4FE8]" /> Personal email</li>
          <li className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5"><Building2 className="h-4 w-4 text-[#0A4FE8]" /> Company email</li>
          <li className="flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5"><Smartphone className="h-4 w-4 text-[#0A4FE8]" /> Phone number</li>
        </ul>
      </section>
    </main>
  );
}
