/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getSupabaseAdmin } from "@/lib/supabase";
import { buildDealProposalPdf, dealProposalFileName, type DealProposalDocument } from "@/lib/deal-proposal-pdf";
import { normalizeDeck, proposalKind } from "@/lib/proposal-deck";
import { translateDeck, translateProposalHeading } from "@/lib/proposal-translate";
import { normalizeLang } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(token)) return new NextResponse("Proposal not found", { status: 404 });
  const proposal = await glashMaybeOne<DealProposalDocument & { cover_storage_path: string | null; cover_mime_type: string | null }>(
    `select * from public.deal_proposals where public_token=$1 and status in ('ready','sent','accepted')`, [token],
  );
  if (!proposal) return new NextResponse("Proposal not found", { status: 404 });
  let cover: { bytes: Uint8Array; mime: string } | null = null;
  if (proposal.cover_storage_path) {
    const storage = getSupabaseAdmin() as any;
    const { data } = await storage.storage.from("deals-assets").download(proposal.cover_storage_path);
    if (data) cover = { bytes: new Uint8Array(await (data as Blob).arrayBuffer()), mime: proposal.cover_mime_type || "image/webp" };
  }
  const deck = normalizeDeck((proposal as any).deck, { brandName: proposal.brand_name, focusArea: proposal.focus_area, title: proposal.title, kind: proposalKind((proposal as any).kind) });
  await glashQuery(
    `insert into public.deal_proposal_events (proposal_id,event_type,detail)
     select id,'downloaded','Client downloaded the PDF' from public.deal_proposals where public_token=$1`,
    [token],
  ).catch(() => undefined);
  // The download is produced in the language the reader is viewing in, so a
  // client never saves a document in a language they did not choose.
  const lang = normalizeLang(new URL(req.url).searchParams.get("lang"));
  const [localisedDeck, heading] = await Promise.all([
    translateDeck(deck, lang),
    translateProposalHeading({ title: proposal.title, focus_area: proposal.focus_area }, lang),
  ]);
  const pdf = await buildDealProposalPdf({ ...proposal, ...heading, deck: localisedDeck }, cover);
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${dealProposalFileName(proposal)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
