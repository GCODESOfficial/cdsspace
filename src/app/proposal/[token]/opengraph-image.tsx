/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * The link preview for a shared proposal.
 *
 * Next.js serves this at /proposal/<token>/opengraph-image, a stable route on
 * our own domain that carries no storage URL, no database id and nothing
 * signed, so it can be pasted anywhere the proposal link goes. It is drawn
 * from the proposal's own deck, which means it exists from the moment the
 * proposal does and follows every later edit to the cover without anyone
 * regenerating anything.
 *
 * Anyone holding the token can already read the whole proposal, so the cover
 * carries nothing the page does not. A token that does not resolve gets the
 * house card rather than a 404, because a preview is also what a stale link
 * looks like in a chat.
 */
import { ImageResponse } from "next/og";
import { OG_SIZE, OG_CONTENT_TYPE, renderSolidBlueCard } from "@/lib/og/brand-card";
import { renderProposalCoverCard } from "@/lib/og/proposal-cover-card";
import { getOgFonts } from "@/lib/og/fonts";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { normalizeDeck, proposalKind } from "@/lib/proposal-deck";
import { renderProposalArt } from "@/lib/proposal-art";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const alt = "CDS Space proposal";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;
// Rendered on demand and held, so the first crawler to reach a freshly sent
// link pays for the render and the rest are served from cache.
export const revalidate = 300;

type Row = {
  brand_name: string;
  title: string;
  focus_area: string;
  cover_storage_path: string | null;
  deck: unknown;
  kind: string;
  created_at: string;
};

function formatDate(value?: string): string {
  const date = value ? new Date(value) : new Date();
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

/** The uploaded cover as bytes, so no signed URL ever leaves the server. */
async function coverDataUri(path: string | null): Promise<string | null> {
  if (!path) return null;
  try {
    const storage = getSupabaseAdmin() as any;
    const { data } = await storage.storage.from("deals-assets").download(path);
    if (!data) return null;
    const buffer = Buffer.from(await data.arrayBuffer());
    // Satori reads the bytes, so the type only has to be right enough for the
    // decoder; a cover is uploaded as one of these three.
    const type = /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg";
    return `data:${type};base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  }
}

export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const fonts = getOgFonts();
  const { token } = await params;

  const proposal = /^[0-9a-f-]{36}$/i.test(token)
    ? await glashMaybeOne<Row>(
        `select brand_name,title,focus_area,cover_storage_path,deck,kind,created_at
           from public.deal_proposals
          where public_token=$1 and status in ('ready','sent','viewed','accepted')`,
        [token],
      ).catch(() => null)
    : null;

  if (!proposal) {
    return new ImageResponse(renderSolidBlueCard({ title: "Proposal", description: "This proposal link is no longer open.", showDomain: true }), { ...size, fonts });
  }

  const deck = normalizeDeck(proposal.deck, {
    brandName: proposal.brand_name,
    focusArea: proposal.focus_area,
    title: proposal.title,
    kind: proposalKind(proposal.kind),
  });

  const [cover, map] = await Promise.all([
    coverDataUri(proposal.cover_storage_path),
    // The map is drawn at its own 1920x532 proportion so it is not stretched
    // into a card that is a different shape from the slide.
    renderProposalArt("worldMap", OG_SIZE.width, Math.round((OG_SIZE.width * 532) / 1920)).catch(() => null),
  ]);

  return new ImageResponse(
    renderProposalCoverCard({
      title: deck.cover.title || proposal.brand_name,
      subtitle: deck.cover.subtitle || "",
      preparedFor: deck.cover.prepared_for || proposal.brand_name,
      dateLabel: formatDate(proposal.created_at),
      mapDataUri: map ? `data:image/png;base64,${map.toString("base64")}` : null,
      coverDataUri: cover,
    }),
    { ...size, fonts },
  );
}
