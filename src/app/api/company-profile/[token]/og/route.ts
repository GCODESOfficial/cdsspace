import { NextResponse } from "next/server";
import sharp from "sharp";
import { companyProfilePageBytes, sharedCompanyProfile } from "@/lib/deal-company-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The pale surface the profile is read on.
 *
 * Not the brand blue: this profile's own cover is brand blue, so on blue it
 * vanished into the background and the card read as an empty rectangle. The
 * document has to sit on something it contrasts with.
 */
const BACKGROUND = { r: 245, g: 248, b: 255 };
const WIDTH = 1200;
const HEIGHT = 630;

/**
 * The link preview for a shared company profile.
 *
 * Chat apps and social platforms want a wide card, and the profile's cover is
 * a portrait page, so pasting the page straight in would be letterboxed and
 * cropped unpredictably. This sets the cover on the brand colour at the size
 * every platform expects, so the link shows the profile rather than the site's
 * generic image.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const profile = await sharedCompanyProfile(token);
  if (!profile) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const cover = await companyProfilePageBytes(profile, 1);
  if (!cover) return NextResponse.json({ error: "Not found." }, { status: 404 });

  try {
    // The page is fitted whole, never cropped: a profile cover carries the
    // mark and the title, and losing either to a crop defeats the point.
    const page = await sharp(cover)
      .resize({ height: HEIGHT - 72, fit: "inside", withoutEnlargement: false })
      .toBuffer();

    const card = await sharp({
      create: { width: WIDTH, height: HEIGHT, channels: 3, background: BACKGROUND },
    })
      .composite([{ input: page, gravity: "center" }])
      .png()
      .toBuffer();

    return new NextResponse(new Uint8Array(card), {
      headers: {
        "Content-Type": "image/png",
        "Content-Length": String(card.byteLength),
        // Crawlers cache these hard anyway, and the address changes with the
        // render, so it can be kept for a long time.
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch {
    return NextResponse.json({ error: "The preview could not be built." }, { status: 500 });
  }
}
