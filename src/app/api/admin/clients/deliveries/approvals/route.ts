import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { logActivity } from "@/lib/activity-log";
import {
  approveClientDelivery,
  DeliveryWorkflowError,
  getClientDelivery,
} from "@/lib/client-deliveries-server";
import { approvalSummary, getApprovalState, withdrawApproval } from "@/lib/delivery-approvals";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { getUnifiedClientDirectory } from "@/lib/client-directory-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Where a delivery stands: who has signed off, and what it still needs. */
export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, "deliveries");
  if (denied) return denied;

  const id = String(req.nextUrl.searchParams.get("id") || "");

  // Without an id this is the queue: everything waiting on approval, with
  // where each one stands, so a reviewer sees the whole desk at once.
  if (!id) {
    const rows = await glashQuery<{
      id: string; title: string; description: string | null; status: string;
      current_version: number; submitted_at: string | null;
      submitted_by_admin: string | null; submitted_by_name: string | null;
      client_name: string | null; file_count: number; cover_storage_path: string | null;
    }>(
      `select d.id, d.title, d.description, d.status, coalesce(d.current_version, 1) as current_version,
              d.submitted_at::text, d.submitted_by_admin, m.full_name as submitted_by_name,
              coalesce(p.company_name, p.full_name, p.email) as client_name,
              (select count(*)::int from public.client_delivery_files f
                where f.delivery_id = d.id and f.version = coalesce(d.current_version, 1)) as file_count,
              d.cover_storage_path
         from public.client_deliveries d
         left join public.team_members m on m.id = d.submitted_by_team_member_id
         left join public.profiles p on p.id = d.client_user_id
        where d.status = 'submitted'
        order by d.submitted_at desc nulls last, d.updated_at desc
        limit 100`,
    ).catch(() => []);

    const queue = await Promise.all(rows.map(async (row) => {
      const state = await getApprovalState(row.id, row.current_version);
      return {
        id: row.id,
        title: row.title,
        description: row.description,
        clientName: row.client_name,
        fileCount: row.file_count,
        submittedAt: row.submitted_at,
        submittedBy: row.submitted_by_name || row.submitted_by_admin,
        version: row.current_version,
        state,
        summary: approvalSummary(state),
      };
    }));
    // Work raised from the taskboard arrives with no client, so the approver
    // is asked which one it belongs to. The list travels with the queue.
    const directory = await getUnifiedClientDirectory().catch(() => null);
    const recipients = (directory?.clients || []).map((client) => ({
      // A client with an account receives it in their dashboard; one without
      // is a CRM record, and the delivery waits for the account to exist.
      reference: client.platform_user_id ? `profile:${client.platform_user_id}` : `manual:${client.manual_client_id || client.id}`,
      name: client.brand_name || client.name || client.email || "Client",
      email: client.email || "",
      hasAccount: Boolean(client.platform_user_id),
    }));

    return NextResponse.json({ ok: true, queue, recipients });
  }

  if (!UUID.test(id)) return NextResponse.json({ error: "Delivery is invalid." }, { status: 400 });

  const delivery = await getClientDelivery(id);
  if (!delivery) return NextResponse.json({ error: "Delivery was not found." }, { status: 404 });

  const state = await getApprovalState(id);
  return NextResponse.json({
    ok: true,
    status: delivery.status,
    state,
    summary: approvalSummary(state),
  });
}

/**
 * Records this admin's approval, and sends the work when that completes the
 * quorum. Two different admins, or one super admin, and never the person who
 * submitted it.
 */
export async function POST(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "deliveries.send");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const id = String(body.id || "");
  if (!UUID.test(id)) return NextResponse.json({ error: "Delivery is invalid." }, { status: 400 });

  let delivery = await getClientDelivery(id);
  if (!delivery) return NextResponse.json({ error: "Delivery was not found." }, { status: 404 });
  if (delivery.status !== "submitted") {
    return NextResponse.json({ error: "Only submitted work can be approved." }, { status: 409 });
  }

  // The approver names the receiving client when the work arrived without one,
  // which is how a taskboard delivery becomes a client delivery.
  const recipientReference = typeof body.recipient === "string" ? body.recipient.trim() : "";
  if (recipientReference) {
    const [kind, reference] = recipientReference.split(":", 2);
    if (!reference || !["manual", "profile"].includes(kind)) {
      return NextResponse.json({ error: "Choose the client receiving this delivery." }, { status: 400 });
    }
    if (kind === "profile") {
      const profile = await glashMaybeOne<{ id: string }>(
        `select id from public.profiles where id = $1 and account_status = 'active' limit 1`,
        [reference],
      );
      if (!profile) return NextResponse.json({ error: "That client account no longer exists." }, { status: 404 });
      await glashQuery(
        `update public.client_deliveries set client_user_id = $2, manual_client_id = null, updated_at = now() where id = $1`,
        [id, profile.id],
      );
    } else {
      const client = await glashMaybeOne<{ id: string; platform_user_id: string | null }>(
        `select id, platform_user_id from public.clients where id = $1 limit 1`,
        [reference],
      );
      if (!client) return NextResponse.json({ error: "That client no longer exists." }, { status: 404 });
      await glashQuery(
        `update public.client_deliveries set manual_client_id = $2, client_user_id = $3, updated_at = now() where id = $1`,
        [id, client.id, client.platform_user_id],
      );
    }
    delivery = (await getClientDelivery(id)) || delivery;
  }

  try {
    const { state, sent } = await approveClientDelivery({
      id,
      approverEmail: session.email,
      approverMemberId: session.memberId || null,
      isSuperAdmin: session.role === "super_admin",
      note: typeof body.note === "string" ? body.note : null,
      clientUserId: delivery.client_user_id,
    });

    await logActivity({
      action: sent ? "delivery.approved" : "delivery.approval_recorded",
      page: "clients/deliveries",
      resource_type: "client_delivery",
      resource_id: id,
      resource_label: delivery.title,
      metadata: {
        approver: session.name || session.email,
        approvals: state.approvals.length,
        released_by_super_admin: state.bySuperAdmin,
        sent,
      },
    });

    // Work with no client attached cannot be forwarded yet. Approving it is
    // still worth recording, so the quorum is ready the moment an admin names
    // the receiving client on the deliveries desk.
    const summary = sent
      ? approvalSummary(state)
      : state.satisfied && !delivery.client_user_id
        ? "Approved. Attach the receiving client on the deliveries desk to send it."
        : approvalSummary(state);

    return NextResponse.json({ ok: true, sent, state, summary });
  } catch (error) {
    if (error instanceof DeliveryWorkflowError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: "The approval could not be recorded." }, { status: 500 });
  }
}

/** Withdraws this admin's own approval, before the work has gone out. */
export async function DELETE(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "deliveries.send");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const id = String(req.nextUrl.searchParams.get("id") || "");
  if (!UUID.test(id)) return NextResponse.json({ error: "Delivery is invalid." }, { status: 400 });

  const delivery = await getClientDelivery(id);
  if (!delivery) return NextResponse.json({ error: "Delivery was not found." }, { status: 404 });
  if (delivery.status === "published") {
    return NextResponse.json({ error: "This work has already been sent." }, { status: 409 });
  }

  const state = await withdrawApproval(id, session.email);
  return NextResponse.json({ ok: true, state, summary: approvalSummary(state) });
}
