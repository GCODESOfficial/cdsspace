import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { logActivity } from "@/lib/activity-log";
import { recordProspectEvent } from "@/lib/deal-pipeline";
import { sanitizeCompanyCompetitors } from "@/lib/prospect-competitors";
import { normalizeBrandFindings } from "@/lib/prospect-brand";

/**
 * Moving a researched company from the prospect directory onto the prospect
 * checklist. Shared by the directory's Shortlist action and by the research
 * pass, which finishes the job for a company shortlisted before its research
 * was done.
 */

export function companyForOutput<T extends Record<string, unknown>>(company: T): T {
  const competitors = sanitizeCompanyCompetitors(company);
  const brandConsistency = normalizeBrandFindings(competitors.brand_consistency);
  const issues = Array.isArray(competitors.issues)
    ? competitors.issues.filter((issue) => issue !== "inconsistent_communications" || brandConsistency.some((finding) => finding.status === "differs"))
    : [];
  return {
    ...competitors,
    brand_consistency: brandConsistency,
    issues,
  };
}

/**
 * Copies a researched company onto the prospect checklist and starts its
 * pipeline. Shared by the explicit "Add to checklist" action and by
 * shortlisting, which readers reasonably expect to put a company on the list
 * rather than only flag it in this view.
 */
export async function promoteCompanyToChecklist(id: string, actor: string, reviewStatus: "promoted" | "shortlisted" = "promoted") {
    const storedCompany = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
    if (!storedCompany) return { error: "Company not found.", status: 404 } as const;
    const company = companyForOutput(storedCompany);
    if (company.prospect_id) return { error: "This company is already on the prospect checklist.", status: 409 } as const;

    /**
     * Nothing reaches the checklist before it has been researched.
     *
     * The checklist is the queue a proposal is written from, so a company
     * that arrives there unresearched becomes a proposal with nothing behind
     * it: a brief that says only what the register said, a website nobody
     * confirmed, and findings invented to fill the space. Bestest OU reached
     * the proposals list that way.
     *
     * The test is enriched_at rather than the status word, because that is
     * the moment research actually finished. A company re-queued after its
     * website turned out to be somebody else's has a status of queued and
     * last year's findings still attached, and it is the findings that would
     * be written about.
     */
    if (!storedCompany.enriched_at || storedCompany.enrichment_status !== "enriched") {
      return {
        error: `${company.company_name || "This company"} has not been researched yet, so there is nothing to write a proposal from. Research it first.`,
        status: 409,
      } as const;
    }

    const [contacts, countries] = await Promise.all([
      glashQuery<any>(`select * from public.prospect_company_contacts where company_id=$1 order by seniority`, [id]),
      glashQuery<any>(`select country from public.prospect_company_countries where company_id=$1 order by is_headquarters desc`, [id]),
    ]);
    const lead = contacts.find((contact) => contact.seniority === "decision_maker" && contact.email) || contacts.find((contact) => contact.email) || contacts[0];

    // The whole write-up is copied onto the checklist entry so the team can
    // edit it and add their own findings, leaving the researched record intact.
    const section = (title: string, body: string) => body.trim() ? `${title}\n${body.trim()}` : "";
    const bullets = (items: unknown[], format: (entry: any) => string) =>
      (Array.isArray(items) ? items : []).map((entry) => `- ${format(entry)}`).join("\n");

    const researchBrief = [
      section("SUMMARY", company.brief || ""),
      section("TRADING STATUS", company.activity_evidence || ""),
      section("PROFILE", [
        company.industry ? `Industry: ${company.industry}` : "",
        company.employee_count ? `Staff: ${company.employee_count}` : "",
        company.founded_year ? `Founded: ${company.founded_year}` : "",
        company.is_public ? `Publicly traded${company.ticker ? ` (${(company.stock_exchanges || []).join(", ")}: ${company.ticker})` : ""}` : "",
        countries.length ? `Countries: ${countries.map((entry) => entry.country).join(", ")}` : "",
        company.website ? `Website: ${company.website}` : "No website found",
      ].filter(Boolean).join("\n")),
      section("OPPORTUNITIES", bullets(company.pain_points, (entry) => String(entry))),
      section("HOW CDS SPACE HELPS", bullets(company.how_we_help, (entry) => String(entry))),
      section("SERVICE FIT", bullets(company.service_fit, (entry) => `${entry.service}: ${entry.reason}`)),
      section("WEBSITE FINDINGS", bullets(company.website_findings, (entry) => String(entry))
        + (company.website_score !== null ? `\n(Website score ${company.website_score} out of 100)` : "")),
      section("BRAND CONSISTENCY", bullets(company.brand_consistency, (entry) => `${entry.area} [${entry.status}]: ${entry.detail}`)),
      section("DOMAIN CONFIGURATION", bullets(company.domain_variants, (entry) => `${entry.host}: ${entry.note}`)),
      section("CONTACT ROUTES", [
        bullets(contacts, (entry) => `${entry.full_name}${entry.job_title ? `, ${entry.job_title}` : ""} (${entry.seniority.replace("_", " ")})${entry.email ? ` - ${entry.email}` : " - no public email"}`),
        bullets(company.emails, (entry) => `${entry.email} (${entry.kind})`),
        bullets(company.dns_contacts, (entry) => `${entry.value}: ${entry.detail}`),
        bullets(company.socials, (entry) => `${entry.platform}: ${entry.url}`),
      ].filter(Boolean).join("\n")),
      section("LOCAL COMPETITORS", bullets(company.competitors_local, (entry) => `${entry.type === "indirect" ? "Indirect" : "Direct"}: ${entry.name}${entry.note ? `: ${entry.note}` : ""}`)),
      section("GLOBAL COMPETITORS", bullets(company.competitors_global, (entry) => `${entry.type === "indirect" ? "Indirect" : "Direct"}: ${entry.name}${entry.note ? `: ${entry.note}` : ""}`)),
      section("OUTREACH ANGLE", company.outreach_angle || ""),
      section("SUGGESTED FIRST EMAIL", [company.outreach_subject ? `Subject: ${company.outreach_subject}` : "", company.outreach_email || ""].filter(Boolean).join("\n\n")),
      section("SOURCES", bullets((company.sources || []).slice(0, 15), (entry) => String(entry))),
      "OUR NOTES\n(Add your own findings here.)",
    ].filter(Boolean).join("\n\n");

    const notes = [
      company.brief,
      countries.length > 1 ? `Present in ${countries.length} countries: ${countries.map((entry) => entry.country).join(", ")}` : "",
      company.is_public ? `Publicly traded${company.ticker ? ` (${(company.stock_exchanges || []).join(", ")}: ${company.ticker})` : ""}` : "",
      company.employee_count ? `Approximately ${company.employee_count} staff` : "",
      company.pain_points?.length ? `Opportunities: ${company.pain_points.join(" | ")}` : "",
      company.how_we_help?.length ? `How CDS Space helps: ${company.how_we_help.join(" | ")}` : "",
      company.competitors_local?.length ? `Local competitors: ${company.competitors_local.map((entry: any) => `${entry.type}: ${entry.name}`).join("; ")}` : "",
      company.competitors_global?.length ? `Global competitors: ${company.competitors_global.map((entry: any) => `${entry.type}: ${entry.name}`).join("; ")}` : "",
      company.activity_evidence ? `Activity: ${company.activity_evidence}` : "",
    ].filter(Boolean).join("\n\n").slice(0, 6000);

    const prospect = await glashMaybeOne<any>(
      `insert into public.deal_prospects (category,display_name,company_name,website,social_url,email,phone,location,notes,next_action,status,created_by,updated_by,research_brief)
       values ('potential_client',$1,$2,$3,$4,$5,$6,$7,$8,$9,'ready',$10,$10,$11) returning *`,
      [
        lead?.full_name || company.company_name,
        company.company_name,
        company.website,
        company.socials?.[0]?.url || null,
        lead?.email || company.emails?.[0]?.email || null,
        lead?.phone || company.phones?.[0] || null,
        [company.city, company.hq_country || company.country].filter(Boolean).join(", ") || null,
        notes,
        company.outreach_angle || "Send the researched outreach email.",
        actor,
        researchBrief,
      ],
    );
    // prospect_id is what records "this is on the checklist", so the review
    // status is free to keep saying how it got there.
    await glashQuery(`update public.prospect_companies set prospect_id=$2, review_status=$4, updated_by=$3, updated_at=now() where id=$1`, [id, prospect.id, actor, reviewStatus]);
    // The moment the pipeline starts counting from.
    await recordProspectEvent({
      prospectId: prospect.id, stage: "shortlisted", type: "Shortlisted from prospect generation",
      detail: company.company_name, source: "prospect-generation", actor,
      metadata: { company_id: id, deal_score: company.deal_score },
    });
    await logActivity({
      action: "deals.prospect_generation.promote", page: "deals/prospect-generation", resource_type: "prospect_company",
      resource_id: id, resource_label: company.company_name, metadata: { prospect_id: prospect.id },
    });
    return { prospect, company: { ...company, prospect_id: prospect.id, review_status: reviewStatus } } as const;
}
