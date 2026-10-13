"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Building2, Fingerprint, Loader2, Mail, Smartphone } from "lucide-react";
import { browserSupportsWebAuthn, startAuthentication } from "@simplewebauthn/browser";

/**
 * The super admin's second sign-in step. Shown after the password is accepted:
 * pick a device passkey or where to receive a one-time code, then prove it.
 * Nothing here grants access by itself - the server issues the session only
 * when the passkey or code checks out.
 */
export interface AdminSecondStepMethod {
  id: "passkey" | "personal_email" | "company_email" | "phone";
  label: string;
  hint: string;
  available: boolean;
  recommended?: boolean;
  unavailableReason?: string;
}

const ICONS = { passkey: Fingerprint, personal_email: Mail, company_email: Building2, phone: Smartphone } as const;

async function step(body: Record<string, unknown>) {
  const response = await fetch("/api/admin-login/mfa", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  return { ok: response.ok && json.ok !== false, json };
}

export function AdminSecondStep({ methods, onRestart }: { methods: AdminSecondStepMethod[]; onRestart: (message?: string) => void }) {
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [codeFor, setCodeFor] = useState<AdminSecondStepMethod | null>(null);
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const [passkeySupported, setPasskeySupported] = useState(true);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => { setPasskeySupported(browserSupportsWebAuthn()); }, []);
  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = window.setTimeout(() => setResendIn((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [resendIn]);
  useEffect(() => { if (codeFor) codeInput.current?.focus(); }, [codeFor]);

  const handleFailure = (json: { expired?: boolean; error?: string }, fallback: string) => {
    if (json.expired) { onRestart(json.error || "This sign-in has expired. Enter your password again."); return; }
    setError(json.error || fallback);
  };

  const finish = () => {
    const hasPasskey = methods.find((method) => method.id === "passkey")?.available;
    // First sign-in without a passkey lands on the page where one can be added.
    window.location.href = hasPasskey ? "/admin" : "/admin/security?setup=passkey";
  };

  const signInWithPasskey = async () => {
    setError(null); setBusy("passkey");
    try {
      const options = await step({ action: "passkey_options" });
      if (!options.ok) { handleFailure(options.json, "The passkey could not be used."); return; }
      let assertion;
      try {
        assertion = await startAuthentication({ optionsJSON: options.json.options });
      } catch {
        setError("The passkey prompt was cancelled or is not available on this device.");
        return;
      }
      const result = await step({ action: "passkey_verify", response: assertion });
      if (!result.ok) { handleFailure(result.json, "The passkey could not be verified."); return; }
      finish();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally { setBusy(""); }
  };

  const sendCode = async (method: AdminSecondStepMethod) => {
    setError(null); setBusy(method.id);
    try {
      const result = await step({ action: "send", method: method.id });
      if (!result.ok) { handleFailure(result.json, "The code could not be sent."); return; }
      setCodeFor(method);
      setSentTo(result.json.sentTo || method.hint);
      setResendIn(Number(result.json.resendInSeconds) || 60);
      setCode("");
    } catch {
      setError("Something went wrong. Please try again.");
    } finally { setBusy(""); }
  };

  const verifyCode = async (event: React.FormEvent) => {
    event.preventDefault();
    if (code.length !== 6) { setError("Enter the 6-digit code."); return; }
    setError(null); setBusy("verify");
    try {
      const result = await step({ action: "verify", code });
      if (!result.ok) { handleFailure(result.json, "That code is not right."); setCode(""); codeInput.current?.focus(); return; }
      finish();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally { setBusy(""); }
  };

  const errorBox = error ? (
    <div role="alert" className="bg-rose-50 border border-rose-200 text-rose-600 px-3 lg:px-4 py-2.5 lg:py-3 rounded-xl text-xs lg:text-sm font-medium">{error}</div>
  ) : null;

  return (
    <div className="w-full flex flex-col gap-6 lg:gap-8">
      <div className="flex flex-col gap-1.5">
        <p className="text-[12px] lg:text-[13px] text-brand-blue font-semibold">Admin security check</p>
        <h1 className="text-brand-navy text-[24px] lg:text-[28px] xl:text-[32px] font-semibold tracking-[-0.02em] leading-tight">
          {codeFor ? "Enter your code" : "Confirm it is you"}
        </h1>
        <p className="text-brand-body text-[13px] lg:text-[14px] xl:text-[15px] font-medium leading-relaxed">
          {codeFor
            ? `We sent a 6-digit code to ${sentTo}. It expires in 10 minutes.`
            : "Your password is correct. Choose how to finish signing in."}
        </p>
      </div>

      {!codeFor ? (
        <div className="flex flex-col gap-3">
          {methods.map((method) => {
            const Icon = ICONS[method.id];
            const unsupported = method.id === "passkey" && !passkeySupported;
            const disabled = !method.available || unsupported || Boolean(busy);
            const note = unsupported ? "This browser does not support passkeys." : !method.available ? method.unavailableReason : method.hint;
            return (
              <button
                key={method.id}
                type="button"
                disabled={disabled}
                onClick={() => (method.id === "passkey" ? void signInWithPasskey() : void sendCode(method))}
                className="w-full flex items-center gap-3 rounded-xl border border-brand-stroke bg-brand-bg px-4 py-3.5 text-left transition-colors hover:border-brand-blue/50 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white text-brand-blue border border-brand-stroke">
                  {busy === method.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon className="h-4 w-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 text-[14px] font-semibold text-brand-navy">
                    {method.label}
                    {method.recommended && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-brand-blue">Recommended</span>}
                  </span>
                  <span className="mt-0.5 block text-[12.5px] leading-snug text-brand-body">{note}</span>
                </span>
              </button>
            );
          })}
          {errorBox}
        </div>
      ) : (
        <form onSubmit={verifyCode} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-brand-body text-[13px] lg:text-[14px] font-medium">6-digit code</span>
            <input
              ref={codeInput}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              disabled={busy === "verify"}
              aria-label="6-digit code"
              className="w-full rounded-xl border border-brand-stroke bg-brand-bg px-4 py-3.5 text-center text-[22px] font-semibold tracking-[0.4em] text-brand-navy outline-none focus:border-brand-blue/50 disabled:opacity-50"
            />
          </label>
          {errorBox}
          <button
            type="submit"
            disabled={busy === "verify" || code.length !== 6}
            className="w-full h-[44px] lg:h-[48px] rounded-xl bg-[#0A4FE8] text-white text-[14px] lg:text-[15px] font-medium flex items-center justify-center disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {busy === "verify" ? <Loader2 className="h-4 w-4 animate-spin" /> : "Verify and sign in"}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
            <button type="button" onClick={() => { setCodeFor(null); setError(null); }} className="inline-flex items-center gap-1.5 font-semibold text-brand-body hover:text-brand-navy">
              <ArrowLeft className="h-3.5 w-3.5" /> Use another option
            </button>
            <button
              type="button"
              disabled={resendIn > 0 || Boolean(busy)}
              onClick={() => void sendCode(codeFor)}
              className="font-semibold text-brand-blue disabled:text-brand-mute"
            >
              {resendIn > 0 ? `Send again in ${resendIn}s` : "Send a new code"}
            </button>
          </div>
        </form>
      )}

      <button type="button" onClick={() => onRestart()} className="self-center text-[13px] font-semibold text-brand-body hover:text-brand-navy">
        Back to sign in
      </button>
    </div>
  );
}
