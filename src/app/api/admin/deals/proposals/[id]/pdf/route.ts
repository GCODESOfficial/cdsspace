/* eslint-disable @typescript-eslint/no-explicit-any */
import { contentDisposition } from "@/lib/content-disposition";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { getSupabaseAdmin } from "@/lib/supabase";
import { buildDealProposalPdf, dealProposalFileName, type DealProposalDocument } from "@/lib/deal-proposal-pdf";
import { normalizeDeck, proposalKind } from "@/lib/proposal-deck";
import { translateDeck, translateProposalHeading } from "@/lib/proposal-translate";
import { normalizeLang } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireAdmin(req, "deals.proposals");
  if (denied) return denied;
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid proposal." }, { status: 400 });
  const proposal = await glashMaybeOne<DealProposalDocument & { cover_storage_path: string | null; cover_mime_type: string | null }>(
    `select * from public.deal_proposals where id=$1`, [id],
  );
  if (!proposal) return NextResponse.json({ error: "Proposal not found." }, { status: 404 });
  let cover: { bytes: Uint8Array; mime: string } | null = null;
  if (proposal.cover_storage_path) {
    const storage = getSupabaseAdmin() as any;
    const { data } = await storage.storage.from("deals-assets").download(proposal.cover_storage_path);
    if (data) cover = { bytes: new Uint8Array(await (data as Blob).arrayBuffer()), mime: proposal.cover_mime_type || "image/webp" };
  }
  const deck = normalizeDeck((proposal as any).deck, { brandName: proposal.brand_name, focusArea: proposal.focus_area, title: proposal.title, kind: proposalKind((proposal as any).kind) });
  // The download is produced in the language the reader is viewing in, so a
  // client never saves a document in a language they did not choose.
  const lang = normalizeLang(req.nextUrl.searchParams.get("lang"));
  const [localisedDeck, heading] = await Promise.all([
    translateDeck(deck, lang),
    translateProposalHeading({ title: proposal.title, focus_area: proposal.focus_area }, lang),
  ]);
  const pdf = await buildDealProposalPdf({ ...proposal, ...heading, deck: localisedDeck }, cover);
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition(dealProposalFileName(proposal), "attachment"),
      "Cache-Control": "private, no-store",
    },
  });
}
