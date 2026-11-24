import { NextRequest, NextResponse } from "next/server";

import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

/**
 * What we actually know about the company a proposal is addressed to.
 *
 * The proposals list shows a brand name and an address, and both can be
 * wrong in a way that is invisible there: a company matched to somebody
 * else's website still shows a plausible name beside a plausible address.
 * The only way to catch that is to put the website, the social accounts and
 * the research findings in front of a person before they send.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The domain of a url, for comparing one against another. */
function hostOf(value: string | null | undefined): string {
  if (!value) return "";
  try {
    const raw = /^https?:\/\//i.test(value) ? value : `https://${value}`;
    return new URL(raw).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return String(value).replace(/^www\./, "").toLowerCase();
  }
}

export async function GET(req: NextRequest) {
  const { denied, session } = await requireAdmin(req, "deals.proposals");
  if (denied || !session) return denied ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const id = String(req.nextUrl.searchParams.get("id") || "");
  if (!UUID.test(id)) return NextResponse.json({ ok: false, error: "Invalid proposal." }, { status: 400 });

  const proposal = await glashMaybeOne<{
    id: string; brand_name: string; target_url: string | null; social_url: string | null;
    recipient_email: string | null; focus_area: string | null; prospect_id: string | null;
  }>(
    `select id::text, brand_name, target_url, social_url, recipient_email, focus_area, prospect_id::text
       from public.deal_proposals where id = $1::uuid`,
    [id],
  );
  if (!proposal) return NextResponse.json({ ok: false, error: "Proposal not found." }, { status: 404 });

  const company = proposal.prospect_id
    ? await glashMaybeOne<Record<string, unknown>>(
      `select c.id::text, c.company_name, c.legal_name, c.domain, c.website, c.country, c.city,
              c.industry, c.employee_range, c.founded_year, c.activity_status, c.website_status,
              c.website_score, c.website_findings, c.socials, c.emails, c.phones, c.brief,
              c.pain_points, c.how_we_help, c.service_fit, c.competitors_local, c.competitors_global,
              c.deal_score, c.priority, c.sources, c.issues, c.design_score, c.design_review,
              c.website_stack_platform, c.enrichment_status, c.enriched_at::text, c.source_url,
              c.registry_status, c.registry_source
         from public.prospect_companies c where c.prospect_id = $1::uuid`,
      [proposal.prospect_id],
    )
    : null;

  const contacts = company?.id
    ? await glashQuery<{ full_name: string; job_title: string | null; email: string | null; seniority: string | null; source_url: string | null }>(
      `select full_name, job_title, email, seniority, source_url
         from public.prospect_company_contacts where company_id = $1::uuid order by seniority limit 20`,
      [company.id as string],
    ).catch(() => [])
    : [];

  const prospect = proposal.prospect_id
    ? await glashMaybeOne<Record<string, unknown>>(
      `select display_name, company_name, website, social_url, email, phone, location,
              notes, next_action, research_brief
         from public.deal_prospects where id = $1::uuid`,
      [proposal.prospect_id],
    )
    : null;

  // The checks a person would do by eye, done for them. Each is a reason to
  // look twice rather than a verdict: a company can legitimately use a
  // different domain for mail.
  const siteHost = hostOf((company?.website as string) || proposal.target_url);
  const mailHost = hostOf(proposal.recipient_email ? proposal.recipient_email.split("@")[1] : "");
  const warnings: string[] = [];
  if (siteHost && mailHost && !(mailHost === siteHost || mailHost.endsWith(`.${siteHost}`) || siteHost.endsWith(`.${mailHost}`))) {
    warnings.push(`The address is at ${mailHost}, which is not their website ${siteHost}. Check this is the same organisation.`);
  }
  if (proposal.recipient_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(proposal.recipient_email)) {
    warnings.push("That recipient is not a valid email address.");
  }
  if (!company) warnings.push("No research record is linked to this proposal, so nothing here was verified.");
  if (company && !company.enriched_at) warnings.push("This company has not been researched yet.");

  return NextResponse.json({
    ok: true,
    proposal,
    company,
    prospect,
    contacts,
    warnings,
    site_host: siteHost,
    mail_host: mailHost,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
