import { NextRequest, NextResponse } from "next/server";
import { getClientAccountState } from "@/lib/client-account";
import { glashQuery } from "@/lib/glashdb/postgres";
import { consumeSecurityRateLimit } from "@/lib/client-login-security";
import { notifyAdminFeatureEvent } from "@/lib/admin-feature-notifications";
import { isDeveloperProduct, productName } from "@/lib/developer-api";

export const runtime = "nodejs";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * A developer asking for API access.
 *
 * Open to anyone, so it is rate limited by network as well as by email: the
 * per-email check alone is trivially stepped around by changing the address,
 * which is how an open form becomes a spam queue.
 */
export async function POST(req: NextRequest) {
  const network = (req.headers.get("cf-connecting-ip")
    || req.headers.get("x-forwarded-for")?.split(",")[0]
    || "unknown").trim().slice(0, 96);
  // Returns true when the caller is over the limit.
  const blocked = await consumeSecurityRateLimit({
    bucket: "public-developer-api",
    identifier: network,
    limit: 5,
    windowSeconds: 60 * 60,
    blockSeconds: 60 * 60,
  }).catch(() => false);
  if (blocked) {
    return NextResponse.json(
      { ok: false, error: "Too many requests from this network. Please try again later." },
      { status: 429 },
    );
  }

  const body = await req.json().catch(() => ({}));
  const name = String(body.name || "").trim().slice(0, 120);
  const email = String(body.email || "").trim().toLowerCase().slice(0, 254);
  const company = String(body.company || "").trim().slice(0, 180);
  const roleDescription = String(body.roleDescription || "").trim().slice(0, 2000);
  const useCase = String(body.useCase || "").trim().slice(0, 5000);
  const products: string[] = Array.from(new Set(
    (Array.isArray(body.products) ? body.products : [])
      .map((entry: unknown) => String(entry))
      .filter(isDeveloperProduct),
  ));

  if (name.length < 2) return NextResponse.json({ ok: false, error: "Add your name." }, { status: 400 });
  if (!EMAIL.test(email)) return NextResponse.json({ ok: false, error: "Add a valid email address." }, { status: 400 });
  if (company.length < 2) return NextResponse.json({ ok: false, error: "Add the company or project name." }, { status: 400 });
  if (roleDescription.length < 20) {
    return NextResponse.json({ ok: false, error: "Tell us what your company does, in a sentence or two." }, { status: 400 });
  }
  if (useCase.length < 20) {
    return NextResponse.json({ ok: false, error: "Tell us why you want the API and what you will build." }, { status: 400 });
  }
  if (!products.length) {
    return NextResponse.json({ ok: false, error: "Choose at least one API." }, { status: 400 });
  }

  // A signed-in client is linked to their account so an approved key can be
  // tied back to them; an anonymous application still works.
  const account = await getClientAccountState().catch(() => null);

  const recent = await glashQuery<{ count: number }>(
    `select count(*)::int as count from public.developer_api_applications
      where lower(email) = lower($1) and created_at > now() - interval '24 hours'`,
    [email],
  );
  if (Number(recent[0]?.count || 0) >= 3) {
    return NextResponse.json(
      { ok: false, error: "We already have your request. Please allow time for review." },
      { status: 429 },
    );
  }

  const [application] = await glashQuery<{ id: string }>(
    `insert into public.developer_api_applications
       (client_user_id, applicant_name, company_name, email, website, role_description, use_case, products, expected_monthly_calls)
     values ($1::uuid, $2, $3, $4, $5, $6, $7, $8::text[], $9)
     returning id`,
    [
      account?.user?.id || null,
      name,
      company,
      email,
      String(body.website || "").trim().slice(0, 500) || null,
      roleDescription,
      useCase,
      products,
      Math.max(0, Math.min(10_000_000, Number(body.expectedMonthlyCalls) || 0)),
    ],
  );

  // The queue is only useful if somebody knows a request is in it.
  await notifyAdminFeatureEvent({
    permissionKeys: ["developer.view"],
    title: "New API access request",
    body: `${name} at ${company} asked for ${products.map(productName).join(", ")}.`,
    link: "/admin/developer",
    eyebrow: "Developer API",
    details: {
      Applicant: name,
      Company: company,
      Email: email,
      APIs: products.map(productName).join(", "),
    },
  }).catch(() => undefined);

  return NextResponse.json({ ok: true, id: application.id }, { status: 201 });
}
