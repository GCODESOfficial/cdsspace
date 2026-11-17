"use client";

import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import ProposalDeckView, { ProposalKindProvider } from "@/components/proposal/ProposalDeck";
import type { ProposalDeck, ProposalKind } from "@/lib/proposal-deck";
import { useSelectedLanguage } from "@/lib/use-selected-language";

/**
 * The shared proposal in the reader's language.
 *
 * The page is served in English and this swaps in a translation once the
 * reader's choice is known, so the first paint is never blank and a client who
 * reads the deck in French downloads the PDF in French too. A translation that
 * fails leaves the English deck on screen rather than an error.
 */
export function LocalisedProposalDeck({
  deck,
  token,
  brandName,
  createdAt,
  coverUrl,
  kind = "standard",
}: {
  deck: ProposalDeck;
  token: string;
  brandName: string;
  createdAt: string;
  coverUrl: string | null;
  /** Standard deck or Christmas offer; decides the artwork on every slide. */
  kind?: ProposalKind;
}) {
  const lang = useSelectedLanguage();
  const [translated, setTranslated] = useState<ProposalDeck | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (lang === "en") { setTranslated(null); return; }
    let cancelled = false;
    setBusy(true);
    fetch(`/api/proposals/${token}/deck?lang=${encodeURIComponent(lang)}`, { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (response.ok && !cancelled) setTranslated(json.deck || null);
      })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [lang, token]);

  return (
    <div className="relative">
      {busy && (
        <p className="mb-3 inline-flex items-center gap-2 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-slate-500 shadow-sm">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0A4FE8]" /> Preparing your language
        </p>
      )}
      <ProposalKindProvider kind={kind}>
        <ProposalDeckView deck={translated || deck} brandName={brandName} createdAt={createdAt} coverUrl={coverUrl} />
      </ProposalKindProvider>
    </div>
  );
}

/** Downloads the proposal in whatever language is on screen. */
export function LocalisedProposalDownload({ token }: { token: string }) {
  const lang = useSelectedLanguage();
  const href = `/api/proposals/${token}/pdf${lang === "en" ? "" : `?lang=${encodeURIComponent(lang)}`}`;
  return (
    <a
      href={href}
      className="inline-flex h-11 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#0A4FE8] px-3 text-[12px] font-semibold text-white sm:h-9 sm:px-3.5 sm:text-[13px]"
    >
      <Download className="h-3.5 w-3.5" /> Download PDF
    </a>
  );
}
