import { NextRequest, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { deliveryAccess } from "@/lib/client-delivery-folders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Shares a delivery, or the whole folder it sits in, with one of the owner's
 * active teammates, so it appears on their dashboard. In-app only: the
 * teammate must be signed in to see it.
 */
async function ownerContext(id: string, teamMemberId: unknown) {
  const account = await getClientAccountState();
  if (!account?.agreement) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  if (!UUID.test(id) || typeof teamMemberId !== "string" || !UUID.test(teamMemberId)) {
    return { error: NextResponse.json({ error: "Choose a teammate to share with." }, { status: 400 }) } as const;
  }
  if ((await deliveryAccess(account.user.id, id)) !== "owner") {
    return { error: NextResponse.json({ error: "Only the client this was delivered to can share it." }, { status: 403 }) } as const;
  }
  const member = await glashMaybeOne<{ id: string; member_user_id: string }>(
    `select id, member_user_id from public.client_team_members where id = $1 and owner_user_id = $2 and status = 'active'`,
    [teamMemberId, account.user.id],
  );
  if (!member) return { error: NextResponse.json({ error: "That teammate has not accepted their invitation yet." }, { status: 400 }) } as const;
  return { account, member } as const;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const context = await ownerContext(id, body?.team_member_id);
  if ("error" in context) return context.error;
  const delivery = await glashMaybeOne<{ title: string; folder_id: string | null; folder_title: string | null }>(
    `select d.title, d.folder_id, f.title folder_title from public.client_deliveries d left join public.client_delivery_folders f on f.id = d.folder_id where d.id = $1`,
    [id],
  );
  const wholeFolder = body?.scope === "folder" && delivery?.folder_id;
  await glashQuery(
    wholeFolder
      ? `insert into public.client_delivery_shares (owner_user_id, team_member_id, folder_id) values ($1, $2, $3) on conflict do nothing`
      : `insert into public.client_delivery_shares (owner_user_id, team_member_id, delivery_id) values ($1, $2, $3) on conflict do nothing`,
    [context.account.user.id, context.member.id, wholeFolder ? delivery!.folder_id : id],
  );
  const owner = context.account.profile as { full_name?: string | null; company_name?: string | null; email?: string };
  await glashQuery(
    `insert into public.notifications (user_id, type, title, message, link) values ($1, 'new_delivery', $2, $3, '/dashboard/deliveries')`,
    [context.member.member_user_id, "Shared with you", `${owner.full_name || owner.company_name || owner.email} shared ${wholeFolder ? `the ${delivery!.folder_title} folder` : delivery?.title || "a delivery"} with you.`],
  ).catch(() => undefined);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const context = await ownerContext(id, body?.team_member_id);
  if ("error" in context) return context.error;
  await glashQuery(
    `delete from public.client_delivery_shares s
      using public.client_deliveries d
      where d.id = $3 and s.owner_user_id = $1 and s.team_member_id = $2
        and (s.delivery_id = d.id or (d.folder_id is not null and s.folder_id = d.folder_id))`,
    [context.account.user.id, context.member.id, id],
  );
  return NextResponse.json({ ok: true });
}
