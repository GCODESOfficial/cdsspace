/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { getAdminSession } from "@/lib/admin-session";
import { hasPermission } from "@/lib/admin-permissions";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getGlashDbAdmin } from "@/lib/glashdb";
import { WORK_TRACKING_BUCKET } from "@/lib/work-tracking";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One captured frame, for an admin who is allowed to see it.
 *
 * The image is read through here rather than handed out as a storage address,
 * for two reasons. A storage URL would outlive the permission that produced
 * it, and every viewing is written to the access log: somebody looking at a
 * colleague's screen is itself a thing worth being able to account for.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const allowed = session.role === "super_admin"
    || hasPermission(session.permissions, "work_tracking")
    || hasPermission(session.permissions, "work_tracking.view");
  if (!allowed) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ ok: false, error: "Not found." }, { status: 404 });

  const snapshot = await glashMaybeOne<{ screenshot_storage_path: string | null; team_member_id: string; expires_at: string }>(
    `select screenshot_storage_path, team_member_id::text, expires_at::text
       from public.team_work_tracking_snapshots where id = $1::uuid`,
    [id],
  ).catch(() => null);
  if (!snapshot?.screenshot_storage_path) {
    // Either it never had an image, or this week's images have been wiped.
    return NextResponse.json({ ok: false, error: "That picture is no longer kept." }, { status: 404 });
  }

  const storage = getGlashDbAdmin() as any;
  const { data, error } = await storage.storage.from(WORK_TRACKING_BUCKET).download(snapshot.screenshot_storage_path);
  if (error || !data) return NextResponse.json({ ok: false, error: "The picture could not be read." }, { status: 502 });

  await glashQuery(
    `insert into public.team_work_tracking_report_access_log
      (actor_kind, actor_id, actor_name, team_member_id, report_type, report_id, action, metadata)
     values ('admin',$1,$2,$3::uuid,'screen_capture',$4,'view_capture','{}'::jsonb)`,
    [session.memberId || session.email, session.name || session.email, snapshot.team_member_id, id],
  ).catch(() => []);

  return new NextResponse(new Uint8Array(await (data as Blob).arrayBuffer()), {
    status: 200,
    headers: {
      "Content-Type": "image/webp",
      // Private, and short: the picture itself is deleted at the week boundary.
      "Cache-Control": "private, max-age=60",
    },
  });
}
