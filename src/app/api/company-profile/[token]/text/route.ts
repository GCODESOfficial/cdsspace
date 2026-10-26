import { NextRequest, NextResponse } from "next/server";
import { sharedCompanyProfile } from "@/lib/deal-company-profile";
import { canPrintLanguage, translatedProfilePages } from "@/lib/company-profile-text";
import { normalizeLang } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * The profile's words, in the language the reader chose.
 *
 * The pages themselves stay as they were designed; this is what lets the
 * reader follow them. Public, like the profile it belongs to, and reachable
 * only through the same share token.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const profile = await sharedCompanyProfile(token);
  if (!profile) return NextResponse.json({ ok: false, error: "Not found." }, { status: 404 });

  const lang = normalizeLang(req.nextUrl.searchParams.get("lang"));
  const result = await translatedProfilePages(profile, lang).catch(() => null);
  if (!result) return NextResponse.json({ ok: false, error: "The profile could not be read." }, { status: 502 });

  return NextResponse.json({
    ok: true,
    lang: result.lang,
    // Whether a translated copy can also be downloaded, so the page offers it
    // only where the document can actually be printed in that script.
    downloadable: canPrintLanguage(result.lang),
    pages: result.pages.map((text, index) => ({ page: index + 1, text })),
  });
}
