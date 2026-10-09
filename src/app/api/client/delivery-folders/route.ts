import { NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { foldersForClient } from "@/lib/client-delivery-folders";
import { publicDeliveryPath } from "@/lib/delivery-links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The client's delivery folders, with anything teammates shared with them. */
export async function GET() {
  const account = await getClientAccountState();
  if (!account?.agreement) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const groups = await foldersForClient(account.user.id);
    return NextResponse.json({
      folders: groups.map((group) => ({
        folder: group.folder,
        deliveries: group.deliveries.map((delivery) => ({ ...delivery, url: publicDeliveryPath(delivery.title, delivery.public_token) })),
      })),
    });
  } catch (error) {
    console.error("[client/delivery-folders]", error);
    return NextResponse.json({ error: "Your deliveries could not be loaded." }, { status: 500 });
  }
}
