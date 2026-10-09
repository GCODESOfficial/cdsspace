import { NextRequest, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { deliveryAccess } from "@/lib/client-delivery-folders";
import { ThreadError, addDeliveryComment, getDeliveryThread } from "@/lib/client-delivery-thread";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function access(id: string) {
  const account = await getClientAccountState();
  if (!account?.agreement) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  if (!UUID.test(id)) return { error: NextResponse.json({ error: "Delivery not found." }, { status: 404 }) } as const;
  const role = await deliveryAccess(account.user.id, id);
  if (!role) return { error: NextResponse.json({ error: "Delivery not found." }, { status: 404 }) } as const;
  return { account, role } as const;
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const allowed = await access(id);
  if ("error" in allowed) return allowed.error;
  const thread = await getDeliveryThread(id, "client");
  if (!thread) return NextResponse.json({ error: "Delivery not found." }, { status: 404 });
  return NextResponse.json({ ...thread, role: allowed.role });
}

/** A comment, an approval, or a request for changes, from the client's side. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const allowed = await access(id);
  if ("error" in allowed) return allowed.error;
  const body = await req.json().catch(() => ({}));
  const kind = ["comment", "approval", "revision_request"].includes(body?.kind) ? body.kind : "comment";
  const fileId = typeof body?.file_id === "string" && UUID.test(body.file_id) ? body.file_id : null;
  const profile = allowed.account.profile as { full_name?: string | null; email?: string | null };
  try {
    const comment = await addDeliveryComment({
      deliveryId: id,
      author: { kind: "client", id: allowed.account.user.id, name: profile.full_name || profile.email || "Client" },
      kind,
      body: String(body?.body || ""),
      fileId,
      canReview: true,
    });
    return NextResponse.json({ comment });
  } catch (error) {
    if (error instanceof ThreadError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[client/deliveries/thread]", error);
    return NextResponse.json({ error: "Your message could not be saved." }, { status: 500 });
  }
}
