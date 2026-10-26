import { createHash, randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { DEVELOPER_KEY_PREFIX, scopesForProducts, tierRateLimit } from "@/lib/developer-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A client's own API access.
 *
 * Applications are usually made before the account exists, so anything sent
 * from this account's email address is claimed on first read. That is what
 * turns "I applied" into "it is in my dashboard" without anyone doing it by
 * hand.
 */
async function claimByEmail(userId: string, email: string) {
  if (!email) return;
  await glashQuery(
    `update public.developer_api_applications
        set client_user_id = $1::uuid, updated_at = now()
      where client_user_id is null and lower(email) = lower($2)`,
    [userId, email],
  );
  // Keys issued before the account existed follow their application.
  await glashQuery(
    `update public.developer_api_keys k
        set client_user_id = $1::uuid
       from public.developer_api_applications a
      where a.id = k.application_id
        and k.client_user_id is null
        and a.client_user_id = $1::uuid`,
    [userId],
  );
}

export async function GET() {
  const account = await getClientAccountState().catch(() => null);
  if (!account?.user?.id) return NextResponse.json({ ok: false, error: "Sign in to see your API access." }, { status: 401 });

  const email = account.profile?.email || account.user.email || "";
  await claimByEmail(account.user.id, email).catch(() => undefined);

  const [applications, keys] = await Promise.all([
    glashQuery(
      `select id, company_name, products, tier, status, review_note, created_at, reviewed_at
         from public.developer_api_applications
        where client_user_id = $1::uuid or lower(email) = lower($2)
        order by created_at desc`,
      [account.user.id, email],
    ),
    glashQuery(
      `select k.id, k.name, k.key_prefix, k.products, k.tier, k.scopes, k.rate_limit_per_minute,
              k.status, k.last_used_at, k.created_at, k.revoked_at
         from public.developer_api_keys k
         left join public.developer_api_applications a on a.id = k.application_id
        where k.client_user_id = $1::uuid or lower(a.email) = lower($2)
        order by k.created_at desc`,
      [account.user.id, email],
    ),
  ]);

  return NextResponse.json({ ok: true, applications, keys });
}

/**
 * POST - rotate a key the client holds.
 *
 * The secret can never be shown again, so losing it has to be recoverable
 * without asking an admin. Rotating revokes the old key in the same breath as
 * issuing the new one, so there is never a moment with two live secrets.
 */
export async function POST(req: Request) {
  const account = await getClientAccountState().catch(() => null);
  if (!account?.user?.id) return NextResponse.json({ ok: false, error: "Sign in first." }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const keyId = String(body.keyId || "");
  if (!keyId) return NextResponse.json({ ok: false, error: "Key required." }, { status: 400 });

  const email = account.profile?.email || account.user.email || "";
  const existing = await glashMaybeOne<{
    id: string; name: string; products: string[]; tier: string; application_id: string | null;
  }>(
    `select k.id, k.name, k.products, k.tier, k.application_id
       from public.developer_api_keys k
       left join public.developer_api_applications a on a.id = k.application_id
      where k.id = $1::uuid
        and k.status = 'active'
        and (k.client_user_id = $2::uuid or lower(a.email) = lower($3))
      limit 1`,
    [keyId, account.user.id, email],
  );
  if (!existing) return NextResponse.json({ ok: false, error: "That key is not yours, or is already revoked." }, { status: 404 });

  const secret = `${DEVELOPER_KEY_PREFIX}${randomBytes(30).toString("base64url")}`;
  const hash = createHash("sha256").update(secret).digest("hex");

  const [key] = await glashQuery(
    `insert into public.developer_api_keys
       (application_id, client_user_id, name, key_prefix, secret_hash, products, tier, scopes, rate_limit_per_minute, issued_by)
     values ($1::uuid, $2::uuid, $3, $4, $5, $6::text[], $7, $8::text[], $9, $10)
     returning id, name, key_prefix, products, tier, rate_limit_per_minute, status, created_at`,
    [
      existing.application_id,
      account.user.id,
      existing.name,
      secret.slice(0, 18),
      hash,
      existing.products || [],
      existing.tier,
      scopesForProducts(existing.products || []),
      tierRateLimit(existing.tier),
      email || "self-service rotation",
    ],
  );

  await glashQuery(
    `update public.developer_api_keys set status = 'revoked', revoked_at = now() where id = $1::uuid`,
    [existing.id],
  );

  return NextResponse.json({
    ok: true,
    key,
    secret,
    notice: "Copy this key now. The one it replaced stopped working immediately.",
  });
}
