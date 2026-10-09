import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { ThreadError, addDeliveryComment, getDeliveryThread } from "@/lib/client-delivery-thread";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The delivery's thread as staff see it, including the version in progress. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireAdmin(req, "deliveries");
  if (denied) return denied;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
  const thread = await getDeliveryThread(id, "staff");
  if (!thread) return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
  return NextResponse.json(thread);
}

/** A reply to the client from CDS Space. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { session, denied } = await requireAdmin(req, "deliveries");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  try {
    const comment = await addDeliveryComment({
      deliveryId: id,
      author: { kind: "admin", id: session.email, name: `${session.name || "CDS Space"}, CDS Space` },
      kind: "comment",
      body: String(body?.body || ""),
      canReview: false,
    });
    return NextResponse.json({ comment });
  } catch (error) {
    if (error instanceof ThreadError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[admin/deliveries/thread]", error);
    return NextResponse.json({ error: "The reply could not be saved." }, { status: 500 });
  }
}
