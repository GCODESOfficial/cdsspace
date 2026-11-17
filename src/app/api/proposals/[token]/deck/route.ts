/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextResponse } from "next/server";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { normalizeDeck, proposalKind, type ProposalDeck } from "@/lib/proposal-deck";
import { translateDeck } from "@/lib/proposal-translate";
import { normalizeLang } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** The shared proposal, rendered in the language the client is reading in. */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(token)) return NextResponse.json({ error: "Proposal not found." }, { status: 404 });
  const lang = normalizeLang(new URL(req.url).searchParams.get("lang"));

  const proposal = await glashMaybeOne<{ brand_name: string; focus_area: string; title: string; deck: ProposalDeck; kind: string }>(
    `select brand_name, focus_area, title, deck, kind from public.deal_proposals
      where public_token = $1 and status in ('ready','sent','accepted')`,
    [token],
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
