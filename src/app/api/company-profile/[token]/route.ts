import { NextRequest, NextResponse } from "next/server";
import { contentDisposition } from "@/lib/content-disposition";
import { companyProfileBytes, sharedCompanyProfile } from "@/lib/deal-company-profile";
import { rangeResponse } from "@/lib/http-range";
import { canPrintLanguage, translatedProfilePages } from "@/lib/company-profile-text";
import { buildTranslatedProfilePdf, translatedProfileFileName } from "@/lib/company-profile-pdf";
import { normalizeLang } from "@/lib/translate-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The company profile behind its share link.
 *
 * The token is the permanent address and is checked on every read, so the file
 * is reachable for exactly as long as sharing is on and never as a storage
 * URL that would outlive it.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const profile = await sharedCompanyProfile(token);
  if (!profile) return NextResponse.json({ error: "Not found." }, { status: 404 });

  // A reader in another language can keep the profile in that language. It is
  // a plain CDS-branded edition of the same content, not the designed document
  // restyled, because the original's words are set into its artwork.
  const lang = normalizeLang(req.nextUrl.searchParams.get("lang"));
  if (lang !== "en" && canPrintLanguage(lang)) {
    const translated = await translatedProfilePages(profile, lang).catch(() => null);
    if (translated) {
      const pdf = buildTranslatedProfilePdf({ pages: translated.pages, lang, sourceName: profile.file_name });
      return new NextResponse(new Uint8Array(pdf), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": contentDisposition(
            translatedProfileFileName(lang),
            req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline",
          ),
          "Cache-Control": "private, max-age=3600",
        },
      });
    }
  }

  const bytes = await companyProfileBytes(profile).catch(() => null);
  if (!bytes) return NextResponse.json({ error: "The profile could not be read." }, { status: 502 });

  // Served as a range-capable file so a reader can fetch the page it is
  // showing rather than the whole document before showing anything.
  const range = rangeResponse({
    bytes,
    rangeHeader: req.headers.get("range"),
    contentType: "application/pdf",
    disposition: contentDisposition(
      profile.file_name,
      req.nextUrl.searchParams.get("download") === "1" ? "attachment" : "inline",
    ),
    // Changes whenever the uploaded file changes, so a client cache keyed on
    // it drops the old pages automatically.
    etag: `"${profile.storage_path.split("/").pop()}-${bytes.byteLength}"`,
    cacheControl: "private, max-age=3600",
  });

  if (req.headers.get("if-none-match") === range.headers.ETag) {
    return new NextResponse(null, { status: 304, headers: range.headers });
  }

  return new NextResponse(range.status === 416 ? null : new Uint8Array(range.body), {
    status: range.status,
    headers: range.headers,
  });
}
