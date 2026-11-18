/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-api-auth";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { proposalPdf } from "@/lib/deal-company-profile";
import { buildFollowUpEmail } from "@/lib/prospect-followup";
import { buildCandidates, usableDomain } from "@/lib/email-candidates";
import { verifyAddresses } from "@/lib/email-verify";
import { assertTrustedMutationOrigin } from "@/lib/intelligence/security";
import { checkIntelligenceRateLimit } from "@/lib/intelligence/rate-limit";
import { runDomainDiscoveryPass } from "@/lib/prospect-domain-discovery";
import { dedupeCandidates, harvestFromUrl, parseCompanyInput, type CompanyCandidate } from "@/lib/prospect-generation";
import { mergeCandidates, runRegistryImport } from "@/lib/prospect-import";
import { reverseEngineerFromEmails } from "@/lib/prospect-email-reverse";
import { runEnrichmentPass } from "@/lib/prospect-research-pass";
import { detectWebsiteStack, runStackDetectionPass } from "@/lib/prospect-stack-check";
import { activeResearchRun, advanceResearchRun, startResearchRun, stopResearchRun } from "@/lib/prospect-research-runner";
import { DIRECTORY_TARGET, SIZE_BANDS, companyNameKey, normalizeCountry, sizeBandFor } from "@/lib/prospect-directory";
import { clientSafeClaims } from "@/lib/prospect-claims";
import { PROSPECT_ISSUES, isProspectIssue } from "@/lib/prospect-issues";
import { activeIntakeRun, advanceIntakeRun, startIntakeRun, stopIntakeRun } from "@/lib/prospect-intake-runner";
import { registryCatalogue, registryFor } from "@/lib/prospect-registries";
import { browserConfigured, browserSetupHint } from "@/lib/prospect-browser";
import { logActivity } from "@/lib/activity-log";
import { recordProspectEvent } from "@/lib/deal-pipeline";
import { companiesFromWebsites } from "@/lib/prospect-websites";
import { huntCompanyEmails } from "@/lib/prospect-email-hunt";
import { auditForAiSearch } from "@/lib/prospect-ai-audit";
import { writeFirstEmail } from "@/lib/prospect-outreach-writer";
import { CDS_SENDER } from "@/lib/ai/cds-voice";
import { EMAIL_LOGO_CID } from "@/lib/email-logo";
import { emailCoverHtml, isEmailCoverPath, loadEmailCover } from "@/lib/email-cover";
import { sendEmail } from "@/lib/email-from";
import { brandedEmailHtml } from "@/lib/email-template";
import { sanitizeCompanyCompetitors } from "@/lib/prospect-competitors";
import { companyForOutput, promoteCompanyToChecklist } from "@/lib/prospect-checklist";
import { normalizeBrandFindings } from "@/lib/prospect-brand";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const PERMISSION = "deals.prospects";



// Enrichment is a live crawl, so a request handles a small slice and the page
// keeps calling back until the queue drains. That keeps a directory of millions
// moving without any single request exceeding the execution ceiling.
const MAX_BATCH = 8;
const DEFAULT_BATCH = 4;

// Above this many matching rows the list view reports an estimate. Counting ten
// million rows exactly on every keystroke is not worth the table scan.
const EXACT_COUNT_LIMIT = 50_000;

/**
 * The columns a collapsed list row actually renders. The research columns left
 * out here - competitors, brand consistency, pain points, the drafted outreach
 * email, the crawl findings - are the bulk of a company record: selecting all
 * 60 columns made a page of 100 companies a 694 KB response, of which roughly
 * seven tenths was never on screen. They are fetched per company by
 * `resource=company` when a row is expanded or an action needs them.
 */
const LIST_COLUMNS = [
  "id", "company_name", "domain", "website", "industry", "city", "country", "hq_country",
  "country_count", "employee_count", "employee_range", "size_band", "founded_year",
  "is_public", "stock_exchanges", "ticker", "is_startup",
  "activity_status", "website_status", "website_score", "issues",
  // What the site is built with. Two short text values, and the collapsed row
  // shows them, because "WordPress, confirmed" is the whole rebuild pitch.
  "website_stack", "website_stack_platform", "website_stack_confidence",
  // Needed even though the collapsed row never prints it: companyForOutput()
  // decides whether the "inconsistent communications" chip is honest by asking
  // whether any brand finding actually differs. Without it every row would
  // quietly lose that issue.
  "brand_consistency",
  "deal_score", "priority", "enrichment_status", "enrichment_error",
  "review_status", "prospect_id", "batch_id", "name_key", "created_at", "updated_at",
].join(", ");


function str(value: unknown, max = 4000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** Escapes text destined for the outreach email body. */
function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A first email as it arrives: the optional cover, then the message as paragraphs. */
function outreachEmailHtml(input: { message: string; subject: string; coverSrc: string }) {
  return brandedEmailHtml(
    (input.coverSrc ? emailCoverHtml(input.coverSrc) : "")
    + input.message
      .split(/\n{2,}/)
      .map((paragraph) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#334155;">${escapeHtml(paragraph).replace(/\n/g, "<br />")}</p>`)
      .join(""),
    { preheader: input.subject.slice(0, 120) },
  );
}

function uuid(value: unknown) {
  const candidate = str(value, 80);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate) ? candidate : "";
}

function intValue(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.round(parsed))) : fallback;
}

function boolValue(value: unknown) {
  if (value === "true" || value === true) return true;
  if (value === "false" || value === false) return false;
  return null;
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** How the registers spell the United States. */
const US_NAMES = ["united states", "united states of america", "usa", "u.s.a.", "us", "u.s.", "america"];
// Estonia's open register is large enough to crowd the list on its own.
const ESTONIA_NAMES = ["estonia", "republic of estonia", "eesti", "ee"];

// A company found under a different spelling in another country's register is
// still the company being searched for. At most this many are folded in, which
// is far more than a person reads in one page of results.
const ALIAS_MATCH_LIMIT = 500;

/** Ids of companies whose alternate names match every word typed. */
async function aliasMatches(tokens: string[]): Promise<string[]> {
  if (!tokens.length) return [];
  const values: string[] = [];
  const clauses = tokens.map((token) => {
    const key = companyNameKey(token) || token.toLowerCase();
    const contains = token.length >= 3;
    values.push(contains ? `%${token}%` : `${token}%`);
    const aliasIndex = values.length;
    values.push(contains ? `%${key}%` : `${key}%`);
    return `(alias ilike $${aliasIndex} or name_key ilike $${values.length})`;
  });
  const rows = await glashQuery<any>(
    `select distinct company_id from public.prospect_company_aliases
      where ${clauses.join(" and ")} limit ${ALIAS_MATCH_LIMIT}`,
    values,
  );
  return rows.map((row) => row.company_id);
}

/** Builds the shared where clause for every filtered company query. */
async function companyFilters(params: URLSearchParams) {
  const conditions: string[] = [];
  const values: unknown[] = [];
  const add = (clause: (index: number) => string, value: unknown) => {
    values.push(value);
    conditions.push(clause(values.length));
  };

  // The filter panel is a set of checklists, so every one of these arrives as
  // a comma separated set. One value behaves exactly as it did before.
  const list = (name: string, cap: number) => Array.from(new Set(
    str(params.get(name), cap).split(",").map((value) => value.trim()).filter(Boolean),
  ));
  const status = list("status", 120);
  const review = list("review", 120);
  const priority = list("priority", 120);
  const websiteStatus = list("website_status", 200);
  const activity = list("activity", 120);
  const country = list("country", 600);
  const industry = list("industry", 600);
  const sizeBand = list("size_band", 200).filter((band) => SIZE_BANDS.some((entry) => entry.value === band));
  const letter = str(params.get("letter"), 1);
  const query = str(params.get("q"), 120);
  const batchId = uuid(params.get("batch_id"));
  const isPublic = boolValue(params.get("is_public"));
  const isStartup = boolValue(params.get("is_startup"));
  const multiCountry = boolValue(params.get("multi_country"));
  const hasWebsite = boolValue(params.get("has_website"));
  const hideInactive = boolValue(params.get("hide_inactive"));
  const hideQueued = boolValue(params.get("hide_queued"));
  const hideShortlisted = boolValue(params.get("hide_shortlisted"));
  const excludeUs = boolValue(params.get("exclude_us"));
  const addedRecently = boolValue(params.get("added_recently"));
  const hideBroken = boolValue(params.get("hide_broken"));
  const excludeEstonia = boolValue(params.get("exclude_ee"));
  const stack = list("stack", 120);
  // Only a reading the server itself backed up. A lone .php link is recorded
  // as "likely" and stays out of a filter a salesperson acts on.
  const phpConfirmed = boolValue(params.get("php_confirmed"));

  // One checked value stays an equality test so the planner keeps using the
  // same index; several become "any of these".
  const oneOf = (column: string, chosen: string[]) => {
    if (!chosen.length) return;
    if (chosen.length === 1) add((index) => `${column} = $${index}`, chosen[0]);
    else add((index) => `${column} = any($${index}::text[])`, chosen);
  };
  oneOf("enrichment_status", status);
  oneOf("review_status", review);
  oneOf("priority", priority);
  oneOf("website_status", websiteStatus);
  oneOf("activity_status", activity);
  oneOf("size_band", sizeBand);
  oneOf("website_stack", stack);
  if (phpConfirmed === true) conditions.push("website_stack = 'php' and website_stack_confidence = 'confirmed'");
  if (industry.length === 1) add((index) => `industry ilike $${index}`, `%${industry[0]}%`);
  else if (industry.length > 1) {
    add((index) => `exists (select 1 from unnest($${index}::text[]) as wanted(label) where prospect_companies.industry ilike '%' || wanted.label || '%')`, industry);
  }
  if (batchId) add((index) => `batch_id = $${index}`, batchId);
  // A company is only ever marked public or startup on positive evidence, so
  // "not listed" has to mean "not proven listed" rather than "proven private".
  if (isPublic === true) conditions.push("is_public is true");
  if (isPublic === false) conditions.push("is_public is not true");
  if (isStartup === true) conditions.push("is_startup is true");
  if (isStartup === false) conditions.push("is_startup is not true");
  if (multiCountry === true) conditions.push("country_count > 1");
  // A company the register already calls dead is never worth showing by default.
  // A dormant company is not trading either, so hiding "inactive" has to mean
  // both. It used to exclude only the literal 'inactive' status, which is why
  // dormant companies kept appearing under a filter meant to remove them.
  // 'unknown' is left in: that is a company nobody has researched yet, not one
  // known to be dead, and excluding it would hide most of the directory.
  if (hideInactive === true) conditions.push("coalesce(activity_status, 'unknown') not in ('inactive', 'dormant')");
  // A company still waiting on research has nothing to judge yet, so the list
  // can be narrowed to the ones that have actually been looked at.
  if (hideQueued === true) conditions.push("enrichment_status <> 'queued'");
  // Companies already taken forward, so a sweep shows only what is still to
  // be judged. Being on the checklist is the durable record of that, and it
  // outlives the review state: a company that was shortlisted and has since
  // been promoted has still been dealt with and must not come back.
  if (hideShortlisted === true) {
    conditions.push("prospect_id is null and coalesce(review_status, 'new') <> 'shortlisted'");
  }
  // What arrived this week. created_at is never null on this table, and it is
  // indexed, so the window stays an index read rather than a scan.
  if (addedRecently === true) conditions.push("created_at >= now() - interval '7 days'");
  // A broken website usually means a company that is winding down or never got
  // going. Hiding them leaves the serious, reachable businesses. Either record
  // of it counts: the website check's status or the issue it raised.
  if (hideBroken === true) {
    conditions.push("coalesce(website_status, 'unknown') <> 'broken' and not (coalesce(issues, '{}'::text[]) && array['broken_website']::text[])");
  }
  if (hasWebsite === true) conditions.push("website is not null");
  if (hasWebsite === false) conditions.push("website is null");
  if (/^[a-z]$/i.test(letter)) add((index) => `name_key like $${index}`, `${letter.toLowerCase()}%`);

  // Issue filters. Several selected means "has all of these", which is how a
  // person reads two switches held down together.
  const issues = (params.get("issues") || params.get("issue") || "")
    .split(",")
    .map((value) => value.trim())
    .filter(isProspectIssue);
  const uniqueIssues = Array.from(new Set(issues));
  const storedIssues = uniqueIssues.filter((issue) => issue !== "inconsistent_communications");
  if (storedIssues.length) add((index) => `issues @> $${index}::text[]`, storedIssues);
  if (uniqueIssues.includes("inconsistent_communications")) {
    // Older rows inferred inconsistency from different file bytes or dimensions.
    // Filter only on a remaining evidence-backed difference, matching the card.
    conditions.push(`exists (
      select 1 from jsonb_array_elements(coalesce(brand_consistency, '[]'::jsonb)) as brand_finding
      where brand_finding->>'status' = 'differs'
        and coalesce(brand_finding->>'detail', '') !~* 'different image file from the closest brand image|does not match any brand image.*different shape|does not visibly carry the company name'
    )`);
  }

  // The summary cards above the list stand for a theme rather than one rule,
  // so they filter on "has any of these" and the card count is the same test.
  const anyIssues = Array.from(new Set(
    (params.get("issues_any") || "").split(",").map((value) => value.trim()).filter(isProspectIssue),
  ));
  if (anyIssues.length) add((index) => `issues && $${index}::text[]`, anyIssues);

  // A decision maker we can actually write to, which is what the summary card
  // above the list counts.
  if (boolValue(params.get("reachable_decision_maker")) === true) {
    conditions.push(`exists (
      select 1 from public.prospect_company_contacts pcc
       where pcc.company_id = prospect_companies.id
         and pcc.seniority = 'decision_maker' and pcc.email is not null
    )`);
  }

  // Search matches every word typed, in any order, anywhere inside the name,
  // the normalised name, the alternate names, the domain or the industry. So
  // "vistra" finds "Vistra Corp" and "Vistra Energy", and "lagos bank" finds a
  // bank in Lagos however the two words are arranged in its registered name.
  let rank = "";
  if (query) {
    const tokens = query.split(/\s+/).filter(Boolean).slice(0, 5);
    const tokenClauses: string[] = [];
    for (const token of tokens) {
      const key = companyNameKey(token) || token.toLowerCase();
      // Two characters are too few for a trigram lookup, so a short word is
      // matched as the start of a name rather than as a scan for it anywhere.
      const contains = token.length >= 3;
      values.push(contains ? `%${token}%` : `${token}%`);
      const nameIndex = values.length;
      values.push(contains ? `%${key}%` : `${key}%`);
      const keyIndex = values.length;
      tokenClauses.push(`(
        company_name ilike $${nameIndex}
        or name_key ilike $${keyIndex}
        or domain ilike $${nameIndex}
        or industry ilike $${nameIndex}
      )`);
    }

    // Alternate names are matched by id rather than by an `exists` subquery on
    // the alias table. The subquery reads cheaply on its own, but sitting
    // inside the same OR it stops the planner using the trigram indexes on the
    // company columns, which turned a 10ms search into a 1.9s scan of every
    // row. Resolving the ids first keeps both halves on an index.
    const aliasIds = await aliasMatches(tokens);
    let searchClause = tokenClauses.join(" and ");
    if (aliasIds.length) {
      values.push(aliasIds);
      searchClause = `(${searchClause} or id = any($${values.length}::uuid[]))`;
    }
    conditions.push(searchClause);

    // The whole phrase, for ordering only: an exact name first, then a name
    // starting with what was typed, then everything else that matched.
    // Written inline rather than as a parameter because the ordering is shared
    // with the count query, which binds the same value list and would reject a
    // parameter it does not itself reference. companyNameKey() leaves only
    // letters, digits and spaces, so there is nothing here to escape.
    const whole = companyNameKey(query);
    if (whole) rank = `case when name_key = '${whole}' then 0 when name_key like '${whole}%' then 1 else 2 end`;
  }

  const foundedFrom = Number(params.get("founded_from"));
  const foundedTo = Number(params.get("founded_to"));
  if (Number.isFinite(foundedFrom) && foundedFrom > 1500) add((index) => `founded_year >= $${index}`, Math.round(foundedFrom));
  if (Number.isFinite(foundedTo) && foundedTo > 1500) add((index) => `founded_year <= $${index}`, Math.round(foundedTo));

  // Deal score band. The two ends are independent, so "below 50" is a top end
  // alone, "50 and above" a bottom end alone, and clicking a company's score
  // badge sends the same number as both ends to gather everyone who scored it.
  const scoreFrom = Number(params.get("score_from"));
  const scoreTo = Number(params.get("score_to"));
  if (Number.isFinite(scoreFrom) && params.get("score_from")) add((index) => `deal_score >= $${index}`, Math.min(100, Math.max(0, Math.round(scoreFrom))));
  if (Number.isFinite(scoreTo) && params.get("score_to")) add((index) => `deal_score <= $${index}`, Math.min(100, Math.max(0, Math.round(scoreTo))));

  const staffFrom = Number(params.get("staff_from"));
  const staffTo = Number(params.get("staff_to"));
  if (Number.isFinite(staffFrom) && staffFrom > 0) add((index) => `employee_count >= $${index}`, Math.round(staffFrom));
  if (Number.isFinite(staffTo) && staffTo > 0) add((index) => `employee_count <= $${index}`, Math.round(staffTo));

  const exchanges = list("exchange", 200).map((value) => value.toUpperCase());
  if (exchanges.length === 1) add((index) => `stock_exchanges @> $${index}::jsonb`, JSON.stringify([exchanges[0]]));
  else if (exchanges.length > 1) {
    // Listed on any of the chosen exchanges. The containment test per value
    // keeps the existing jsonb index usable.
    add((index) => `exists (select 1 from unnest($${index}::text[]) as wanted(code) where prospect_companies.stock_exchanges @> to_jsonb(array[wanted.code]))`, exchanges);
  }

  // Country is a presence row, not a column, so a company trading in six
  // countries is found by any of the six without being stored six times.
  if (country.length) {
    values.push(country.map((value) => value.toLowerCase()));
    conditions.push(`exists (select 1 from public.prospect_company_countries pcc where pcc.company_id = prospect_companies.id and lower(pcc.country) = any($${values.length}::text[]))`);
  }

  // United States companies turn up in every register, so the list can be
  // narrowed to everywhere else. Matched on the spellings the registers use,
  // and on the home country rather than on everywhere a company trades.
  const excludedCountries = [
    ...(excludeUs === true ? US_NAMES : []),
    ...(excludeEstonia === true ? ESTONIA_NAMES : []),
  ];
  if (excludedCountries.length) {
    values.push(excludedCountries);
    // A company with no recorded country is not a United States company, so
    // the empty fallback keeps it in the list rather than letting NULL drop it.
    conditions.push(`coalesce(lower(nullif(trim(hq_country), '')), lower(nullif(trim(country), '')), '') <> all($${values.length}::text[])`);
  }

  return { where: conditions.length ? `where ${conditions.join(" and ")}` : "", values, rank };
}

// Email found first, then the most visible issues (see
// 20261030_prospect_issue_ranking.sql, which mirrors companyForOutput's rule
// for which issues are shown).
const OUTREACH_RANK = "public.prospect_has_email(emails) desc, public.prospect_visible_issue_count(issues, brand_consistency) desc";

const SORTS: Record<string, string> = {
  score: "deal_score desc, updated_at desc",
  // Reading the directory from the weakest prospect upward is how you find
  // the ones worth fixing or dropping, so it is offered beside the default.
  score_asc: "deal_score asc, updated_at desc",
  name_asc: "name_key asc",
  name_desc: "name_key desc",
  founded_new: "founded_year desc nulls last",
  founded_old: "founded_year asc nulls last",
  staff_desc: "employee_count desc nulls last",
  staff_asc: "employee_count asc nulls last",
  countries: "country_count desc, deal_score desc",
  newest: "created_at desc",
};

/**
 * Only for a result set past the exact-count ceiling, where counting for real
 * would mean scanning the directory. The caller has already counted up to the
 * ceiling in the same round trip as the page itself.
 */
async function estimateCompanies(where: string, values: unknown[], sampled: number) {
  const plan = await glashQuery<any>(`explain (format json) select 1 from public.prospect_companies ${where}`, values);
  const rows = plan?.[0]?.["QUERY PLAN"]?.[0]?.Plan?.["Plan Rows"];
  return { total: Math.max(sampled, Math.round(Number(rows) || sampled)), estimated: true };
}

export async function GET(req: NextRequest) {
  const { denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;
  const params = req.nextUrl.searchParams;
  const resource = str(params.get("resource"), 40) || "summary";

  try {
    if (resource === "summary") {
      // All overview figures are trigger-maintained. This is intentionally one
      // small database round trip: full-table country and industry aggregates
      // took close to twenty seconds once the directory reached 1.6m records
      // and could outlive the hosting proxy request.
      const [summary] = await glashQuery<any>(`select
        (select coalesce(json_object_agg(bucket, value), '{}'::json)
           from public.prospect_directory_counters) counters,
        (select coalesce(json_agg(to_jsonb(batch_row) order by batch_row.created_at desc), '[]'::json)
           from (select * from public.prospect_import_batches order by created_at desc limit 30) batch_row) batches,
        (select coalesce(json_agg(json_build_object('country', country_row.label, 'companies', country_row.company_count)
                                  order by country_row.company_count desc, country_row.label), '[]'::json)
           from (select label, company_count from public.prospect_directory_facets
                  where facet = 'country' order by company_count desc, label limit 25) country_row) top_countries,
        (select coalesce(json_agg(industry_row.label order by industry_row.company_count desc, industry_row.label), '[]'::json)
           from (select label, company_count from public.prospect_directory_facets
                  where facet = 'industry' order by company_count desc, label limit 40) industry_row) industries,
        (select count(*)::int from public.prospect_directory_facets
          where facet = 'country' and company_count > 0) countries_covered,
        -- The issue cards. A gin index on issues makes each of these an index
        -- lookup rather than a scan, so they stay inside the one round trip.
        (select count(*)::int from public.prospect_companies
          where issues && array['outdated_website']::text[]) issue_outdated_website,
        (select count(*)::int from public.prospect_companies
          where issues && array['poor_branding','inconsistent_communications']::text[]) issue_poor_branding,
        (select count(*)::int from public.prospect_companies
          where issues && array['non_responsive_website']::text[]) issue_non_responsive,
        (select count(*)::int from public.prospect_companies
          where issues && array['poor_social_design']::text[]) issue_poor_social_design,
        (select count(*)::int from public.prospect_companies
          where issues && array['broken_website']::text[]) issue_broken_website,
        -- Rebuild candidates: a site our own checker read as PHP.
        (select count(*)::int from public.prospect_companies
          where website_stack = 'php') issue_php_website,
        (select count(*)::int from public.prospect_companies
          where website is not null and coalesce(website_status, 'unknown') <> 'missing'
            and website_stack_at is null) stack_unread,
        -- How fast the directory is growing. The created_at index keeps these
        -- to a short range read of the newest rows.
        (select count(*)::int from public.prospect_companies
          where created_at >= now() - interval '24 hours') added_last_day,
        (select count(*)::int from public.prospect_companies
          where created_at >= now() - interval '7 days') added_last_week`);
      const counters = summary?.counters || {};
      const value = (bucket: string) => Number(counters[bucket] || 0);
      return NextResponse.json({
        totals: {
          total: value("total"),
          queued: value("enrichment:queued"),
          running: value("enrichment:running"),
          enriched: value("enrichment:enriched"),
          failed: value("enrichment:failed"),
          active_companies: value("activity:active"),
          needs_website: value("website:outdated") + value("website:missing") + value("website:broken"),
          high_priority: value("priority:high"),
          promoted: value("review:promoted"),
          multi_country: value("multi_country"),
          countries_covered: Number(summary?.countries_covered || 0),
          reachable_decision_makers: value("reachable_decision_makers"),
          issue_outdated_website: Number(summary?.issue_outdated_website || 0),
          issue_poor_branding: Number(summary?.issue_poor_branding || 0),
          issue_non_responsive: Number(summary?.issue_non_responsive || 0),
          issue_poor_social_design: Number(summary?.issue_poor_social_design || 0),
          issue_broken_website: Number(summary?.issue_broken_website || 0),
          issue_php_website: Number(summary?.issue_php_website || 0),
          stack_unread: Number(summary?.stack_unread || 0),
          added_last_day: Number(summary?.added_last_day || 0),
          added_last_week: Number(summary?.added_last_week || 0),
        },
        batches: summary?.batches || [],
        topCountries: summary?.top_countries || [],
        industries: summary?.industries || [],
        target: DIRECTORY_TARGET,
      });
    }

    if (resource === "registries") {
      const runs = await glashQuery<any>(
        `select registry_key, id, label, cursor, exhausted, created_count, last_run_at
         from public.prospect_import_batches where registry_key is not null
         order by last_run_at desc nulls last limit 50`,
      );
      return NextResponse.json({
        registries: registryCatalogue(),
        runs,
        intake: await activeIntakeRun(),
        browser: { connected: browserConfigured(), hint: browserSetupHint() },
      });
    }

    if (resource === "companies") {
      const { where, values, rank } = await companyFilters(params);
      const limit = intValue(params.get("limit"), 50, 1, 200);
      const offset = intValue(params.get("offset"), 0, 0, 5_000_000);
      // When a name has been typed, the closest name comes first whatever the
      // chosen sort. After that the directory is ranked for outreach: a
      // company with an email found leads, because outreach can start on it
      // today; within each, the more issues it shows the higher it sits, and a
      // company with nothing to fix comes last. The chosen sort orders what is
      // left. The ranking matches the rank indexes exactly, which is what keeps
      // this answering from an index rather than a full sort.
      const sort = `${rank ? `${rank}, ` : ""}${OUTREACH_RANK}, ${SORTS[str(params.get("sort"), 20)] || SORTS.score}`;

      // The page, its contacts, its countries and the total all arrive in ONE
      // round trip. They used to be four queries in two waves, and against a
      // remote database the round trip is the whole cost: each of these answers
      // in well under a millisecond, while every wave paid the full network
      // latency again. That is what made a filter click feel slow.
      const [bundle] = await glashQuery<any>(
        `with page as (
           select ${LIST_COLUMNS} from public.prospect_companies ${where} order by ${sort} limit ${limit} offset ${offset}
         ), matched as (
           select p.*, row_number() over () as list_position from page p
         )
         select
           (select coalesce(json_agg(to_jsonb(m) - 'list_position' order by m.list_position), '[]'::json)
              from matched m) companies,
           (select count(*)::bigint
              from (select 1 from public.prospect_companies ${where} limit ${EXACT_COUNT_LIMIT + 1}) sample) total,
           (select coalesce(json_agg(to_jsonb(c) order by c.seniority, c.full_name), '[]'::json)
              from public.prospect_company_contacts c
             where c.company_id in (select id from matched)) contacts,
           (select coalesce(json_agg(json_build_object('company_id', pc.company_id, 'country', pc.country)
                                     order by pc.is_headquarters desc, pc.country), '[]'::json)
              from public.prospect_company_countries pc
             where pc.company_id in (select id from matched)) countries`,
        values,
      );

      const rows: any[] = bundle?.companies || [];
      const contacts: any[] = bundle?.contacts || [];
      const countries: any[] = bundle?.countries || [];

      // Past the exact-count ceiling the true total is not worth a full scan,
      // so the planner's estimate stands in. That extra trip is rare, and never
      // happens on a filter narrow enough for anyone to read the results.
      const sampled = Number(bundle?.total || 0);
      const count = sampled <= EXACT_COUNT_LIMIT
        ? { total: sampled, estimated: false }
        : await estimateCompanies(where, values, sampled);

      return NextResponse.json({
        companies: rows.map((rawRow) => {
          const row = companyForOutput(rawRow);
          return {
            ...row,
            contacts: contacts.filter((contact) => contact.company_id === row.id),
            countries: countries.filter((entry) => entry.company_id === row.id).map((entry) => entry.country),
          };
        }),
        total: count.total,
        estimated: count.estimated,
      });
    }

    // One company in full, for a row the reader has opened. The research
    // columns live here rather than in every list row, which is what keeps a
    // page of a hundred companies small enough to arrive quickly.
    if (resource === "company") {
      const id = uuid(params.get("id"));
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const [bundle] = await glashQuery<any>(
        `select
           (select to_jsonb(c) from public.prospect_companies c where c.id = $1) company,
           (select coalesce(json_agg(to_jsonb(pc) order by pc.seniority, pc.full_name), '[]'::json)
              from public.prospect_company_contacts pc where pc.company_id = $1) contacts,
           (select coalesce(json_agg(pcc.country order by pcc.is_headquarters desc, pcc.country), '[]'::json)
              from public.prospect_company_countries pcc where pcc.company_id = $1) countries,
           -- The proposals written for this company, so a follow-up can carry
           -- one as a PDF without leaving the page to find it.
           (select coalesce(json_agg(json_build_object('id', dp.id, 'title', dp.title, 'status', dp.status, 'created_at', dp.created_at)
                     order by dp.created_at desc), '[]'::json)
              from public.deal_proposals dp
             where dp.prospect_id = (select c2.prospect_id from public.prospect_companies c2 where c2.id = $1)
               and dp.prospect_id is not null) proposals`,
        [id],
      );
      if (!bundle?.company) return NextResponse.json({ error: "That company is no longer in the directory." }, { status: 404 });
      return NextResponse.json({
        company: {
          ...companyForOutput(bundle.company),
          contacts: bundle.contacts || [],
          countries: bundle.countries || [],
          proposals: bundle.proposals || [],
        },
      });
    }

    if (resource === "export") {
      const { where, values } = await companyFilters(params);
      const limit = intValue(params.get("limit"), 50_000, 1, 200_000);
      const rows = await glashQuery<any>(`select * from public.prospect_companies ${where} order by deal_score desc limit ${limit}`, values);
      const ids = rows.map((row) => row.id);
      const [contacts, countries] = await Promise.all([
        ids.length ? glashQuery<any>(`select * from public.prospect_company_contacts where company_id = any($1::uuid[]) and seniority = 'decision_maker'`, [ids]) : [],
        ids.length ? glashQuery<any>(`select company_id, country from public.prospect_company_countries where company_id = any($1::uuid[])`, [ids]) : [],
      ]);
      const header = ["Company", "Domain", "Website", "HQ country", "Countries", "Country count", "Industry", "Staff", "Size band", "Founded", "Publicly traded", "Exchanges", "Ticker", "Startup", "Activity", "Website status", "Website score", "Deal score", "Priority", "Decision makers", "Decision maker emails", "General emails", "Socials", "Brief", "Opportunities", "How we help", "Service fit", "Local competitors", "Global competitors", "Outreach subject", "Outreach email"];
      const lines = [header.join(",")];
      for (const rawRow of rows) {
        const row = companyForOutput(rawRow);
        const rowContacts = contacts.filter((contact) => contact.company_id === row.id);
        const rowCountries = countries.filter((entry) => entry.company_id === row.id).map((entry) => entry.country);
        lines.push([
          row.company_name, row.domain, row.website, row.hq_country, rowCountries.join("; "), row.country_count,
          row.industry, row.employee_count, row.size_band, row.founded_year,
          row.is_public === null ? "" : row.is_public ? "yes" : "no",
          (row.stock_exchanges || []).join("; "), row.ticker,
          row.is_startup === null ? "" : row.is_startup ? "yes" : "no",
          row.activity_status, row.website_status, row.website_score, row.deal_score, row.priority,
          rowContacts.map((contact: any) => `${contact.full_name} (${contact.job_title || "unknown"})`).join("; "),
          rowContacts.map((contact: any) => contact.email).filter(Boolean).join("; "),
          (row.emails || []).map((entry: any) => entry.email).join("; "),
          (row.socials || []).map((entry: any) => entry.url).join("; "),
          row.brief,
          (row.pain_points || []).join(" | "),
          (row.how_we_help || []).join(" | "),
          (row.service_fit || []).map((entry: any) => entry.service).join("; "),
          (row.competitors_local || []).map((entry: any) => `${entry.type}: ${entry.name}`).join("; "),
          (row.competitors_global || []).map((entry: any) => `${entry.type}: ${entry.name}`).join("; "),
          row.outreach_subject, row.outreach_email,
        ].map(csvCell).join(","));
      }
      return new NextResponse(lines.join("\n"), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="cdsspace-directory-${new Date().toISOString().slice(0, 10)}.csv"`,
        },
      });
    }

    return NextResponse.json({ error: "Unknown resource." }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Prospect generation could not be loaded." }, { status: 500 });
  }
}


export async function POST(req: NextRequest) {
  const { session, denied } = await requireAdmin(req, PERMISSION);
  if (denied) return denied;
  if (!assertTrustedMutationOrigin(req)) return NextResponse.json({ error: "Untrusted request origin." }, { status: 403 });
  const actor = session?.email || "admin";

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const action = str(body.action, 40);

  try {
    if (action === "import") {
      const rate = checkIntelligenceRateLimit(`prospect-import:${actor}`, 60, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Import limit reached for this hour. Try again shortly." }, { status: 429 });

      const sourceKind = body.source_kind === "url"
        ? "url"
        : body.source_kind === "email"
          ? "email"
          : body.source_kind === "website"
            ? "website"
            : "text";
      const rawInput = str(body.raw_input, 4_000_000);
      const sourceUrl = str(body.source_url, 1000);
      const country = normalizeCountry(str(body.country, 60));
      const maxPages = intValue(body.max_pages, 5, 1, 40);
      const render = body.render === true;
      const scrolls = intValue(body.scrolls, 12, 0, 60);
      const clickSelector = str(body.click_selector, 200);
      if (sourceKind === "url" && !sourceUrl) return NextResponse.json({ error: "Paste the link to the company list." }, { status: 400 });
      if (sourceKind === "text" && !rawInput) return NextResponse.json({ error: "Paste the company details to research." }, { status: 400 });
      if (sourceKind === "email" && !rawInput) return NextResponse.json({ error: "Paste the email addresses to work back from." }, { status: 400 });
      if (sourceKind === "website" && !rawInput) return NextResponse.json({ error: "Paste the website addresses to add." }, { status: 400 });

      let candidates: CompanyCandidate[] = [];
      let warnings: string[] = [];
      let label = str(body.label, 180);
      let emailOutcomes: Awaited<ReturnType<typeof reverseEngineerFromEmails>>["outcomes"] = [];
      if (sourceKind === "url") {
        const harvest = await harvestFromUrl(sourceUrl, { country, maxPages, render, scrolls, clickSelector: clickSelector || undefined });
        candidates = harvest.candidates;
        warnings = harvest.warnings;
        label = label || harvest.title || harvest.sourceUrl;
      } else if (sourceKind === "website") {
        // Each address is opened so the company arrives under the name its own
        // site uses, rather than a word taken off the domain.
        const sites = await companiesFromWebsites(rawInput, { country });
        candidates = parseCompanyInput(sites.text, { country, source_url: sourceUrl || null });
        if (!sites.urls.length) warnings.push("No website addresses were found in what was pasted.");
        if (sites.unreadable.length) {
          warnings.push(`${sites.unreadable.length} ${sites.unreadable.length === 1 ? "site" : "sites"} could not be opened, so ${sites.unreadable.length === 1 ? "its name was" : "their names were"} taken from the address. Research will correct this.`);
        }
        label = label || `${sites.urls.length} ${sites.urls.length === 1 ? "website" : "websites"}`;
      } else if (sourceKind === "email") {
        // Each address is worked back to the company that owns its domain.
        const reversed = await reverseEngineerFromEmails({
          raw: rawInput,
          country,
          sourceUrl: sourceUrl || null,
          lookupWebsites: body.lookup_websites !== false,
        });
        candidates = reversed.candidates;
        emailOutcomes = reversed.outcomes;
        const free = reversed.outcomes.filter((entry) => entry.status === "free_mailbox");
        const unusable = reversed.outcomes.filter((entry) => entry.status === "unusable");
        const merged = reversed.outcomes.filter((entry) => entry.status === "merged");
        if (free.length) warnings.push(`${free.length} address${free.length === 1 ? "" : "es"} belong to a mailbox provider rather than a company, so no company could be worked back from ${free.length === 1 ? "it" : "them"}.`);
        if (unusable.length) warnings.push(`${unusable.length} entr${unusable.length === 1 ? "y" : "ies"} could not be read as an email address.`);
        if (merged.length) warnings.push(`${merged.length} address${merged.length === 1 ? "es" : "es"} shared a company with another address and were merged into it.`);
        if (reversed.resolvedFromWebsite) warnings.push(`${reversed.resolvedFromWebsite} company name${reversed.resolvedFromWebsite === 1 ? " was" : "s were"} read from the company's own website rather than guessed from the domain.`);
        label = label || `Emails, ${new Date().toISOString().slice(0, 10)}`;
      } else {
        candidates = parseCompanyInput(rawInput, { country, source_url: sourceUrl || null });
        label = label || `Pasted list, ${new Date().toISOString().slice(0, 10)}`;
      }
      if (!candidates.length) {
        return NextResponse.json({
          error: sourceKind === "email"
            ? warnings[0] || "No company could be worked back from those addresses."
            : warnings[0] || "No companies could be read from that input. Include company names or website addresses.",
          warnings,
          emailOutcomes,
        }, { status: 422 });
      }

      const entries = dedupeCandidates(candidates);
      const batch = await glashMaybeOne<any>(
        `insert into public.prospect_import_batches (label,source_kind,source_url,raw_input,status,discovered_count,created_by)
         values ($1,$2,$3,$4,'parsed',$5,$6) returning *`,
        [label, sourceKind, sourceUrl || null, sourceKind === "url" ? "" : rawInput.slice(0, 100_000), entries.length, actor],
      );
      const { created, merged, countriesAdded } = await mergeCandidates(entries, batch.id, actor);
      await glashQuery(
        `update public.prospect_import_batches set created_count=$2, duplicate_count=$3, updated_at=now() where id=$1`,
        [batch.id, created, merged],
      );
      await logActivity({
        action: "deals.prospect_generation.import", page: "deals/prospect-generation", resource_type: "prospect_batch",
        resource_id: batch.id, resource_label: label, metadata: { discovered: entries.length, created, merged, countriesAdded },
      });
      return NextResponse.json({
        batch: { ...batch, created_count: created, duplicate_count: merged },
        created, merged, countriesAdded, discovered: entries.length, warnings, emailOutcomes,
      });
    }

    if (action === "import_registry") {
      const rate = checkIntelligenceRateLimit(`prospect-registry:${actor}`, 600, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Registry import limit reached for this hour. Try again shortly." }, { status: 429 });

      const key = str(body.registry, 40);
      if (!registryFor(key)) return NextResponse.json({ error: "Unknown register." }, { status: 400 });
      const result = await runRegistryImport({ registryKey: key, actor, slices: intValue(body.slices, 3, 1, 10) });
      const batch = await glashMaybeOne<any>(`select * from public.prospect_import_batches where id=$1`, [result.batchId]);
      await logActivity({
        action: "deals.prospect_generation.registry", page: "deals/prospect-generation", resource_type: "prospect_batch",
        resource_id: result.batchId, resource_label: registryFor(key)!.label,
        metadata: { created: result.created, merged: result.merged, done: result.done },
      });
      return NextResponse.json({ ...result, batch });
    }

    if (action === "start_research") {
      // The run belongs to the server from here: closing the page no longer
      // stops it, and it keeps going until stopped or the admin signs out.
      const run = await startResearchRun({ actorKey: actor, actorName: body.actor_name ? String(body.actor_name) : null });
      void advanceResearchRun({ batches: 1 }).catch(() => undefined);
      return NextResponse.json({ ok: true, run });
    }

    if (action === "start_intake") {
      // The inflow belongs to the server from here: closing the page no longer
      // stops it, and companies keep arriving from every ready source in turn.
      const run = await startIntakeRun({ actorKey: actor, actorName: body.actor_name ? String(body.actor_name) : null });
      void advanceIntakeRun({ sources: 1 }).catch(() => undefined);
      return NextResponse.json({ ok: true, intake: run });
    }

    if (action === "stop_intake") {
      const stopped = await stopIntakeRun({ reason: "an admin stopped it" });
      return NextResponse.json({ ok: true, stopped, intake: await activeIntakeRun() });
    }

    if (action === "intake_status") {
      return NextResponse.json({ ok: true, intake: await activeIntakeRun() });
    }

    if (action === "stop_research") {
      const stopped = await stopResearchRun({ reason: "an admin stopped it" });
      return NextResponse.json({ ok: true, stopped, run: await activeResearchRun() });
    }

    if (action === "research_status") {
      return NextResponse.json({ ok: true, run: await activeResearchRun() });
    }

    if (action === "enrich_batch") {
      const rate = checkIntelligenceRateLimit(`prospect-enrich:${actor}`, 2000, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Research limit reached for this hour. Try again shortly." }, { status: 429 });
      // The work itself lives in a library so the background runner can do the
      // same pass when nobody has the page open.
      const result = await runEnrichmentPass({
        limit: intValue(body.limit, DEFAULT_BATCH, 1, MAX_BATCH),
        actor,
        batchId: uuid(body.batch_id),
        companyId: uuid(body.id),
      });
      return NextResponse.json(result);
    }

    if (action === "discover_domains") {
      // The cheap pass: DNS and one search, no AI. A company whose website is
      // found becomes a priority row for ordinary research on its next sweep.
      const rate = checkIntelligenceRateLimit(`prospect-discover:${actor}`, 4000, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Discovery limit reached for this hour. Try again shortly." }, { status: 429 });
      const result = await runDomainDiscoveryPass({ limit: intValue(body.limit, 25, 1, 50), actor });
      return NextResponse.json(result);
    }

    if (action === "detect_stacks") {
      // Our own checker, one homepage fetch per company, no model and no paid
      // service. Run in batches so a click always returns inside the request
      // timeout and the caller can keep going.
      const limit = intValue(body.limit, 25, 1, 200);
      const result = await runStackDetectionPass({ limit, actor });
      return NextResponse.json(result);
    }

    if (action === "detect_stack") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const company = await glashMaybeOne<any>(`select id, company_name, website from public.prospect_companies where id=$1`, [id]);
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
      if (!company.website) return NextResponse.json({ error: "This company has no website to read." }, { status: 400 });

      const detection = await detectWebsiteStack(company.website);
      const isPhp = detection.stack === "php";
      await glashQuery(
        `update public.prospect_companies
            set website_stack = $2,
                website_stack_platform = $3,
                website_stack_confidence = $4,
                website_stack_evidence = $5::jsonb,
                website_stack_at = now(),
                issues = case when $6::boolean
                  then (select array_agg(distinct issue) from unnest(issues || array['php_website']) as issue)
                  else array_remove(issues, 'php_website') end,
                updated_by = $7,
                updated_at = now()
          where id = $1::uuid`,
        [id, detection.stack, detection.platform, detection.confidence, JSON.stringify(detection.evidence), isPhp, actor],
      );
      return NextResponse.json({ detection });
    }

    if (action === "requeue") {
      const id = uuid(body.id);
      // A retry goes to the front of the queue. Only companies that failed, or
      // that have sat in "running" for 15 minutes (a pass that died), are put
      // back; one being researched right now is left to finish.
      const rows = id
        ? await glashQuery<any>(`update public.prospect_companies set enrichment_status='queued', enrichment_attempts=0, enrichment_error=null, retry_requested_at=now(), updated_at=now() where id=$1 returning id`, [id])
        : await glashQuery<any>(`update public.prospect_companies set enrichment_status='queued', enrichment_attempts=0, enrichment_error=null, retry_requested_at=now(), updated_at=now()
            where enrichment_status = 'failed'
               or (enrichment_status = 'running' and updated_at < now() - interval '15 minutes')
            returning id`);
      return NextResponse.json({ requeued: rows.length });
    }

    if (action === "add_country") {
      const id = uuid(body.id);
      const country = normalizeCountry(str(body.country, 60));
      if (!id || !country) return NextResponse.json({ error: "A company and a country are required." }, { status: 400 });
      await glashQuery(
        `insert into public.prospect_company_countries (company_id,country,is_headquarters) values ($1,$2,false) on conflict do nothing`,
        [id, country],
      );
      const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
      return NextResponse.json({ company });
    }

    if (action === "merge") {
      const keepId = uuid(body.keep_id);
      const mergeId = uuid(body.merge_id);
      if (!keepId || !mergeId || keepId === mergeId) return NextResponse.json({ error: "Two different companies are required." }, { status: 400 });
      const [keep, drop] = await Promise.all([
        glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [keepId]),
        glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [mergeId]),
      ]);
      if (!keep || !drop) return NextResponse.json({ error: "Company not found." }, { status: 404 });
      // Country rows, contacts, and the discarded spelling move to the kept row.
      await glashQuery(`insert into public.prospect_company_countries (company_id,country,registration_id,source_url)
        select $1, country, registration_id, source_url from public.prospect_company_countries where company_id=$2
        on conflict do nothing`, [keepId, mergeId]);
      await glashQuery(`update public.prospect_company_contacts set company_id=$1 where company_id=$2`, [keepId, mergeId]);
      await glashQuery(`insert into public.prospect_company_aliases (company_id,alias,name_key) values ($1,$2,$3) on conflict do nothing`,
        [keepId, drop.company_name, drop.name_key]);
      await glashQuery(`delete from public.prospect_companies where id=$1`, [mergeId]);
      return NextResponse.json({ ok: true });
    }

    if (action === "update_company") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const review = str(body.review_status, 20);
      if (review && !["new", "shortlisted", "promoted", "rejected"].includes(review)) {
        return NextResponse.json({ error: "Unknown review status." }, { status: 400 });
      }
      const company = await glashMaybeOne<any>(
        `update public.prospect_companies set review_status=coalesce($2, review_status), notes=coalesce($3, notes), updated_by=$4, updated_at=now()
         where id=$1 returning *`,
        [id, review || null, typeof body.notes === "string" ? str(body.notes, 4000) : null, actor],
      );
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });

      // Shortlisting is what a reader means by "keep this one", so it puts the
      // company on the prospect checklist as well as flagging it here. Without
      // this the shortlist was a marker that lived only in this view and the
      // checklist stayed empty. Only a researched company can be copied over;
      // one still queued keeps the flag and joins the list once research lands.
      if (review === "shortlisted" && !company.prospect_id && company.enrichment_status === "enriched") {
        const promoted = await promoteCompanyToChecklist(id, actor, "shortlisted");
        if (!("error" in promoted)) return NextResponse.json({ company: promoted.company, prospect: promoted.prospect });
      }
      return NextResponse.json({ company });
    }

    if (action === "promote") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const result = await promoteCompanyToChecklist(id, actor);
      if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
      return NextResponse.json(result);
    }

    if (action === "rewrite_outreach") {
      // A live audit plus a model call, so it is metered per admin.
      const rate = checkIntelligenceRateLimit(`prospect-rewrite:${actor}`, 60, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Rewrite limit reached for this hour. Try again shortly." }, { status: 429 });
      if (!process.env.OPENAI_API_KEY) return NextResponse.json({ error: "AI writing is not configured on this deployment." }, { status: 503 });

      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });

      // The audit is re-run live rather than read from the last enrichment, so
      // the email quotes what is true today. A site fixed last week should not
      // be criticised for last month's markup.
      const audit = await auditForAiSearch({
        companyName: company.company_name,
        website: company.website,
        domain: company.domain,
        socials: Array.isArray(company.socials) ? company.socials : [],
        brandFindings: normalizeBrandFindings(company.brand_consistency),
      });

      // Diagnosis before pitch: the writer first works out what the company is
      // and what its website is for, keeps only findings that matter to that,
      // and ends on a small question rather than a request for a meeting.
      let written;
      try {
        written = await writeFirstEmail({
          company: {
            company_name: company.company_name,
            website: company.website,
            industry: company.industry,
            country: company.hq_country || company.country,
            brief: company.brief,
            employee_range: company.employee_range,
            is_public: company.is_public,
            // Only what we observed and can point at. A sentence recording
            // that our own check could not read something is not a fact about
            // this company, and a prospect who checks will know it.
            website_findings: clientSafeClaims(company.website_findings),
            pain_points: clientSafeClaims(company.pain_points),
            website_stack: company.website_stack,
            website_stack_platform: company.website_stack_platform,
            website_stack_confidence: company.website_stack_confidence,
          },
          findings: audit.findings,
          strengths: audit.strengths,
        });
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : "The email could not be written. Try again." }, { status: 502 });
      }
      const subject = str(written.subject, 300).trim();
      const message = str(written.message, 20_000).trim();

      // Kept on the company so the next person to open it starts from the
      // rewritten version rather than the original enrichment draft.
      await glashQuery(
        `update public.prospect_companies set outreach_subject=$2, outreach_email=$3, updated_by=$4, updated_at=now() where id=$1`,
        [id, subject, message, actor],
      );

      return NextResponse.json({ subject, message, audit, reasoning: { essence: written.essence, observation: written.observation, why_it_matters: written.why_it_matters } });
    }

    if (action === "find_emails") {
      // A live crawl per click, so it is rate limited per admin rather than
      // per company: the cost is ours, whichever company is being searched.
      const rate = checkIntelligenceRateLimit(`prospect-email-hunt:${actor}`, 40, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Email search limit reached for this hour. Try again shortly." }, { status: 429 });

      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });

      const report = await huntCompanyEmails({
        companyName: company.company_name,
        domain: company.domain,
        website: company.website,
        country: company.country || company.hq_country,
      });

      // Reading the company's pages finds what it chose to publish, which is
      // often one shared mailbox and sometimes nothing. The addresses that get
      // a reply are the ones nobody puts on a website, so the likely ones are
      // built and then put to the company's own mail server. A guess that the
      // server has not confirmed is never merged into the company record: it
      // is offered to the person, marked as a guess, to use or discard.
      const contacts = await glashQuery<{ full_name: string; job_title: string | null }>(
        `select full_name, job_title from public.prospect_company_contacts where company_id = $1 limit 12`,
        [id],
      ).catch(() => []);
      const domain = usableDomain(company.domain || company.website);
      const knownAddresses = (Array.isArray(company.emails) ? company.emails : []).map((entry: any) => String(entry?.email || ""));
      const candidates = domain
        ? buildCandidates({
          domain,
          people: contacts.map((contact) => ({ fullName: contact.full_name, jobTitle: contact.job_title })),
          known: [...knownAddresses, ...report.emails.map((found) => found.email)],
          limit: 48,
        })
        : [];
      const checked = candidates.length
        ? await verifyAddresses({ domain, emails: candidates.map((candidate) => candidate.email), limit: 48 })
        : { verdicts: [], catchAll: false, checked: false, note: "" };
      const byEmail = new Map(checked.verdicts.map((verdict) => [verdict.email, verdict]));
      const guesses = candidates
        .map((candidate) => ({ ...candidate, ...(byEmail.get(candidate.email) || { state: "unknown" as const, detail: "Not checked." }) }))
        // A rejected address is noise. Keep what the server confirmed, and
        // what it would not answer for, which a person may still judge.
        .filter((candidate) => candidate.state !== "invalid")
        .sort((a, b) => (a.state === b.state ? 0 : a.state === "valid" ? -1 : 1))
        .slice(0, 24);

      // Merge into what enrichment already found rather than replacing it: an
      // address discovered earlier is not invalidated by a later search.
      const existing: Array<{ email: string; source_url: string; kind: string }> = Array.isArray(company.emails) ? company.emails : [];
      const merged = [...existing];
      let added = 0;
      for (const found of report.emails) {
        if (merged.some((entry) => String(entry.email).toLowerCase() === found.email)) continue;
        merged.push({ email: found.email, source_url: found.source_url, kind: found.kind });
        added += 1;
      }
      if (added) {
        await glashQuery(
          `update public.prospect_companies set emails=$2::jsonb, updated_by=$3, updated_at=now() where id=$1`,
          [id, JSON.stringify(merged), actor],
        );
      }

      return NextResponse.json({
        found: report.emails,
        added,
        emails: merged,
        visited: report.visited,
        channels: report.channels,
        exhausted: report.exhausted,
        // Built, not found. The composer shows these apart from the addresses
        // that were actually read off a page.
        guesses,
        guess_note: checked.catchAll
          ? "This domain accepts any address, so none of these could be confirmed."
          : checked.note,
      });
    }

    if (action === "add_email") {
      const id = uuid(body.id);
      const email = str(body.email, 320).trim().toLowerCase();
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return NextResponse.json({ error: "That is not a valid email address." }, { status: 400 });

      const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
      const existing: Array<{ email: string; source_url: string; kind: string }> = Array.isArray(company.emails) ? company.emails : [];
      if (existing.some((entry) => String(entry.email).toLowerCase() === email)) {
        return NextResponse.json({ emails: existing, added: 0 });
      }
      // Recorded as entered by hand, so nobody later mistakes it for something
      // the research actually verified.
      const merged = [...existing, { email, source_url: `manual:${actor}`, kind: "manual" }];
      await glashQuery(
        `update public.prospect_companies set emails=$2::jsonb, updated_by=$3, updated_at=now() where id=$1`,
        [id, JSON.stringify(merged), actor],
      );
      return NextResponse.json({ emails: merged, added: 1 });
    }

    if (action === "preview_outreach") {
      // The email exactly as it will arrive, for the composer's preview. The
      // cover is inlined here only because a preview cannot read attachments;
      // the sent email carries it as an inline attachment instead.
      const message = str(body.message, 20_000).trim();
      const subject = str(body.subject, 300).trim();
      const coverPath = body.cover_storage_path ? String(body.cover_storage_path) : "";
      if (coverPath && !isEmailCoverPath(coverPath)) return NextResponse.json({ error: "That cover image is not valid. Upload it again." }, { status: 400 });
      const cover = coverPath ? await loadEmailCover(coverPath) : null;
      const coverSrc = cover ? `data:image/webp;base64,${cover.content.toString("base64")}` : "";
      return NextResponse.json({
        // The logo is an attachment in the real email; the preview shows the file.
        html: outreachEmailHtml({ message, subject, coverSrc }).split(`cid:${EMAIL_LOGO_CID}`).join("/navbar/CDS%20Logo.svg"),
        from: `${CDS_SENDER.name}, CDS Space`,
      });
    }

    if (action === "draft_follow_up") {
      const rate = checkIntelligenceRateLimit(`prospect-follow-up:${actor}`, 60, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Draft limit reached for this hour. Try again shortly." }, { status: 429 });

      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });
      if (!company.last_outreach_message) {
        return NextResponse.json({ error: "No first email was sent from here, so there is nothing to follow up." }, { status: 409 });
      }

      // The proposal is what a follow-up has to offer, so it is read before
      // the email is written rather than merely attached afterwards.
      const attachProposalId = uuid(body.attach_proposal_id);
      let proposalSummary = "";
      if (attachProposalId) {
        const proposal = await glashMaybeOne<any>(
          `select id, prospect_id, title, focus_area, content from public.deal_proposals where id=$1`,
          [attachProposalId],
        );
        if (!proposal || !company.prospect_id || proposal.prospect_id !== company.prospect_id) {
          return NextResponse.json({ error: "That proposal belongs to a different company." }, { status: 403 });
        }
        const content = proposal.content && typeof proposal.content === "object" ? proposal.content : {};
        proposalSummary = [proposal.title, content.executive_summary, content.opportunity, content.next_step]
          .filter(Boolean).join("\n\n");
      }

      const drafted = await buildFollowUpEmail({
        companyName: company.company_name,
        previous: {
          subject: company.last_outreach_subject || "",
          message: company.last_outreach_message || "",
          sentAt: company.last_outreach_at ? new Date(company.last_outreach_at).toISOString() : null,
        },
        proposalSummary,
        attachingProposal: Boolean(attachProposalId),
      });
      return NextResponse.json({ ...drafted, previous_sent_at: company.last_outreach_at });
    }

    if (action === "send_outreach") {
      const rate = checkIntelligenceRateLimit(`prospect-outreach:${actor}`, 120, 60 * 60 * 1000);
      if (!rate.allowed) return NextResponse.json({ error: "Outreach limit reached for this hour. Try again shortly." }, { status: 429 });

      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      const company = await glashMaybeOne<any>(`select * from public.prospect_companies where id=$1`, [id]);
      if (!company) return NextResponse.json({ error: "Company not found." }, { status: 404 });

      const recipients = Array.from(new Set(
        (Array.isArray(body.recipients) ? body.recipients : [])
          .map((value: unknown) => str(value, 320).trim().toLowerCase())
          .filter((value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)),
      )) as string[];
      if (!recipients.length) return NextResponse.json({ error: "Add at least one valid email address." }, { status: 400 });
      if (recipients.length > 10) return NextResponse.json({ error: "Send to at most 10 addresses at a time." }, { status: 400 });

      const subject = str(body.subject, 300).trim();
      const message = str(body.message, 20_000).trim();
      if (!subject) return NextResponse.json({ error: "A subject is required." }, { status: 400 });
      if (!message) return NextResponse.json({ error: "The email body is empty." }, { status: 400 });

      const coverPath = body.cover_storage_path ? String(body.cover_storage_path) : "";
      if (coverPath && !isEmailCoverPath(coverPath)) return NextResponse.json({ error: "That cover image is not valid. Upload it again." }, { status: 400 });
      const cover = coverPath ? await loadEmailCover(coverPath) : null;
      const html = outreachEmailHtml({ message, subject, coverSrc: cover ? `cid:${cover.cid}` : "" });

      // The proposal travels with the email when asked for. A reader who will
      // not follow a link from a stranger still opens an attachment, and a
      // follow-up carrying the actual document is the whole reason to send it.
      let proposalDocument: { filename: string; content: Buffer; contentType: string } | null = null;
      const attachProposalId = uuid(body.attach_proposal_id);
      if (attachProposalId) {
        const proposal = await glashMaybeOne<any>(`select * from public.deal_proposals where id=$1`, [attachProposalId]);
        if (!proposal) return NextResponse.json({ error: "That proposal could not be found." }, { status: 404 });
        // A proposal may only be attached to the company it was written for.
        if (!company.prospect_id || proposal.prospect_id !== company.prospect_id) {
          return NextResponse.json({ error: "That proposal belongs to a different company." }, { status: 403 });
        }
        try {
          proposalDocument = await proposalPdf(proposal);
        } catch {
          return NextResponse.json({ error: "The proposal PDF could not be prepared." }, { status: 500 });
        }
      }

      // One message per recipient. A shared To line would show every prospect
      // the others we are approaching.
      const failed: string[] = [];
      for (const to of recipients) {
        try {
          // Sent in the CEO's name: a first email from a person, not a company.
          // A first approach to someone who never asked to hear from us, so
          // it carries an unsubscribe link and honours the list.
          const attachments = [...(cover ? [cover] : []), ...(proposalDocument ? [proposalDocument] : [])];
          await sendEmail({ to, subject, html, text: message, kind: "marketing", fromName: `${CDS_SENDER.name}, CDS Space`, ...(attachments.length ? { attachments } : {}) });
        } catch {
          failed.push(to);
        }
      }
      const sent = recipients.length - failed.length;
      if (!sent) return NextResponse.json({ error: "The email could not be sent to any of the addresses." }, { status: 502 });

      // What was sent, kept on the company itself so a follow-up can be
      // written from it. This used to live only on a pipeline event, which
      // exists only once a company is on the checklist.
      await glashQuery(
        `update public.prospect_companies
            set last_outreach_subject = $2, last_outreach_message = $3,
                last_outreach_at = now(), outreach_count = coalesce(outreach_count, 0) + 1,
                updated_at = now()
          where id = $1`,
        [id, subject, message],
      ).catch(() => undefined);

      await logActivity({
        action: "deals.prospect_generation.outreach", page: "deals/prospect-generation", resource_type: "prospect_company",
        resource_id: id, resource_label: company.company_name,
        metadata: { sent, failed: failed.length, recipients, attached_proposal: proposalDocument ? attachProposalId : null },
      });
      // Outreach only moves the pipeline for a company already on the checklist.
      if (company.prospect_id) {
        await recordProspectEvent({
          prospectId: company.prospect_id, stage: "contacted", type: "Outreach email sent",
          detail: `${subject} (${sent} of ${recipients.length} delivered)`, source: "prospect-generation", actor,
          // The text is kept so the pipeline can show the conversation later.
          metadata: { recipients, sent, failed: failed.length, subject, message: message.slice(0, 8000) },
        });
      }

      return NextResponse.json({ sent, failed });
    }

    if (action === "delete_company") {
      const id = uuid(body.id);
      if (!id) return NextResponse.json({ error: "A company is required." }, { status: 400 });
      await glashQuery(`delete from public.prospect_companies where id=$1`, [id]);
      return NextResponse.json({ ok: true });
    }

    if (action === "delete_batch") {
      const id = uuid(body.batch_id);
      if (!id) return NextResponse.json({ error: "A batch is required." }, { status: 400 });
      await glashQuery(`delete from public.prospect_companies where batch_id=$1 and review_status <> 'promoted'`, [id]);
      await glashQuery(`delete from public.prospect_import_batches where id=$1`, [id]);
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The request could not be completed." }, { status: 500 });
  }
}
