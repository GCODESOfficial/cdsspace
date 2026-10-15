import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-session";
import { archiveClientGroup, createClientGroup, listClientGroups, updateClientGroup } from "@/lib/client-groups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "private, no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: noStore });

/**
 * Client groups, for the super admin only. The web admin chat and the mobile
 * app (/api/mobile/v1/admin/client-groups) both call this; the app's admin
 * Bearer token arrives as the same signed session.
 */
async function superAdmin() {
  const session = await getAdminSession().catch(() => null);
  return session?.role === "super_admin" ? session : null;
}

export async function GET() {
  if (!(await superAdmin())) return json({ ok: false, error: "Only the super admin can manage client groups." }, 403);
  return json({ ok: true, groups: await listClientGroups() });
}

export async function POST(req: Request) {
  const session = await superAdmin();
  if (!session) return json({ ok: false, error: "Only the super admin can create client groups." }, 403);
  const body = await req.json().catch(() => ({}));
  const result = await createClientGroup({ name: body.name, description: body.description, clientIds: body.clientIds, actorEmail: session.email });
  if ("error" in result) return json({ ok: false, error: result.error }, result.status);
  return json({ ok: true, id: result.id, groups: await listClientGroups() });
}

export async function PATCH(req: Request) {
  const session = await superAdmin();
  if (!session) return json({ ok: false, error: "Only the super admin can change client groups." }, 403);
  const body = await req.json().catch(() => ({}));
  const result = await updateClientGroup({ ...body, actorEmail: session.email });
  if ("error" in result) return json({ ok: false, error: result.error }, result.status);
  return json({ ok: true, groups: await listClientGroups() });
}

export async function DELETE(req: Request) {
  const session = await superAdmin();
  if (!session) return json({ ok: false, error: "Only the super admin can archive client groups." }, 403);
  const body = await req.json().catch(() => ({}));
  const result = await archiveClientGroup(body.id, session.email);
  if ("error" in result) return json({ ok: false, error: result.error }, result.status);
  return json({ ok: true, groups: await listClientGroups() });
}
