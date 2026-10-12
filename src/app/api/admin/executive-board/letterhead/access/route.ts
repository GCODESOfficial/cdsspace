import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { logActivity } from "@/lib/activity-log";
import { listGrantableAdmins, listPageAccess, savePageAccess } from "@/lib/executive-board-letterhead-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Who may open the Executive Board letterhead page.
 *
 * Only the super admin decides this: handing out access to the board's
 * stationery is not something a sub-admin may grant themselves.
 */
export async function GET(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "executive_board.letterhead_manage");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role !== "super_admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [candidates, granted] = await Promise.all([listGrantableAdmins(), listPageAccess()]);
  return NextResponse.json({ ok: true, candidates, granted: granted.map((entry) => entry.memberKey) });
}

export async function PUT(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "executive_board.letterhead_manage");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.role !== "super_admin") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await req.json().catch(() => ({})) as { memberKeys?: unknown };
  const memberKeys = Array.isArray(body.memberKeys) ? body.memberKeys.map((key) => String(key)) : [];
  const chosen = await savePageAccess(memberKeys, session.email);

  await logActivity({
    action: "executive_board.letterhead_access.update",
    page: "executive-board/letterhead",
    resource_type: "executive_board_letterhead_access",
    resource_label: `${chosen.length} sub-admin(s)`,
    metadata: { emails: chosen.map((entry) => entry.email) },
  });

  return NextResponse.json({ ok: true, granted: chosen.map((entry) => entry.memberKey) });
}
