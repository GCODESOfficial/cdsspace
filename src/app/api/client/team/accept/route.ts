import { NextRequest, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashMaybeOne } from "@/lib/glashdb/postgres";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Accepts an invitation. It must be addressed to this account's verified email,
 * so a forwarded invite link cannot be used by someone else.
 */
export async function POST(req: NextRequest) {
  const account = await getClientAccountState();
  if (!account?.agreement) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const email = String((account.profile as { email?: string }).email || "").toLowerCase();
  const token = String(body?.token || "");
  const id = String(body?.id || "");
  const accepted = await glashMaybeOne<{ id: string; owner_user_id: string }>(
    `update public.client_team_members
        set member_user_id = $1, status = 'active', accepted_at = coalesce(accepted_at, now()), updated_at = now()
      where status <> 'removed' and email = $2
        and owner_user_id <> $1
        and (invite_token::text = $3 or id::text = $4)
      returning id, owner_user_id`,
    [account.user.id, email, token, id],
  ).catch(() => null);
  if (!accepted) return NextResponse.json({ error: "This invitation is not for this account, or it was withdrawn." }, { status: 404 });
  return NextResponse.json({ ok: true });
}
