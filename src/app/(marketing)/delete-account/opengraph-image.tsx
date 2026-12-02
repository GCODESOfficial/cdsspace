import { ImageResponse } from "next/og";
import { renderSolidBlueCard, OG_SIZE, OG_CONTENT_TYPE } from "@/lib/og/brand-card";
import { getOgFonts } from "@/lib/og/fonts";

export const runtime = "nodejs";
export const alt = "Close your CDS Space account - How deletion works";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function Image() {
  const fonts = getOgFonts();
  return new ImageResponse(
    await renderSolidBlueCard({
      eyebrow: "Your account",
      title: "Closing your account",
      description:
        "How to close a CDS Space account, what we keep, and how to ask for your data to be deleted.",
    }),
    { ...size, fonts },
  );
}
