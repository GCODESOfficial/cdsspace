import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { assertSafeUpload } from "@/lib/upload-security";
import { extractPdfText } from "@/lib/pricing/extract/pdf-text";
import { extractPdfTableText } from "@/lib/pdf-table-text";
import { dedupeProspects, parseProspectRows } from "@/lib/prospect-list-parser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 12 * 1024 * 1024;

/**
 * Reads a prospect list out of an uploaded PDF.
 *
 * Nothing is written here and the file is not kept. The text is pulled out,
 * read into rows, and handed straight back for the team to check: the import
 * itself goes through the ordinary prospect action once somebody has looked at
 * what it understood.
 *
 * Because the file is read and discarded rather than stored, a PDF carrying an
 * embedded attachment is allowed through. That is only safe on this footing,
 * and if this route ever starts keeping the file, that flag has to come off.
 */
/** Whether a reading of the file actually found companies in it. */
function readsAsProspects(text: string): boolean {
  if (!text.trim()) return false;
  return dedupeProspects(parseProspectRows(text).rows).length > 0;
}

export async function POST(req: NextRequest) {
  if (!assertTrustedMutationOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Untrusted request origin." }, { status: 403 });
  }
  const { denied, session } = await requireAdmin(req, "deals.prospects");
  if (denied || !session) return denied || NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ ok: false, error: "Choose a PDF to read." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: "That file is larger than 12MB." }, { status: 413 });
  }

  try {
    await assertSafeUpload(file, { allow: ["pdf"], maxBytes: MAX_BYTES, allowPdfAttachments: true });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "That file could not be accepted." },
      { status: 400 },
    );
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  let text = "";
  try {
    // A sheet exported to PDF loses its rows in the plain text reading, so the
    // table is rebuilt from the position of each word first. Plain text is the
    // fallback, for a PDF that is a list rather than a grid.
    text = await extractPdfTableText(bytes).catch(() => "");
    if (!readsAsProspects(text)) {
      const plain = await extractPdfText(bytes);
      if (readsAsProspects(plain) || !text.trim()) text = plain;
    }
  } catch (error) {
    console.error("[prospect-import] could not read the PDF:", error instanceof Error ? error.message : error);
    return NextResponse.json(
      { ok: false, error: "That PDF could not be read. If it is a scan, paste the list as text instead." },
      { status: 422 },
    );
  }

  if (!text.trim()) {
    return NextResponse.json(
      { ok: false, error: "There is no text in that PDF. A scanned page has to be pasted in as text." },
      { status: 422 },
    );
  }

  const reading = parseProspectRows(text);
  const rows = dedupeProspects(reading.rows);
  return NextResponse.json({
    ok: true,
    reading: { ...reading, rows, duplicates: reading.rows.length - rows.length },
  }, { headers: { "Cache-Control": "no-store" } });
}
