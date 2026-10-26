import { contentDisposition } from "@/lib/content-disposition";
import { NextRequest, NextResponse } from "next/server";
import { getCreateActorFromRequest } from "@/lib/create-platform/session";
import { getSignDocument, readSignAsset } from "@/lib/create-platform/sign-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Streams a document to the person it belongs to.
 *
 * Ownership is checked here rather than handed out as a storage link, because
 * a contract is exactly the kind of file that must not be readable by whoever
 * happens to end up holding a URL.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; kind: string }> }) {
  const actor = await getCreateActorFromRequest(req);
  if (!actor) return NextResponse.json({ error: "Sign in to use Create." }, { status: 401 });
  const { id, kind } = await params;
  if (kind !== "source" && kind !== "signed") return NextResponse.json({ error: "Not found." }, { status: 404 });

  const found = await getSignDocument(actor, id).catch(() => null);
  if (!found) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const path = kind === "signed" ? found.row.signed_path : found.row.source_path;
  if (!path) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const bytes = await readSignAsset(path).catch(() => null);
  if (!bytes) return NextResponse.json({ error: "The file could not be read." }, { status: 502 });

  const isPdf = kind === "signed" || found.document.sourceKind === "pdf";
  const download = req.nextUrl.searchParams.get("download") === "1";
  const name = kind === "signed"
    ? found.row.signed_name || "signed.pdf"
    : found.row.source_name || "document";

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": isPdf ? "application/pdf" : "image/png",
      "Content-Disposition": contentDisposition(name, download ? "attachment" : "inline"),
      // Another account's contract must not sit in a shared browser cache.
      "Cache-Control": "private, no-store, max-age=0",
      Vary: "Cookie",
    },
  });
}
