/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { normalizeDeck, proposalKind, type ProposalDeck } from "@/lib/proposal-deck";
import { translateDeck } from "@/lib/proposal-translate";
import { normalizeLang } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The deck a reader sees, in the language they are reading in. The stored
 * proposal stays in English: this is a rendering of it, so editing and the
 * saved source are never translated by accident.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireAdmin(req, "deals.proposals");
  if (denied) return denied;

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Invalid proposal." }, { status: 400 });
  const lang = normalizeLang(req.nextUrl.searchParams.get("lang"));

  const proposal = await glashMaybeOne<{ brand_name: string; focus_area: string; title: string; deck: ProposalDeck; kind: string }>(
    `select brand_name, focus_area, title, deck, kind from public.deal_proposals where id = $1`,
    [id],
  );
  if (!proposal) return NextResponse.json({ error: "Proposal not found." }, { status: 404 });

  const deck = normalizeDeck((proposal as any).deck, {
    brandName: proposal.brand_name,
    focusArea: proposal.focus_area,
    title: proposal.title,
    kind: proposalKind(proposal.kind),
  });
  if (lang === "en") return NextResponse.json({ ok: true, lang, deck });
  return NextResponse.json({ ok: true, lang, deck: await translateDeck(deck, lang) });
}
