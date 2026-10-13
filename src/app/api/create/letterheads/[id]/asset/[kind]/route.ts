import { NextRequest, NextResponse } from "next/server";
import { getCreateActorFromRequest, type CreateActor } from "@/lib/create-platform/session";
import { canUseLetterheadScope } from "@/lib/executive-board-letterhead-access";
import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { getGlashDbAdmin } from "@/lib/supabase";
import { getLetterhead, isCreatePrivateAssetPath, letterheadScope, LETTERHEAD_BUCKET } from "@/lib/create-platform/letterheads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COLUMN = { firstPage: "first_page_path", secondPage: "second_page_path", signature: "signature_path", stamp: "stamp_path" } as const;

/**
 * Streams a letterhead image to its owner.
 *
 * Letterheads were shown through storage signed URLs, but GlashDB's sign
 * endpoint answers { Key, Id } rather than the { signedURL } the storage client
 * expects, so every link came out as ".../storage/v1undefined" and the preview
 * rendered as a broken image. Reading the bytes here with download() works, and
 * keeps the file behind the owner check instead of behind a link that anyone
 * holding it could open.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; kind: string }> }) {
  const actor = await getCreateActorFromRequest(req);
  if (!actor) return NextResponse.json({ error: "Sign in to use Create." }, { status: 401 });
  const { id, kind } = await params;
  if (!UUID.test(id) || !(kind in COLUMN)) return NextResponse.json({ error: "Not found." }, { status: 404 });

  // Ownership is enforced in the query itself: another account's letterhead
  // returns nothing, exactly as a letterhead that does not exist would.
  const column = COLUMN[kind as keyof typeof COLUMN];
  let row = await glashMaybeOne<{ path: string | null; scope: string }>(
    `select ${column} as path, scope from public.create_letterheads
      where id = $3::uuid and owner_kind = $1 and owner_id = $2 and deleted_at is null`,
    [actor.kind, actor.id, id],
  );

  // A letter shared with this admin still shows its stationery and the company
  // seal. A signature never follows the letter: it belongs to whoever signed,
  // so a reader who is not the owner uploads their own.
  let ownerOfPath: Pick<CreateActor, "kind" | "id"> = { kind: actor.kind, id: actor.id };
  if (!row && kind !== "signature") {
    const scoped = await glashMaybeOne<{ scope: string; owner_kind: string; owner_id: string }>(
      `select scope, owner_kind, owner_id from public.create_letterheads where id = $1::uuid and deleted_at is null`,
      [id],
    );
    if (scoped) {
      // getLetterhead applies the sharing rule, so this only resolves for an
      // admin the document was actually shared with.
      const shared = await getLetterhead(actor, id, letterheadScope(scoped.scope));
      const path = shared
        ? kind === "firstPage" ? shared.firstPagePath : kind === "secondPage" ? shared.secondPagePath : shared.stampPath
        : null;
      if (path) {
        row = { path, scope: scoped.scope };
        ownerOfPath = { kind: scoped.owner_kind as CreateActor["kind"], id: scoped.owner_id };
      }
    }
  }

  if (!row?.path || !isCreatePrivateAssetPath(ownerOfPath, row.path)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  if (!(await canUseLetterheadScope(actor, row.scope, "view"))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = getGlashDbAdmin() as any;
  const { data, error } = await db.storage.from(LETTERHEAD_BUCKET).download(row.path);
  if (error || !data) return NextResponse.json({ error: "The image could not be read." }, { status: 502 });

  return new NextResponse(await data.arrayBuffer(), {
    headers: {
      "Content-Type": data.type || "image/png",
      // Do not retain another account's private artwork in a shared browser
      // cache after an account switch or logout.
      "Cache-Control": "private, no-store, max-age=0",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    },
  });
}
