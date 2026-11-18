"use client";

/**
 * "Find an address", wherever an email is being sent.
 *
 * One button, shared by every surface that sends mail, because the work is the
 * same everywhere: read what the company published, then build the addresses
 * it probably has and ask its own mail server about each one.
 *
 * The two kinds are shown apart and neither is used without being chosen. An
 * address read off a contact page is a fact; one built from a pattern is an
 * inference, and the moment they are mixed together somebody sends a proposal
 * to a mailbox that never existed.
 */

import { useState } from "react";
import { Loader2, Search } from "lucide-react";

type FoundEmail = { email: string; source_url: string; kind: string; channel: string; on_domain: boolean };
type GuessedEmail = { email: string; basis: string; kind: "role" | "person"; state: "valid" | "unknown"; detail: string };

export function FindEmailButton({ domain, companyName, people, known, onPick, label = "Find email addresses", className = "" }: {
  /** The company's website or domain. Without one there is nothing to search. */
  domain: string | null | undefined;
  companyName?: string | null;
  /** People known to work there, for building their likely addresses. */
  people?: Array<{ full_name: string; job_title?: string | null }>;
  /** Addresses already in hand, so a check is not spent confirming them. */
  known?: string[];
  /** Called with an address the person chose. */
  onPick: (email: string) => void;
  label?: string;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ found: FoundEmail[]; guesses: GuessedEmail[]; note: string; visited: string[] } | null>(null);
  const [used, setUsed] = useState<string[]>([]);

  const search = async () => {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const response = await fetch("/api/admin/email-finder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, company_name: companyName || "", people: people || [], known: known || [] }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.ok) throw new Error(json.error || "The search could not be completed.");
      setResult({ found: json.found || [], guesses: json.guesses || [], note: json.note || "", visited: json.visited || [] });
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : "The search could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  const pick = (email: string) => {
    setUsed((current) => (current.includes(email) ? current : [...current, email]));
    onPick(email);
  };

  return (
    <div className={className}>
      <button
        type="button"
        onClick={search}
        disabled={busy || !domain}
        title={domain ? undefined : "Add the company website first"}
        className="inline-flex h-10 items-center gap-2 rounded-xl border border-[#0A4FE8] px-3 text-sm font-semibold text-[#0A4FE8] hover:bg-[#0A4FE8]/5 disabled:opacity-50"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
        {busy ? "Searching..." : label}
      </button>

      {busy && (
        <p className="mt-1.5 text-xs text-slate-500">
          Reading their site and asking their mail server about the addresses they are likely to have. This takes up to a minute.
        </p>
      )}

      {error && <p className="mt-1.5 text-xs text-rose-600">{error}</p>}

      {result && !busy && (
        <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          {result.found.length > 0 ? (
            <>
              <p className="text-xs font-semibold text-slate-600">
                Published on their own pages
              </p>
              <ul className="mt-1.5 space-y-1">
                {result.found.map((entry) => (
                  <li key={entry.email} className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <button
                      type="button"
                      onClick={() => pick(entry.email)}
                      disabled={used.includes(entry.email)}
                      className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#0A4FE8] disabled:opacity-50"
                    >
                      {used.includes(entry.email) ? "Added" : "Use"}
                    </button>
                    <span className="font-semibold text-[#07133B]">{entry.email}</span>
                    <a href={entry.source_url} target="_blank" rel="noopener noreferrer" className="break-all text-[#0A4FE8]">{entry.source_url}</a>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-xs text-slate-500">
              Nothing published across {result.visited.length} page{result.visited.length === 1 ? "" : "s"} of their site.
            </p>
          )}

          {result.guesses.length > 0 && (
            <div className="mt-3 border-t border-slate-200 pt-2.5">
              <p className="text-xs font-semibold text-slate-600">Likely addresses</p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {result.note || "Built from the usual mailbox names and the people we found."}
              </p>
              <ul className="mt-2 space-y-1">
                {result.guesses.map((guess) => (
                  <li key={guess.email} className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <button
                      type="button"
                      onClick={() => pick(guess.email)}
                      disabled={used.includes(guess.email)}
                      className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#0A4FE8] disabled:opacity-50"
                    >
                      {used.includes(guess.email) ? "Added" : "Use"}
                    </button>
                    <span className="font-semibold text-[#07133B]">{guess.email}</span>
                    {guess.state === "valid" ? (
                      <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] text-emerald-700">their mail server accepted it</span>
                    ) : (
                      <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-700">unconfirmed</span>
                    )}
                    <span className="text-[11px] text-slate-500">{guess.basis}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.found.length === 0 && result.guesses.length === 0 && (
            <p className="mt-1 text-xs text-slate-500">Nothing could be found or confirmed for this domain.</p>
          )}
        </div>
      )}
    </div>
  );
}
