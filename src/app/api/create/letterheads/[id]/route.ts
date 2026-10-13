import { NextRequest, NextResponse } from "next/server";
import { getCreateActorFromRequest, type CreateActor } from "@/lib/create-platform/session";
import { canUseLetterheadScope } from "@/lib/executive-board-letterhead-access";
import { archiveLetterhead, getLetterhead, markLetterheadExported, renameLetterhead, setLetterheadArchived, updateLetterhead } from "@/lib/create-platform/letterheads";
import type { LetterheadScope } from "@/lib/create-platform/letterheads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function actorAndId(request: Request, params: Promise<{ id: string }>) {
  const actor = await getCreateActorFromRequest(request);
  const { id } = await params;
  if (!actor) return { response: NextResponse.json({ error: "Sign in to use Create." }, { status: 401 }) } as const;
  if (actor.accessLocked) return { response: NextResponse.json({ error: "Create is not available on client accounts yet." }, { status: 403 }) } as const;
  if (!UUID.test(id)) return { response: NextResponse.json({ error: "Invalid letterhead ID." }, { status: 400 }) } as const;
  // The scope has to come from the request: whether a shared Executive Board
  // document is visible at all decides whether the row can be fetched.
  const requested = new URL(request.url).searchParams.get("scope");
  const scope: LetterheadScope = requested === "executive_board" ? "executive_board" : "create";
  return { actor, id, scope } as const;
}

async function executivePermissionResponse(actor: CreateActor, scope: LetterheadScope, permission: "view" | "manage") {
  // Permission, or being picked on the letterhead page: the same rule the
  // page uses to let an admin create documents also lets them save them.
  const allowed = await canUseLetterheadScope(actor, scope, permission);
  return allowed ? null : NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await actorAndId(req, params);
  if ("response" in auth) return auth.response;
  const letterhead = await getLetterhead(auth.actor, auth.id, auth.scope);
  if (!letterhead) return NextResponse.json({ error: "Letterhead not found." }, { status: 404 });
  const denied = await executivePermissionResponse(auth.actor, letterhead.scope, "view");
  if (denied) return denied;
  return NextResponse.json(
    { ok: true, letterhead },
    { headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
  );
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await actorAndId(req, params);
  if ("response" in auth) return auth.response;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  try {
    const current = await getLetterhead(auth.actor, auth.id, auth.scope);
    if (!current) return NextResponse.json({ error: "Letterhead not found." }, { status: 404 });
    const denied = await executivePermissionResponse(auth.actor, current.scope, "manage");
    if (denied) return denied;
    return NextResponse.json({ ok: true, letterhead: await updateLetterhead(auth.actor, auth.id, body, current.scope) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The letterhead could not be saved." }, { status: 400 });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await actorAndId(req, params);
  if ("response" in auth) return auth.response;
  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action || "");
  if (!["exported", "rename", "archive", "restore"].includes(action)) {
    return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
  }
  const current = await getLetterhead(auth.actor, auth.id, auth.scope);
  if (!current) return NextResponse.json({ error: "Letterhead not found." }, { status: 404 });
  // Renaming and archiving change the document, so they need write access.
  const denied = await executivePermissionResponse(auth.actor, current.scope, action === "exported" ? "view" : "manage");
  if (denied) return denied;

  if (action === "exported") {
    await markLetterheadExported(auth.actor, auth.id);
  } else if (action === "rename") {
    const nextTitle = String(body.title || "").trim();
    if (!nextTitle) return NextResponse.json({ error: "Give the document a name." }, { status: 400 });
    await renameLetterhead(auth.actor, auth.id, nextTitle, current.scope);
  } else {
    await setLetterheadArchived(auth.actor, auth.id, action === "archive", current.scope);
  }

  const updated = await getLetterhead(auth.actor, auth.id, auth.scope);
  return NextResponse.json({ ok: true, letterhead: updated });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await actorAndId(req, params);
  if ("response" in auth) return auth.response;
  const current = await getLetterhead(auth.actor, auth.id, auth.scope);
  if (!current) return NextResponse.json({ error: "Letterhead not found." }, { status: 404 });
  const denied = await executivePermissionResponse(auth.actor, current.scope, "manage");
  if (denied) return denied;
  await archiveLetterhead(auth.actor, auth.id);
  return NextResponse.json({ ok: true });
}
