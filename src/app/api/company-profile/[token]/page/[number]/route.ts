import { NextRequest, NextResponse } from "next/server";
import { companyProfilePageBytes, sharedCompanyProfile } from "@/lib/deal-company-profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One page of the shared company profile, as an image.
 *
 * This is what makes the profile open at once: a reader asks for the page it
 * is about to show rather than the whole document. The pages are immutable
 * for a given render, so they can be cached hard; replacing the profile
 * renders a new set under a new version and the old addresses stop resolving.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string; number: string }> }) {
  const { token, number } = await params;
  const page = Number(number);
  if (!Number.isInteger(page) || page < 1) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const profile = await sharedCompanyProfile(token);
  if (!profile) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const bytes = await companyProfilePageBytes(profile, page);
  if (!bytes) return NextResponse.json({ error: "Not found." }, { status: 404 });

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.byteLength),
      // The page cannot change under this address, so it is kept for a year.
      "Cache-Control": "private, max-age=31536000, immutable",
      ETag: `"${profile.pages_version}-${page}"`,
    },
  });
}
