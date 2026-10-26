import { contentDisposition } from "@/lib/content-disposition";
import { NextRequest, NextResponse } from "next/server";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { readSignAsset } from "@/lib/create-platform/sign-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOKEN = /^[A-Za-z0-9_-]{24,120}$/;

/**
 * A finished, signed document behind its share link.
 *
 * The link is the stable, tokenised route for the document, and the file is
 * read through it rather than being handed out as a storage URL, so turning
 * sharing off actually turns it off.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN.test(token)) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const row = await glashMaybeOne<{ title: string; signed_path: string | null; signed_name: string | null; signed_at: string | null }>(
    `select title, signed_path, signed_name, signed_at::text
       from public.create_sign_documents
      where share_token = $1 and share_enabled = true and deleted_at is null and signed_path is not null`,
    [token],
  ).catch(() => null);
  if (!row?.signed_path) return NextResponse.json({ error: "Not found." }, { status: 404 });

  if (req.nextUrl.searchParams.get("meta") === "1") {
    return NextResponse.json({ title: row.title, signedAt: row.signed_at, fileName: row.signed_name });
  }

  const bytes = await readSignAsset(row.signed_path).catch(() => null);
  if (!bytes) return NextResponse.json({ error: "The document could not be read." }, { status: 502 });

  const download = req.nextUrl.searchParams.get("download") === "1";
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition(row.signed_name || "signed.pdf", download ? "attachment" : "inline"),
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}
