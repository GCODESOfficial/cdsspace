/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { CalendarCheck } from "lucide-react";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getSupabaseAdmin } from "@/lib/supabase";
import { normalizeDeck, proposalKind } from "@/lib/proposal-deck";
import { LocalisedProposalDeck, LocalisedProposalDownload } from "@/components/proposal/LocalisedProposal";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { locateProposalVisit, recordProposalVisit } from "@/lib/proposal-views";
import { ProposalViewBeacon } from "@/components/proposal/ProposalViewBeacon";

export const dynamic = "force-dynamic";

/**
 * What the link says when it is pasted into a chat.
 *
 * The card itself is drawn by ./opengraph-image.tsx from this proposal's own
 * deck; Next.js attaches that route's URL to both OG and Twitter, so the
 * preview shows the proposal's first page rather than the house card. The
 * title and the line beside it are the deck's own, so the three parts of the
 * preview agree with each other.
 *
 * A proposal is addressed to one company and is reached by an unguessable
 * token, so it is kept out of search results.
 */
export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const url = `https://cdsspace.pro/proposal/${token}`;
  const proposal = /^[0-9a-f-]{36}$/i.test(token)
    ? await glashMaybeOne<{ brand_name: string; title: string; focus_area: string; deck: unknown; kind: string }>(
        `select brand_name,title,focus_area,deck,kind from public.deal_proposals
          where public_token=$1 and status in ('ready','sent','viewed','accepted')`,
        [token],
      ).catch(() => null)
    : null;

  if (!proposal) {
    return { title: "Proposal - CDS Space", alternates: { canonical: url }, robots: { index: false, follow: false } };
  }

  const deck = normalizeDeck(proposal.deck, {
    brandName: proposal.brand_name,
    focusArea: proposal.focus_area,
    title: proposal.title,
    kind: proposalKind(proposal.kind),
  });
  const title = `${deck.cover.title || proposal.brand_name} - proposal from CDS Space`;
  const description = deck.cover.subtitle || `A proposal prepared for ${proposal.brand_name} by CDS Space.`;

  return {
    title,
    description,
    alternates: { canonical: url },
    robots: { index: false, follow: false },
    openGraph: { title, description, url, siteName: "CDS Space", type: "article" },
    twitter: { card: "summary_large_image", title, description },
  };
}

type ProposalRow = {
  id: string;
  public_token: string;
  brand_name: string;
  title: string;
  focus_area: string;
  cover_storage_path: string | null;
  deck: unknown;
  kind: string;
  created_at: string;
};

export default async function PublicDealProposalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(token)) notFound();
  const proposal = await glashMaybeOne<ProposalRow>(
    `select id,public_token,brand_name,title,focus_area,cover_storage_path,deck,kind,created_at
       from public.deal_proposals
      where public_token=$1 and status in ('ready','sent','viewed','accepted')`,
    [token],
  );
  if (!proposal) notFound();

  // Every opening is recorded with its device; only the client's own count.
  // A link-preview bot (the link pasted into WhatsApp, Slack...) and anyone
  // signed in to CDS Space are kept apart, so neither inflates the views nor
  // moves the proposal to "Viewed".
  const [requestHeaders, cookieStore] = await Promise.all([headers(), cookies()]);
  const visit = await recordProposalVisit({
    proposalId: proposal.id,
    headers: requestHeaders,
    cookie: (name) => cookieStore.get(name)?.value,
  }).catch(() => ({ visitId: null, kind: "client" as const, ip: "" }));

  if (visit.kind === "client") {
    // A client opening the link is the signal that moves the funnel forward.
    await glashQuery(
      `update public.deal_proposals
          set view_count=view_count+1, last_viewed_at=now(),
              first_viewed_at=coalesce(first_viewed_at, now()),
              stage=case when stage in ('sent','ready') then 'viewed' else stage end
        where id=$1`,
      [proposal.id],
    ).catch(() => undefined);
    await glashQuery(
      `insert into public.deal_proposal_events (proposal_id,event_type,detail,metadata) values ($1,'viewed','Proposal link opened',$2::jsonb)`,
      [proposal.id, JSON.stringify({ visit_id: visit.visitId })],
    ).catch(() => undefined);
  }
  // Where it was opened from is looked up after the page has gone out.
  if (visit.visitId) {
    const visitId = visit.visitId;
    after(() => locateProposalVisit(visitId, visit.ip));
  }

  let coverUrl = "";
  if (proposal.cover_storage_path) {
    const storage = getSupabaseAdmin() as any;
    const { data } = await storage.storage.from("deals-assets").createSignedUrl(proposal.cover_storage_path, 3600);
    coverUrl = data?.signedUrl || "";
  }

  const kind = proposalKind(proposal.kind);
  const deck = normalizeDeck(proposal.deck, {
    brandName: proposal.brand_name,
    focusArea: proposal.focus_area,
    title: proposal.title,
    kind,
  });

  return (
    <main className="min-h-screen bg-[#EEF3FC] text-[#07133B]">
      {/* One row at every width. The mark identifies us without spelling the
          name out, and the two actions stay on one line: the mobile stylesheet
          sets white-space: normal on rounded links, which is what used to
          break "Download PDF" across two lines and turn the bar into a block
          taller than the proposal's own cover. The 44px height on a phone is
          the touch target that same stylesheet asks for, so it is written here
          rather than being silently overridden. */}
      <nav className="sticky top-0 z-10 border-b border-slate-200/80 bg-white/95 px-3 py-2.5 backdrop-blur sm:px-5 sm:py-3">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3">
          <Link href="/" aria-label="CDS Space" className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {/* The ordinary mark is drawn in white for dark backgrounds, which
                is invisible on this white bar; this is the same mark in the
                brand's navy. */}
            <img src="/mlogo-dark.svg" alt="CDS Space" className="h-5 w-auto sm:h-6" />
          </Link>
          <div className="flex shrink-0 items-center gap-2">
            {/* Relative, and carrying the proposal token, so the booking that
                comes back can be tied to this proposal on both surfaces. */}
            <Link
              href={`/consultation?proposal=${proposal.public_token}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-blue-200 bg-white px-3 text-[12px] font-semibold text-[#0A4FE8] transition hover:border-[#0A4FE8] hover:bg-blue-50 sm:h-9 sm:px-3.5 sm:text-[13px]"
            >
              <CalendarCheck className="h-3.5 w-3.5" />
              Kickoff meet
            </Link>
            <LocalisedProposalDownload token={proposal.public_token} />
          </div>
        </div>
      </nav>

      <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 sm:py-10">
        {visit.visitId && visit.kind !== "preview" && <ProposalViewBeacon token={proposal.public_token} visitId={visit.visitId} />}
        <LocalisedProposalDeck deck={deck} token={proposal.public_token} brandName={proposal.brand_name} createdAt={proposal.created_at} coverUrl={coverUrl || null} kind={kind} />
        <footer className="py-10 text-center text-sm text-slate-500">
          Prepared by CDS Space Branding Agency · cdsspace.pro
        </footer>
      </div>
    </main>
  );
}
