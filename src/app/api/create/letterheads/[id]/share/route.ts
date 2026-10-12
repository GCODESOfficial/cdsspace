import { NextRequest, NextResponse } from "next/server";
import { getCreateActorFromRequest } from "@/lib/create-platform/session";
import { getLetterhead } from "@/lib/create-platform/letterheads";
import { listDocumentShares, listGrantableAdmins, saveDocumentShares } from "@/lib/executive-board-letterhead-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Who else may see one Executive Board document.
 *
 * Sharing is the owner's call, and the super admin's. A sub-admin cannot
 * share a document that is not theirs, and nobody can share their way into
 * someone else's letter.
 */
async function ownerOrResponse(request: Request, params: Promise<{ id: string }>) {
  const actor = await getCreateActorFromRequest(request);
  const { id } = await params;
  if (!actor) return { response: NextResponse.json({ error: "Sign in to use Create." }, { status: 401 }) } as const;
  if (actor.kind !== "admin") return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
  if (!UUID.test(id)) return { response: NextResponse.json({ error: "Invalid letterhead ID." }, { status: 400 }) } as const;

  const letterhead = await getLetterhead(actor, id, "executive_board");
  if (!letterhead) return { response: NextResponse.json({ error: "Letterhead not found." }, { status: 404 }) } as const;
  return { actor, id } as const;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await ownerOrResponse(req, params);
  if ("response" in auth) return auth.response;

  const [candidates, shares] = await Promise.all([listGrantableAdmins(), listDocumentShares(auth.id)]);
  return NextResponse.json({
    ok: true,
    candidates,
    shared: shares.map((entry) => entry.memberKey),
  });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await ownerOrResponse(req, params);
  if ("response" in auth) return auth.response;

  const body = await req.json().catch(() => ({})) as { memberKeys?: unknown };
  const memberKeys = Array.isArray(body.memberKeys) ? body.memberKeys.map((key) => String(key)) : [];
  const chosen = await saveDocumentShares(auth.id, memberKeys, auth.actor.email);
  return NextResponse.json({ ok: true, shared: chosen.map((entry) => entry.memberKey) });
}
