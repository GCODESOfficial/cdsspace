import { NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/admin-auth";
import { supabaseAdmin } from "@/lib/supabase";
import { ensureOrderFolder, folderForOrder } from "@/lib/client-delivery-folders";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await verifyAdmin();
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;

    // Try design_requests first
    const { data: designRequest, error: designError } = await supabaseAdmin
      .from("design_requests")
      .select("*, profiles!user_id(id, email, full_name, company_name, avatar_url)")
      .eq("id", id)
      .maybeSingle();

    if (designError) {
      throw designError;
    }

    let order = designRequest;
    let orderType = "design_request";

    // If not found in design_requests, try banner_requests
    if (!order) {
      const { data: bannerRequest, error: bannerError } = await supabaseAdmin
        .from("banner_requests")
        .select("*, profiles!user_id(id, email, full_name, company_name, avatar_url)")
        .eq("id", id)
        .maybeSingle();

      if (bannerError) {
        throw bannerError;
      }

      if (bannerRequest) {
        order = bannerRequest;
        orderType = "banner_request";
      } else {
        const { data: merchOrder, error: merchError } = await supabaseAdmin
          .from("merch_orders")
          .select("*, profiles!user_id(id, email, full_name, company_name, avatar_url)")
          .eq("id", id)
          .maybeSingle();
        if (merchError) throw merchError;
        if (!merchOrder) return NextResponse.json({ error: "Order not found" }, { status: 404 });
        order = merchOrder;
        orderType = "merch_order";
      }
    }

    const embeddedProfile = Array.isArray(order.profiles) ? order.profiles[0] : order.profiles;
    let resolvedProfile = embeddedProfile || null;
    if (!resolvedProfile && order.user_id) {
      const { data: profile } = await supabaseAdmin
        .from("profiles")
        .select("id, email, full_name, company_name, avatar_url")
        .eq("id", order.user_id)
        .maybeSingle();
      resolvedProfile = profile || null;
    }
    if (!resolvedProfile && (orderType === "banner_request" || orderType === "merch_order") && order.invoice_id) {
      const { data: invoice } = await supabaseAdmin
        .from("finance_invoices")
        .select("client_name, client_email")
        .eq("id", order.invoice_id)
        .maybeSingle();
      if (invoice?.client_name || invoice?.client_email) {
        resolvedProfile = {
          id: order.user_id || null,
          full_name: invoice.client_name || invoice.client_email,
          company_name: invoice.client_name || null,
          email: invoice.client_email || "",
          avatar_url: null,
        };
      }
    }
    let workflowBoardId: string | null = null;
    if (orderType === "design_request" && order.task_id && order.workflow_type === "taskboard") {
      const { data: task } = await supabaseAdmin
        .from("task_board_tasks")
        .select("board_id")
        .eq("id", order.task_id)
        .maybeSingle();
      workflowBoardId = task?.board_id || null;
    }
    order = { ...order, profiles: resolvedProfile, workflow_board_id: workflowBoardId };

    // Fetch status_updates history for this order
    const { data: statusUpdates, error: statusError } = await supabaseAdmin
      .from("status_updates")
      .select("*")
      .eq("entity_id", id)
      .order("created_at", { ascending: false });

    if (statusError) {
      throw statusError;
    }

    const clientProfile = resolvedProfile ? {
      ...resolvedProfile,
      company: resolvedProfile.company_name || undefined,
    } : null;
    // Design orders deliver into a folder: the client's month for subscription
    // work, or the order's own folder.
    const deliveryFolder = orderType === "design_request" ? await folderForOrder(id).catch(() => null) : null;
    return NextResponse.json({
      delivery_folder: deliveryFolder,
      order: {
        ...order,
        displayId: order.display_id || `${orderType === "merch_order" ? "MR" : orderType === "banner_request" ? "BN" : "DS"}-${String(order.id).slice(0, 6).toUpperCase()}`,
        type: orderType === "merch_order" ? "merch" : orderType === "banner_request" ? "banner" : "design",
        profile: clientProfile,
        status_updates: statusUpdates ?? [],
      },
      order_type: orderType,
      status_updates: statusUpdates ?? [],
    });
  } catch (error) {
    console.error("Admin order GET error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await verifyAdmin();
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    const body = await request.json();

    if (body?.action === "create_folder") {
      try {
        await ensureOrderFolder(id, "admin");
        return NextResponse.json({ delivery_folder: await folderForOrder(id) });
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : "The delivery folder could not be created." }, { status: 400 });
      }
    }

    const { status, admin_notes } = body;
    const statusNote = typeof body.note === "string" ? body.note.trim() : "";

    // Determine which table the order belongs to
    const { data: designCheck } = await supabaseAdmin
      .from("design_requests")
      .select("id, status, user_id")
      .eq("id", id)
      .maybeSingle();

    let table: "design_requests" | "banner_requests" | "merch_orders";
    let entityType: string;
    let previousStatus: string | null = null;
    let userId: string | null = null;
    let linkedInvoiceId: string | null = null;

    if (designCheck) {
      table = "design_requests";
      entityType = "design_request";
      previousStatus = designCheck.status;
      userId = designCheck.user_id;
    } else {
      const { data: bannerCheck } = await supabaseAdmin
        .from("banner_requests")
        .select("id, status, user_id, invoice_id")
        .eq("id", id)
        .maybeSingle();

      if (bannerCheck) {
        table = "banner_requests";
        entityType = "banner_request";
        previousStatus = bannerCheck.status;
        userId = bannerCheck.user_id;
        linkedInvoiceId = bannerCheck.invoice_id;
      } else {
        const { data: merchCheck } = await supabaseAdmin.from("merch_orders").select("id,status,user_id,invoice_id").eq("id", id).maybeSingle();
        if (!merchCheck) return NextResponse.json({ error: "Order not found" }, { status: 404 });
        table = "merch_orders";
        entityType = "merch_order";
        previousStatus = merchCheck.status;
        userId = merchCheck.user_id;
        linkedInvoiceId = merchCheck.invoice_id;
      }
    }

    const productionStatuses = new Set(["PENDING", "ACTIVE", "SCHEDULED", "COMPLETED"]);
    if ((table === "banner_requests" || table === "merch_orders") && status && productionStatuses.has(status)) {
      if (!linkedInvoiceId) {
        return NextResponse.json({ error: "This order cannot enter production until its quotation is priced and converted to an invoice." }, { status: 409 });
      }
      const { data: linkedInvoice } = await supabaseAdmin
        .from("finance_invoices")
        .select("status")
        .eq("id", linkedInvoiceId)
        .maybeSingle();
      if (linkedInvoice?.status !== "paid") {
        return NextResponse.json({ error: "This order cannot enter production until its invoice is paid." }, { status: 409 });
      }
    }

    // Build update payload
    const updateData: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (status !== undefined) {
      updateData.status = status;
    }
    if (admin_notes !== undefined) {
      updateData.admin_notes = admin_notes;
    }
    if (table === "merch_orders" && status === "ACTIVE") updateData.activated_at = new Date().toISOString();
    if (table === "merch_orders" && status === "COMPLETED") updateData.completed_at = new Date().toISOString();

    // Update the order
    const { data: updatedOrder, error: updateError } = await supabaseAdmin
      .from(table)
      .update(updateData)
      .eq("id", id)
      .select("*")
      .single();

    if (updateError) {
      throw updateError;
    }

    // If status changed, insert status_update and notification
    if (status && status !== previousStatus) {
      const adminEmail =
        "email" in admin ? (admin as { email: string }).email : "admin";

      // Insert status update record
      const { error: statusInsertError } = await supabaseAdmin
        .from("status_updates")
        .insert({
          entity_type: entityType,
          entity_id: id,
          previous_status: previousStatus,
          new_status: status,
          note: statusNote || admin_notes || null,
          updated_by: adminEmail,
        });

      if (statusInsertError) {
        console.error("Failed to insert status update:", statusInsertError);
      }

      // Insert notification for the client
      if (userId) {
        const { error: notifError } = await supabaseAdmin
          .from("notifications")
          .insert({
            user_id: userId,
            type: "status_change",
            title: status === "COMPLETED" ? "Your order is complete" : status === "ACTIVE" ? "Your order is now active" : "Order status updated",
            message: status === "COMPLETED" ? "Your order has been completed and delivered." : status === "ACTIVE" ? "Payment is confirmed and your order is now being processed." : `Your order status has been updated from ${previousStatus} to ${status}.`,
            link: table === "merch_orders" ? "/dashboard/merch" : "/dashboard/orders",
            is_read: false,
          });

        if (notifError) {
          console.error("Failed to insert notification:", notifError);
        }
      }
    }

    return NextResponse.json({ order: updatedOrder });
  } catch (error) {
    console.error("Admin order PATCH error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
