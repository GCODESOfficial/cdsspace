import { NextResponse } from "next/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { canEditBoard, getTaskboardViewer, type TaskboardPortal } from "@/lib/taskboard/server";
import { approvalSummary, clearApprovals, getApprovalState } from "@/lib/delivery-approvals";
import { openNextVersion } from "@/lib/client-delivery-folders";
import {
  DeliveryWorkflowError,
  getClientDelivery,
  submitClientDelivery,
  uploadClientDeliveryFiles,
} from "@/lib/client-deliveries-server";
import { replaceClientDeliveryCover } from "@/lib/delivery-covers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Finished work, uploaded straight from the board.
 *
 * The board used to hand the reader off to the deliveries desk to attach
 * files, which is where the work stalled: a task was marked done and its files
 * were passed around in chat instead. This takes the files, the folder
 * structure and the cover in one request, and submits the delivery for
 * approval, so the whole handover happens where the work already lives.
 *
 * Submitting is not sending. The delivery enters the approval queue, and two
 * admins (or one super admin) release it to the client.
 */
export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const portal: TaskboardPortal = form.get("portal") === "admin" ? "admin" : "team";
    const viewer = await getTaskboardViewer(portal);
    if (!viewer) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const deliveryId = String(form.get("delivery_id") || "");
    if (!UUID.test(deliveryId)) return NextResponse.json({ error: "Delivery is invalid." }, { status: 400 });

    const delivery = await getClientDelivery(deliveryId);
    if (!delivery) return NextResponse.json({ error: "Delivery was not found." }, { status: 404 });

    // Who may add to a delivery, and send it: the admins, and the team members
    // doing the work. "Doing the work" is deliberately wider than the task's
    // assignee list, because most tasks never get one: a board carries its
    // people as members and work is picked up from the column. A lead, a
    // project assignee, the person who raised the task, or an editor of the
    // board all count. Without this a team member could attach the finished
    // files and then be refused at the send, which is the whole point of the
    // screen.
    const boardEditor = viewer.memberId && delivery.source_task_id
      ? await (async () => {
        const task = await glashMaybeOne<{ board_id: string; created_by_kind: string | null; created_by_id: string | null }>(
          `select board_id, created_by_kind, created_by_id from public.task_board_tasks where id = $1`,
          [delivery.source_task_id],
        );
        if (!task) return false;
        if (task.created_by_kind === viewer.kind && task.created_by_id === viewer.id) return true;
        return canEditBoard(viewer, task.board_id);
      })()
      : false;
    const allowed = viewer.isSuperAdmin
      || viewer.kind === "admin"
      || boardEditor
      || (viewer.memberId
        ? Boolean(await glashMaybeOne<{ id: string }>(
          `select d.id
             from public.client_deliveries d
             left join public.design_requests r on r.id = d.source_design_request_id
            where d.id = $1
              and (
                d.assigned_team_lead_id = $2
                or exists (select 1 from public.task_board_task_assignees a where a.task_id = d.source_task_id and a.team_member_id = $2)
                or exists (select 1 from public.task_board_task_assignees a where a.task_id = r.task_id and a.team_member_id = $2)
                or exists (select 1 from public.project_assignments a where a.project_id = coalesce(r.project_id, d.project_id) and a.team_member_id = $2)
              )
            limit 1`,
          [deliveryId, viewer.memberId],
        ))
        : false);
    if (!allowed) return NextResponse.json({ error: "You need to be on this task, or an editor of its board, to add to its delivery." }, { status: 403 });

    const title = String(form.get("title") || "").trim().slice(0, 180);
    const description = String(form.get("description") || "").trim().slice(0, 4000);
    const files = form.getAll("files").filter((value): value is File => value instanceof File && value.size > 0);
    const relativePaths = form.getAll("relative_paths").map(String);
    const sending = String(form.get("action") || "") === "send";

    // A delivery that has already been submitted is not edited in place: an
    // update opens the next version, so the files the approvers (or the
    // client) already have are kept as an archived version, and the new files
    // go back through approval.
    const updating = ["submitted", "published", "awaiting_account"].includes(delivery.status);
    if (!updating && !["draft", "assigned", "revision_requested"].includes(delivery.status)) {
      return NextResponse.json({ error: "This delivery can no longer be changed from the board." }, { status: 409 });
    }
    if (updating) {
      if (!sending || !files.length) {
        return NextResponse.json({ error: "Add the new files, then send the update for approval." }, { status: 400 });
      }
      const previous = { status: delivery.status, version: Number(delivery.current_version || 1) };
      const opened = await openNextVersion(deliveryId, description || null, viewer.name || "team");
      try {
        // Approving the new version has to be a decision about the new files.
        await clearApprovals(deliveryId);
        await glashQuery(
          `update public.client_deliveries
              set status = 'draft', title = coalesce(nullif($2, ''), title), updated_at = now()
            where id = $1`,
          [deliveryId, title],
        );
        const fresh = await getClientDelivery(deliveryId);
        await uploadClientDeliveryFiles(fresh!, files, relativePaths);
        const cover = form.get("cover");
        if (cover instanceof File && cover.size > 0) {
          const current = await getClientDelivery(deliveryId);
          if (current) await replaceClientDeliveryCover(current, cover);
        }
        await submitClientDelivery({
          id: deliveryId,
          teamMemberId: viewer.kind === "team" ? viewer.memberId : null,
          adminEmail: viewer.kind === "admin" ? viewer.admin?.email || null : null,
        });
      } catch (error) {
        // Nothing of the new version was kept: put the delivery back exactly
        // as it was, so a failed update never strands it between versions.
        const kept = await glashMaybeOne<{ count: number }>(
          `select count(*)::int as count from public.client_delivery_files where delivery_id = $1 and version = $2`,
          [deliveryId, opened],
        ).catch(() => null);
        if (!Number(kept?.count || 0)) {
          await glashQuery(`delete from public.client_delivery_versions where delivery_id = $1 and version = $2`, [deliveryId, opened]).catch(() => undefined);
          await glashQuery(
            `update public.client_deliveries set current_version = $2, status = $3, updated_at = now() where id = $1`,
            [deliveryId, previous.version, previous.status],
          ).catch(() => undefined);
        }
        throw error;
      }
      const state = await getApprovalState(deliveryId);
      return NextResponse.json({
        ok: true,
        delivery_id: deliveryId,
        status: "submitted",
        submitted: true,
        updated: true,
        version: opened,
        approvals: state,
        summary: `Version ${opened} sent. Version ${previous.version} is archived. ${approvalSummary(state)}`,
      });
    }

    if (title || description) {
      await glashQuery(
        `update public.client_deliveries
            set title = coalesce(nullif($2, ''), title),
                description = coalesce(nullif($3, ''), description),
                updated_at = now()
          where id = $1`,
        [deliveryId, title, description],
      );
    }

    // Folder uploads arrive with their paths, so the client sees the same
    // structure the designer built rather than a flat pile of files.
    if (files.length) {
      const fresh = await getClientDelivery(deliveryId);
      await uploadClientDeliveryFiles(fresh!, files, relativePaths);
    }

    const cover = form.get("cover");
    if (cover instanceof File && cover.size > 0) {
      const current = await getClientDelivery(deliveryId);
      if (current) await replaceClientDeliveryCover(current, cover);
    }

    if (sending) {
      await submitClientDelivery({
        id: deliveryId,
        teamMemberId: viewer.kind === "team" ? viewer.memberId : null,
        adminEmail: viewer.kind === "admin" ? viewer.admin?.email || null : null,
      });
      const state = await getApprovalState(deliveryId);
      return NextResponse.json({
        ok: true,
        delivery_id: deliveryId,
        status: "submitted",
        submitted: true,
        approvals: state,
        summary: approvalSummary(state),
      });
    }

    const saved = await getClientDelivery(deliveryId);
    return NextResponse.json({ ok: true, delivery_id: deliveryId, status: saved?.status || delivery.status });
  } catch (error) {
    console.error("[taskboard/delivery/upload]", error);
    const message = error instanceof DeliveryWorkflowError
      ? error.message
      : error instanceof Error ? error.message : "The files could not be uploaded.";
    return NextResponse.json({ error: message }, { status: error instanceof DeliveryWorkflowError ? error.status : 500 });
  }
}
