import { ImageResponse } from "next/og";
import { renderSolidBlueCard, OG_SIZE, OG_CONTENT_TYPE } from "@/lib/og/brand-card";
import { getOgFonts } from "@/lib/og/fonts";

export const runtime = "nodejs";
export const alt = "Invest in CDS Space - Vision, growth model and how to take part";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function Image() {
  const fonts = getOgFonts();
  return new ImageResponse(
    await renderSolidBlueCard({
      eyebrow: "Investors",
      title: "Own a part of CDS Space",
      description:
        "The vision, the growth model, and how to invest early in the home of best brands.",
    }),
    { ...size, fonts },
  );
}
