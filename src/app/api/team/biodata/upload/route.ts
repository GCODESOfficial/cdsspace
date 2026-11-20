import { NextRequest, NextResponse } from "next/server";

import { getTeamSession } from "@/lib/team-auth";
import { attachBiodataFile, readOwnBiodata, missingFrom, biodataIsComplete } from "@/lib/team-biodata";
import {
  removeBiodataImage,
  storeBiodataImage,
  storeDrawnSignature,
  UploadSecurityError,
} from "@/lib/team-biodata-storage";

/**
 * The passport photograph and the signature.
 *
 * Files are sent the moment they are chosen rather than held in the page
 * until the form is submitted. A half-filled biodata form can sit open for
 * days, and a file kept in the browser for that long is lost on the first
 * refresh. The server holds the bytes; the form holds a path.
 *
 * The record is read first so the previous image can be removed once the new
 * one is safely in place. Replacing a passport photograph three times should
 * not leave three photographs of somebody in storage for good.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const form = await req.formData();
    const kind = String(form.get("kind") || "");
    if (kind !== "passport" && kind !== "signature") {
      return NextResponse.json({ ok: false, error: "Unknown upload." }, { status: 400 });
    }

    // Make sure the row exists before anything is attached to it.
    const before = await readOwnBiodata(session.id);
    const previous = kind === "passport" ? before.passport_path : before.signature_path;

    const drawn = String(form.get("signature_data_url") || "");
    const file = form.get("file");

    let stored;
    let source: "drawn" | "uploaded" = "uploaded";
    if (kind === "signature" && drawn) {
      stored = await storeDrawnSignature({ dataUrl: drawn, teamMemberId: session.id });
      source = "drawn";
    } else if (file instanceof Blob && file.size > 0) {
      stored = await storeBiodataImage({ file, teamMemberId: session.id, kind });
      // A signature drawn on screen arrives as a blob like any other image.
      // Recording how it was made is worth it: a drawn mark and a photograph
      // of one carry different weight if a document is ever questioned.
      if (kind === "signature" && String(form.get("source") || "") === "drawn") source = "drawn";
    } else {
      return NextResponse.json({ ok: false, error: "Choose an image first." }, { status: 400 });
    }

    const record = await attachBiodataFile({
      teamMemberId: session.id,
      kind,
      storagePath: stored.storagePath,
      mime: stored.mime,
      fileName: stored.fileName,
      source,
    });

    // Only now that the record points at the new file.
    if (previous && previous !== stored.storagePath) await removeBiodataImage(previous);

    return NextResponse.json({
      ok: true,
      record,
      missing: missingFrom(record),
      complete: biodataIsComplete(record),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UploadSecurityError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    return NextResponse.json({ ok: false, error: "That file could not be saved." }, { status: 500 });
  }
}
