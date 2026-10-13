import { NextResponse } from "next/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getTaskboardViewer, type TaskboardPortal } from "@/lib/taskboard/server";
import { approvalSummary, getApprovalState } from "@/lib/delivery-approvals";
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

    // Only the people who can act on the task may add to its delivery.
    const taskId = delivery.source_task_id || null;
    const allowed = viewer.isSuperAdmin
      || viewer.kind === "admin"
      || (taskId && viewer.memberId
        ? Boolean(await glashMaybeOne<{ task_id: string }>(
          `select task_id from public.task_board_task_assignees where task_id = $1 and team_member_id = $2`,
          [taskId, viewer.memberId],
        ))
        : false);
    if (!allowed) return NextResponse.json({ error: "Only someone assigned to this task can add to its delivery." }, { status: 403 });

    if (!["draft", "assigned", "revision_requested"].includes(delivery.status)) {
      return NextResponse.json({ error: "This delivery is already under review." }, { status: 409 });
    }

    const title = String(form.get("title") || "").trim().slice(0, 180);
    const description = String(form.get("description") || "").trim().slice(0, 4000);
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
    const files = form.getAll("files").filter((value): value is File => value instanceof File && value.size > 0);
    const relativePaths = form.getAll("relative_paths").map(String);
    if (files.length) {
      const fresh = await getClientDelivery(deliveryId);
      await uploadClientDeliveryFiles(fresh!, files, relativePaths);
    }

    const cover = form.get("cover");
    if (cover instanceof File && cover.size > 0) {
      const current = await getClientDelivery(deliveryId);
      if (current) await replaceClientDeliveryCover(current, cover);
    }

    if (String(form.get("action") || "") === "send") {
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
