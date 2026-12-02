import { ImageResponse } from "next/og";
import { renderSolidBlueCard, OG_SIZE, OG_CONTENT_TYPE } from "@/lib/og/brand-card";
import { getOgFonts } from "@/lib/og/fonts";

export const runtime = "nodejs";
export const alt = "cMeet API - Voice, video and live translation for your product";
export const size = OG_SIZE;
export const contentType = OG_CONTENT_TYPE;

export default async function Image() {
  const fonts = getOgFonts();
  return new ImageResponse(
    await renderSolidBlueCard({
      eyebrow: "cMeet API",
      title: "Real-time calls in your product",
      description:
        "Secure WebRTC voice and video, ringing, host controls and live translation, behind scoped keys.",
    }),
    { ...size, fonts },
  );
}
