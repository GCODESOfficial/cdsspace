import { NextResponse } from "next/server";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { fileDeliveryForOrder } from "@/lib/client-delivery-folders";
import { canEditBoard, getTaskboardViewer, type TaskboardPortal } from "@/lib/taskboard/server";
import { approvalSummary, getApprovalState } from "@/lib/delivery-approvals";
import { DeliveryWorkflowError, submitClientDelivery } from "@/lib/client-deliveries-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Opens a delivery draft for a taskboard task.
 *
 * Work that starts on the board had no way into the delivery flow: only a
 * routed client order could raise one, so finished files were being passed
 * around outside the review and approval the flow exists to provide. The draft
 * created here carries no client - an admin attaches one before sharing, which
 * is what lets a team open a draft for work that has no client yet.
 */
export async function POST(request: Request) {
  try {
    return await handlePost(request);
  } catch (error) {
    // A thrown error used to leave the board showing "Could not open a
    // delivery for this task" with no cause. Say what actually happened.
    console.error("[taskboard/delivery]", error);
    const message = error instanceof DeliveryWorkflowError
      ? error.message
      : error instanceof Error ? error.message : "The delivery could not be opened.";
    return NextResponse.json({ error: message }, { status: error instanceof DeliveryWorkflowError ? error.status : 500 });
  }
}

async function handlePost(request: Request) {
  const body = await request.json().catch(() => ({}));
  const portal: TaskboardPortal = body?.portal === "admin" ? "admin" : "team";
  const viewer = await getTaskboardViewer(portal);
  if (!viewer) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const taskId = String(body?.task_id || "");
  if (!UUID.test(taskId)) return NextResponse.json({ error: "Task is invalid." }, { status: 400 });

  const task = await glashMaybeOne<{
    id: string;
    title: string;
    notes: string | null;
    source_type: string | null;
    source_id: string | null;
    board_id: string;
    created_by_kind: string | null;
    created_by_id: string | null;
    board_created_by_kind: string | null;
    board_created_by_id: string | null;
  }>(
    `select t.id, t.title, t.notes, t.source_type, t.source_id, t.board_id,
            t.created_by_kind, t.created_by_id,
            b.created_by_kind as board_created_by_kind, b.created_by_id as board_created_by_id
       from public.task_board_tasks t
       join public.task_boards b on b.id = t.board_id
      where t.id = $1`,
    [taskId],
  );
  if (!task) return NextResponse.json({ error: "Task not found." }, { status: 404 });

  // Anyone who can act on the task can raise its delivery.
  //
  // This used to mean the task's named assignees and nobody else, which is a
  // list most tasks never get: a board carries its people as members, and work
  // is picked up from the column rather than handed out row by row. The effect
  // was that a team member could open the task, attach the finished files, and
  // then be refused at the only step that matters. Editing the board is the
  // same authority as finishing its work, so that is the test: the assignees,
  // whoever raised the task, the board's editors and owners, and the admins.
  const assigned = viewer.memberId
    ? await glashMaybeOne<{ task_id: string }>(
      `select task_id from public.task_board_task_assignees where task_id = $1 and team_member_id = $2`,
      [taskId, viewer.memberId],
    )
    : null;
  const raisedIt = task.created_by_kind === viewer.kind && task.created_by_id === viewer.id;
  const ownsBoard = viewer.isSuperAdmin
    || (viewer.kind === "admin" && task.board_created_by_kind === "admin")
    || (task.board_created_by_kind === viewer.kind && task.board_created_by_id === viewer.id);
  const editsBoard = ownsBoard || raisedIt || await canEditBoard(viewer, task.board_id);
  if (!assigned && !editsBoard) {
    return NextResponse.json({ error: "You need to be on this task, or an editor of its board, to open its delivery." }, { status: 403 });
  }

  // A task routed from a client order already knows whose work it is, so the
  // client and the originating request are carried across.
  const order = task.source_type === "design_request" && task.source_id && UUID.test(task.source_id)
    ? await glashMaybeOne<{ id: string; user_id: string | null }>(
      `select id, user_id from public.design_requests where id = $1`,
      [task.source_id],
    )
    : null;

  // A second press returns the draft that already exists rather than opening a
  // rival one the first uploader would never see.
  //
  // The order's delivery counts as that draft: a task routed from an order
  // shares the order's delivery, and one delivery per design request is a
  // unique index rather than a convention. Looking only at the task is what
  // made the board try to insert a second one and fail on that index.
  let existing = await glashMaybeOne<{ id: string; status: string }>(
    `select id, status from public.client_deliveries where source_task_id = $1`,
    [taskId],
  );
  if (!existing && order?.id) {
    existing = await glashMaybeOne<{ id: string; status: string }>(
      `select id, status from public.client_deliveries where source_design_request_id = $1`,
      [order.id],
    );
    // Adopt it for this task, so the next press finds it by either route.
    if (existing) {
      await glashQuery(
        `update public.client_deliveries set source_task_id = coalesce(source_task_id, $2), updated_at = now() where id = $1`,
        [existing.id, taskId],
      );
    }
  }
  if (existing) {
    // "send" submits the work the board has already prepared, so a delivery
    // can leave the board without a detour through the deliveries desk. It
    // enters the approval queue like every other delivery: submitting is not
    // sending, and the submitter is never one of the approvers.
    if (body?.action === "send") {
      try {
        await submitClientDelivery({
          id: existing.id,
          teamMemberId: viewer.kind === "team" ? viewer.memberId : null,
          adminEmail: viewer.kind === "admin" ? viewer.admin?.email || null : null,
        });
      } catch (error) {
        if (error instanceof DeliveryWorkflowError) {
          return NextResponse.json({ error: error.message }, { status: error.status });
        }
        throw error;
      }
      const state = await getApprovalState(existing.id);
      return NextResponse.json({
        ok: true,
        delivery_id: existing.id,
        status: "submitted",
        existing: true,
        submitted: true,
        approvals: state,
        summary: approvalSummary(state),
      });
    }

    const state = await getApprovalState(existing.id);
    // What is already in the delivery, so an update can show the work it is
    // about to replace: the current version's files, and how many earlier
    // versions are archived behind it.
    const detail = await glashMaybeOne<{ title: string; description: string | null; current_version: number; published_version: number }>(
      `select title, description, coalesce(current_version, 1) as current_version, coalesce(published_version, 0) as published_version
         from public.client_deliveries where id = $1`,
      [existing.id],
    );
    const files = await glashQuery<{ id: string; file_name: string; relative_path: string | null; file_size: number; version: number }>(
      `select id, file_name, relative_path, file_size::float8 as file_size, coalesce(version, 1) as version
         from public.client_delivery_files
        where delivery_id = $1
        order by version desc, position, created_at`,
      [existing.id],
    ).catch(() => []);
    const currentVersion = Number(detail?.current_version || 1);
    return NextResponse.json({
      ok: true,
      delivery_id: existing.id,
      status: existing.status,
      existing: true,
      approvals: state,
      summary: approvalSummary(state),
      title: detail?.title || task.title,
      description: detail?.description || "",
      current_version: currentVersion,
      published_version: Number(detail?.published_version || 0),
      current_files: files.filter((file) => Number(file.version) === currentVersion),
      archived_versions: Array.from(new Set(files.filter((file) => Number(file.version) < currentVersion).map((file) => Number(file.version)))).sort((a, b) => b - a)
        .map((version) => ({ version, file_count: files.filter((file) => Number(file.version) === version).length })),
    });
  }

  const created = await glashQuery<{ id: string; status: string }>(
    `insert into public.client_deliveries
       (delivery_type, title, description, status, created_by,
        assigned_team_lead_id, client_user_id, source_design_request_id, source_task_id)
     values ('design', $1, $2, 'draft', $3, $4, $5, $6, $7)
     returning id, status`,
    [
      task.title.slice(0, 180),
      task.notes || null,
      viewer.name,
      viewer.memberId,
      order?.user_id || null,
      order?.id || null,
      taskId,
    ],
  );

  // Work for a client order joins that order's delivery folder.
  if (order?.id) await fileDeliveryForOrder(created[0].id, order.id, viewer.name || "team").catch(() => null);

  return NextResponse.json({ ok: true, delivery_id: created[0].id, status: created[0].status, existing: false }, { status: 201 });
}
