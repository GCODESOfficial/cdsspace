import { NextRequest, NextResponse } from "next/server";
import { getCreateActorFromRequest } from "@/lib/create-platform/session";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { isCreatePrivateAssetPath } from "@/lib/create-platform/letterheads";
import { getSignDocument, readSignAsset } from "@/lib/create-platform/sign-documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A signature or stamp image, shown only to the owner of the document it sits on. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; placementId: string }> }) {
  const actor = await getCreateActorFromRequest(req);
  if (!actor) return NextResponse.json({ error: "Sign in to use Create." }, { status: 401 });
  const { id, placementId } = await params;

  const found = await getSignDocument(actor, id).catch(() => null);
  if (!found) return NextResponse.json({ error: "Not found." }, { status: 404 });

  const row = await glashMaybeOne<{ asset_path: string | null }>(
    `select asset_path from public.create_sign_placements where id = $2::uuid and document_id = $1::uuid`,
    [id, placementId],
  ).catch(() => null);
  if (!row?.asset_path || !isCreatePrivateAssetPath(actor, row.asset_path)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const bytes = await readSignAsset(row.asset_path).catch(() => null);
  if (!bytes) return NextResponse.json({ error: "The image could not be read." }, { status: 502 });

  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "private, no-store, max-age=0",
      Vary: "Cookie",
    },
  });
}
