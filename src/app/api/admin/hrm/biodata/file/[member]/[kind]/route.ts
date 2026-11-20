import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { readBiodataFor } from "@/lib/team-biodata";
import { readBiodataImage } from "@/lib/team-biodata-storage";

/**
 * A member's passport photograph or signature, for personnel.
 *
 * The storage path is read from the record rather than taken from the URL, so
 * the only thing a caller can name is which team member and which of the two
 * images. There is no shape of request here that reaches an arbitrary object
 * in the bucket.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest, { params }: { params: Promise<{ member: string; kind: string }> }) {
  const { session, denied } = await requireAdmin(req, "team_biodata.view");
  if (denied || !session) return denied ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { member, kind } = await params;
  if (!UUID.test(member)) return NextResponse.json({ error: "Invalid team member." }, { status: 400 });
  if (kind !== "passport" && kind !== "signature") return NextResponse.json({ error: "Unknown file." }, { status: 400 });

  const record = await readBiodataFor(member);
  const path = kind === "passport" ? record?.passport_path : record?.signature_path;
  const mime = (kind === "passport" ? record?.passport_mime : record?.signature_mime) || "image/webp";
  if (!path) return NextResponse.json({ error: "Nothing uploaded." }, { status: 404 });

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
