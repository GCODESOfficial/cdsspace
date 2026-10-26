import { createHash, randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { logActivity } from "@/lib/activity-log";
import { sendDeveloperKeyEmail } from "@/lib/developer-api-email";
import {
  DEVELOPER_KEY_PREFIX,
  isDeveloperProduct,
  isDeveloperTier,
  productName,
  scopesForProducts,
  tierRateLimit,
} from "@/lib/developer-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Application = {
  id: string;
  client_user_id: string | null;
  email: string;
  applicant_name: string;
  company_name: string | null;
  products: string[];
  tier: string;
};

// GET - the review queue and every key issued from it.
export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, "developer.view");
  if (denied) return denied;

  const [applications, keys] = await Promise.all([
    glashQuery(
      `select id, client_user_id, applicant_name, company_name, email, website, role_description,
              use_case, products, tier, expected_monthly_calls, status, review_note, reviewed_by,
              reviewed_at, created_at
         from public.developer_api_applications
        order by case when status = 'pending' then 0 else 1 end, created_at desc`,
    ),
    glashQuery(
      `select k.id, k.application_id, k.name, k.key_prefix, k.products, k.tier, k.scopes,
              k.rate_limit_per_minute, k.status, k.expires_at, k.last_used_at, k.created_at,
              k.revoked_at, a.email, a.company_name
         from public.developer_api_keys k
         left join public.developer_api_applications a on a.id = k.application_id
        order by k.created_at desc`,
    ),
  ]);

  return NextResponse.json({ ok: true, applications, keys });
}

/**
 * POST - issue a key for an application.
 *
 * The secret is returned exactly once and never stored: only its sha256 goes
 * into the table, so a copy of the database cannot be turned into working
 * credentials. The tier decides the rate limit and the granted products decide
 * the scopes, rather than either being typed in by hand and drifting.
 */
export async function POST(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "developer.manage");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const applicationId = String(body.applicationId || "");
  if (!applicationId) return NextResponse.json({ ok: false, error: "Application required." }, { status: 400 });

  const application = await glashMaybeOne<Application>(
    `select id, client_user_id, email, applicant_name, company_name, products, tier
       from public.developer_api_applications where id = $1::uuid limit 1`,
    [applicationId],
  );
  if (!application) return NextResponse.json({ ok: false, error: "Application not found." }, { status: 404 });

  // An admin may narrow the granted products, but never widen them past what
  // was asked for: a key should only open what the applicant described.
  const requested: string[] = (application.products || []).filter(isDeveloperProduct);
  const asked: string[] = Array.isArray(body.products)
    ? body.products.map((entry: unknown) => String(entry)).filter(isDeveloperProduct)
    : requested;
  const granted = asked.filter((product) => requested.includes(product));
  if (!granted.length) {
    return NextResponse.json({ ok: false, error: "Grant at least one of the APIs that were applied for." }, { status: 400 });
  }

  const tier = isDeveloperTier(body.tier) ? body.tier : (isDeveloperTier(application.tier) ? application.tier : "free");
  const secret = `${DEVELOPER_KEY_PREFIX}${randomBytes(30).toString("base64url")}`;
  const prefix = secret.slice(0, 18);
  const hash = createHash("sha256").update(secret).digest("hex");

  const [key] = await glashQuery(
    `insert into public.developer_api_keys
       (application_id, client_user_id, name, key_prefix, secret_hash, products, tier, scopes, rate_limit_per_minute, issued_by, expires_at)
     values ($1::uuid, $2::uuid, $3, $4, $5, $6::text[], $7, $8::text[], $9, $10, $11::timestamptz)
     returning id, name, key_prefix, products, tier, scopes, rate_limit_per_minute, status, expires_at, created_at`,
    [
      application.id,
      application.client_user_id,
      String(body.name || `${application.company_name || application.applicant_name} key`).trim().slice(0, 120),
      prefix,
      hash,
      granted,
      tier,
      scopesForProducts(granted),
      tierRateLimit(tier),
      session.email,
      body.expiresAt || null,
    ],
  );

  await glashQuery(
    `update public.developer_api_applications
        set status = 'approved', tier = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now()
      where id = $1::uuid`,
    [application.id, tier, session.email],
  );

  // An account on this email can own the key straight away; otherwise the
  // email invites them to create one and it is claimed on their first visit.
  const existingAccount = await glashMaybeOne<{ id: string }>(
    `select id from public.profiles where lower(email) = lower($1) limit 1`,
    [application.email],
  ).catch(() => null);
  if (existingAccount && !application.client_user_id) {
    await glashQuery(
      `update public.developer_api_applications set client_user_id = $2::uuid where id = $1::uuid`,
      [application.id, existingAccount.id],
    ).catch(() => undefined);
    await glashQuery(
      `update public.developer_api_keys set client_user_id = $2::uuid where id = $1::uuid`,
      [String((key as { id: string }).id), existingAccount.id],
    ).catch(() => undefined);
  }

  // The secret exists in memory only here, so this is the one chance to send
  // it. A failure must be visible rather than leaving a key nobody received.
  let delivery: { sent: boolean; error?: string } = { sent: false };
  try {
    await sendDeveloperKeyEmail({
      to: application.email,
      applicantName: application.applicant_name,
      companyName: application.company_name,
      secret,
      products: granted,
      tier,
      rateLimitPerMinute: tierRateLimit(tier),
      needsAccount: !existingAccount,
    });
    delivery = { sent: true };
  } catch (error) {
    delivery = { sent: false, error: error instanceof Error ? error.message : "The email could not be sent." };
  }

  await logActivity({
    action: "developer_api.key_issued",
    page: "admin/developer",
    resource_type: "developer_api_key",
    resource_id: String((key as { id: string }).id),
    resource_label: `${application.company_name || application.applicant_name} · ${granted.map(productName).join(", ")}`,
    metadata: { tier, products: granted, application_id: application.id, emailed: delivery.sent },
  }).catch(() => undefined);

  return NextResponse.json(
    {
      ok: true,
      key,
      secret,
      emailed: delivery.sent,
      emailError: delivery.error || null,
      notice: delivery.sent
        ? `Sent to ${application.email}. Copy it here too, it is not shown again.`
        : "Copy this key now. It is not shown again, and the email did not go out.",
    },
    { status: 201 },
  );
}

/**
 * PATCH - set a tier, approve or reject an application, or revoke a key.
 *
 * Changing the tier re-rates every active key the application already issued,
 * so an upgrade takes effect without reissuing credentials the developer has
 * already deployed.
 */
export async function PATCH(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, "developer.manage");
  if (denied || !session) return denied || NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));

  if (body.keyId) {
    const keyId = String(body.keyId);
    if (body.tier !== undefined) {
      if (!isDeveloperTier(body.tier)) {
        return NextResponse.json({ ok: false, error: "Choose the free or the pro plan." }, { status: 400 });
      }
      await glashQuery(
        `update public.developer_api_keys set tier = $2, rate_limit_per_minute = $3 where id = $1::uuid`,
        [keyId, body.tier, tierRateLimit(body.tier)],
      );
      return NextResponse.json({ ok: true });
    }
    await glashQuery(
      `update public.developer_api_keys set status = 'revoked', revoked_at = now() where id = $1::uuid and status = 'active'`,
      [keyId],
    );
    await logActivity({
      action: "developer_api.key_revoked",
      page: "admin/developer",
      resource_type: "developer_api_key",
      resource_id: keyId,
      metadata: { revoked_by: session.email },
    }).catch(() => undefined);
    return NextResponse.json({ ok: true });
  }

  const applicationId = String(body.applicationId || "");
  if (!applicationId) return NextResponse.json({ ok: false, error: "Application required." }, { status: 400 });

  // Setting the tier on its own, without deciding the application.
  if (body.tier !== undefined && body.status === undefined) {
    if (!isDeveloperTier(body.tier)) {
      return NextResponse.json({ ok: false, error: "Choose the free or the pro plan." }, { status: 400 });
    }
    await glashQuery(
      `update public.developer_api_applications set tier = $2, updated_at = now() where id = $1::uuid`,
      [applicationId, body.tier],
    );
    // Keys already in the developer's hands move to the new rate too.
    await glashQuery(
      `update public.developer_api_keys set tier = $2, rate_limit_per_minute = $3
        where application_id = $1::uuid and status = 'active'`,
      [applicationId, body.tier, tierRateLimit(body.tier)],
    );
    return NextResponse.json({ ok: true });
  }

  const status = body.status === "approved" ? "approved" : body.status === "pending" ? "pending" : "rejected";
  await glashQuery(
    `update public.developer_api_applications
        set status = $2, review_note = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now()
      where id = $1::uuid`,
    [applicationId, status, String(body.note || "").trim().slice(0, 2000) || null, session.email],
  );
  return NextResponse.json({ ok: true });
}
