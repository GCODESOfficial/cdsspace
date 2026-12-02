import { NextRequest, NextResponse } from "next/server";

import { getTeamSession } from "@/lib/team-auth";
import { readOwnBiodata } from "@/lib/team-biodata";
import { readBiodataImage } from "@/lib/team-biodata-storage";

/**
 * Shows a team member their own passport photograph or signature back.
 *
 * The path is never taken from the request. It is read from the record that
 * belongs to the session, so there is no way to ask for a file by naming it,
 * and therefore no way to walk the bucket by guessing paths.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ kind: string }> }) {
  const session = await getTeamSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { kind } = await params;
  if (kind !== "passport" && kind !== "signature") {
    return NextResponse.json({ error: "Unknown file." }, { status: 400 });
  }

  const record = await readOwnBiodata(session.id);
  const path = kind === "passport" ? record.passport_path : record.signature_path;
  const mime = (kind === "passport" ? record.passport_mime : record.signature_mime) || "image/webp";
  if (!path) return NextResponse.json({ error: "Nothing uploaded yet." }, { status: 404 });

  const bytes = await readBiodataImage(path);
  if (!bytes) return NextResponse.json({ error: "That file could not be read." }, { status: 404 });

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Content-Disposition": `inline; filename="${kind}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; sandbox",
    },
  });
}
