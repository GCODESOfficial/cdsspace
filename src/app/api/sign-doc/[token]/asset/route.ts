import { NextRequest, NextResponse } from "next/server";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { readSignAsset } from "@/lib/create-platform/sign-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TOKEN = /^[A-Za-z0-9_-]{24,120}$/;

/**
 * The document an invited signer was sent, and their own signature on it.
 *
 * The token is the authority and it is checked on every read, so the file is
 * reachable for exactly as long as the invitation is and by nobody else.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!TOKEN.test(token)) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const placementId = req.nextUrl.searchParams.get("placement");

  const row = await glashMaybeOne<{ source_kind: string; source_path: string; document_id: string; participant_id: string }>(
    `select document.source_kind, document.source_path, document.id::text as document_id, participant.id::text as participant_id
       from public.create_sign_participants participant
       join public.create_sign_documents document on document.id = participant.document_id
      where participant.token = $1 and participant.role = 'invitee' and document.deleted_at is null`,
    [token],
  ).catch(() => null);
  if (!row) return NextResponse.json({ error: "Not found." }, { status: 404 });

  let path = row.source_path;
  let contentType = row.source_kind === "pdf" ? "application/pdf" : "image/png";

  if (placementId) {
    const placement = await glashMaybeOne<{ asset_path: string | null }>(
      `select asset_path from public.create_sign_placements
        where id = $1::uuid and document_id = $2::uuid and participant_id = $3::uuid`,
      [placementId, row.document_id, row.participant_id],
    ).catch(() => null);
    if (!placement?.asset_path) return NextResponse.json({ error: "Not found." }, { status: 404 });
    path = placement.asset_path;
    contentType = "image/png";
  }

  const bytes = await readSignAsset(path).catch(() => null);
  if (!bytes) return NextResponse.json({ error: "The file could not be read." }, { status: 502 });

  return new NextResponse(new Uint8Array(bytes), {
    headers: { "Content-Type": contentType, "Cache-Control": "private, no-store, max-age=0" },
  });
}
