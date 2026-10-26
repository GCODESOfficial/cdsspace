"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2 } from "lucide-react";
import { DEVELOPER_PRODUCTS, DEVELOPER_TIERS } from "@/lib/developer-api";

/**
 * The API access application.
 *
 * Everything a reviewer needs to make a decision is asked for here, because
 * the alternative is a thread of follow-up emails: who they are, what they
 * build, which tools they want and what they intend to do with them.
 */
export function DeveloperApiApplication() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [products, setProducts] = useState<string[]>([]);

  const toggle = (key: string) => {
    setMessage(null);
    setProducts((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]);
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!products.length) {
      setMessage("Choose at least one API.");
      return;
    }
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/public/developer/applications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: data.get("name"),
          email: data.get("email"),
          company: data.get("company"),
          website: data.get("website"),
          roleDescription: data.get("roleDescription"),
          useCase: data.get("useCase"),
          expectedMonthlyCalls: Number(data.get("expectedMonthlyCalls") || 0),
          products,
        }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The request could not be sent.");
      form.reset();
      setProducts([]);
      setDone(true);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The request could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <section id="apply" className="relative mx-auto max-w-5xl scroll-mt-28 rounded-3xl border border-emerald-200 bg-emerald-50 p-8 text-center">
        <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" />
        <h2 className="mt-4 text-xl font-semibold text-[#07133B]">Request received</h2>
        <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-600">
          We review each request by hand and email your key to the address you gave us.
        </p>
        <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-slate-600">
          Create a CDS Space account on that same address and the key appears in your dashboard, where you can
          rotate it yourself if it is ever exposed.
        </p>
        <Link
          href="/signup"
          className="mt-5 inline-flex h-11 items-center rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white transition hover:bg-[#083FC0]"
        >
          Create your account
        </Link>
      </section>
    );
  }

  const field = "h-12 w-full rounded-xl border border-slate-200 bg-white px-4 text-sm text-[#07133B] outline-none transition focus:border-[#0A4FE8] focus:ring-4 focus:ring-blue-50";
  const area = "min-h-28 w-full resize-y rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm leading-6 text-[#07133B] outline-none transition focus:border-[#0A4FE8] focus:ring-4 focus:ring-blue-50";
  const label = "mb-1.5 block text-xs font-semibold text-slate-600";

  return (
    <section id="apply" className="relative mx-auto max-w-5xl scroll-mt-28 rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-9">
      <h2 className="text-2xl font-semibold tracking-tight text-[#07133B]">Request API access</h2>
      <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
        Tell us what you are building. We reply by email with a key and the plan it is on. Use an address you can
        open a CDS Space account with: that account is where you will manage, rotate and revoke the key.
      </p>

      <form onSubmit={submit} className="mt-7 space-y-5">
        <div>
          <span className={label}>Which APIs do you want?</span>
          <div className="grid gap-3 sm:grid-cols-3">
            {DEVELOPER_PRODUCTS.map((product) => {
              const picked = products.includes(product.key);
              return (
                <button
                  key={product.key}
                  type="button"
                  onClick={() => toggle(product.key)}
                  aria-pressed={picked}
                  className={`rounded-2xl border p-4 text-left transition ${picked ? "border-[#0A4FE8] bg-blue-50" : "border-slate-200 bg-white hover:border-blue-200"}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#07133B]">{product.name}</span>
                    <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md border ${picked ? "border-[#0A4FE8] bg-[#0A4FE8] text-white" : "border-slate-300"}`}>
                      {picked && <CheckCircle2 className="h-3.5 w-3.5" />}
                    </span>
                  </span>
                  <span className="mt-2 block text-xs leading-5 text-slate-500">{product.tagline}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <label className="block">
            <span className={label}>Your name</span>
            <input name="name" required minLength={2} maxLength={120} autoComplete="name" className={field} placeholder="Ada Lovelace" />
          </label>
          <label className="block">
            <span className={label}>Work email</span>
            <input name="email" type="email" required maxLength={254} autoComplete="email" className={field} placeholder="you@company.com" />
          </label>
          <label className="block">
            <span className={label}>Company or project</span>
            <input name="company" required minLength={2} maxLength={180} autoComplete="organization" className={field} placeholder="Northwind Logistics" />
          </label>
          <label className="block">
            <span className={label}>Website <span className="font-normal normal-case text-slate-400">(optional)</span></span>
            <input name="website" type="url" maxLength={500} autoComplete="url" className={field} placeholder="https://company.com" />
          </label>
        </div>

        <label className="block max-w-3xl">
          <span className={label}>What does your company do?</span>
          <textarea name="roleDescription" required minLength={20} maxLength={2000} rows={3} className={area} placeholder="We run last-mile delivery across three states and handle support for about 40,000 customers a month." />
        </label>

        <label className="block max-w-3xl">
          <span className={label}>Why do you want the API, and what will you build with it?</span>
          <textarea name="useCase" required minLength={20} maxLength={5000} rows={5} className={area} placeholder="We want to start a cMeet call from inside our driver app when a delivery is disputed, so the rider and the customer can talk without leaving the app." />
        </label>

        <label className="block sm:max-w-xs">
          <span className={label}>Requests a month you expect <span className="font-normal normal-case text-slate-400">(optional)</span></span>
          <input name="expectedMonthlyCalls" type="number" min={0} max={10000000} className={field} placeholder="5000" />
        </label>

        <div className="max-w-3xl rounded-2xl border border-slate-200 bg-[#F7F9FC] p-4">
          <p className="text-xs font-semibold text-slate-600">Plans</p>
          <ul className="mt-2 space-y-1.5">
            {DEVELOPER_TIERS.map((tier) => (
              <li key={tier.key} className="text-xs leading-5 text-slate-500">
                <span className="font-semibold text-[#07133B]">{tier.name}</span> · {tier.blurb}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] leading-4 text-slate-400">
            We set the plan when we review your request. Tell us above if you expect to need the higher rate.
          </p>
        </div>

        {message && <p role="alert" className="text-sm font-medium text-red-600">{message}</p>}

        <button
          type="submit"
          disabled={busy}
          className="inline-flex h-12 items-center gap-2 rounded-xl bg-[#0A4FE8] px-6 text-sm font-semibold text-white transition hover:bg-[#083FC0] disabled:opacity-60"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {busy ? "Sending" : "Request API access"}
        </button>
      </form>
    </section>
  );
}
