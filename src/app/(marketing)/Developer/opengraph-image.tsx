import { ImageResponse } from "next/og";
import { renderSolidBlueCard, OG_SIZE, OG_CONTENT_TYPE } from "@/lib/og/brand-card";
import { getOgFonts } from "@/lib/og/fonts";

export const runtime = "nodejs";
export const alt = "CDS Space Developer API - Build on cMeet, Chat and Create Studio";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function Image() {
  const fonts = getOgFonts();
  return new ImageResponse(
    await renderSolidBlueCard({
      eyebrow: "Developer",
      title: "Build on our tools",
      description:
        "cMeet calls, Chat and Create Studio through one reviewed API key, scoped to what you need.",
    }),
    { ...size, fonts },
  );
}
