/**
 * The three agents that fill the top of the pipeline.
 *
 * Sourcing picks companies worth looking at. Verification decides whether
 * what the research found is solid enough to act on and puts the survivors on
 * the checklist. Address confirmation finds a way to reach them.
 *
 * They hand over through the company row. Sourcing raises a company's
 * research priority; verification looks for companies research has finished
 * with; address confirmation looks for checklist entries with no address.
 * None of them calls another, so one being slow or switched off holds up its
 * own step and loses nothing.
 */
import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";
import { promoteCompanyToChecklist } from "@/lib/prospect-checklist";
import { huntCompanyEmails } from "@/lib/prospect-email-hunt";
import { resolveLikelyAddresses } from "@/lib/email-finder";
import { usableDomain } from "@/lib/email-candidates";
import { isExcludedDomain } from "@/lib/prospect-exclusions";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

/**
 * Where we are selling, as the super admin set it.
 *
 * Kept in settings rather than in code because it is a commercial decision
 * that changes without a deploy. The defaults are the Americas and the Middle
 * East, which is the current focus.
 */
const DEFAULT_COUNTRIES = [
  "United States", "Canada", "Mexico", "Brazil", "Argentina", "Chile", "Colombia", "Peru",
  "United Arab Emirates", "Saudi Arabia", "Qatar", "Kuwait", "Bahrain", "Oman", "Jordan", "Israel", "Turkey",
];

function countriesFrom(settings: Record<string, unknown>): string[] {
  const configured = settings.countries;
  if (!Array.isArray(configured) || !configured.length) return DEFAULT_COUNTRIES;
  return configured.map((value) => String(value || "").trim()).filter(Boolean).slice(0, 80);
}

/**
 * Agent 2: brings companies in the target markets to the front of research.
 *
 * The register already holds a million companies waiting, so sourcing is not
 * fetching more names. It is choosing which names get looked at next, which
 * is the decision that actually decides what the pipeline produces.
 *
 * The handover is retry_requested_at. The research pass claims anything with
 * that set before it touches the ordinary queue, so stamping it is how a
 * company jumps the line. research_priority looks like the field for this and
 * is not: it is generated from the website and the country and cannot be
 * written to.
 */
async function runSourcing(context: AgentContext): Promise<AgentResult> {
  const countries = countriesFrom(context.config.settings);
  const actions: AgentAction[] = [];

  const candidates = await glashQuery<{ id: string; company_name: string; country: string | null; domain: string | null }>(
    `select id, company_name, country, domain
       from public.prospect_companies
      where enrichment_status = 'queued'
        and retry_requested_at is null
        and prospect_id is null
        and website is not null and website <> ''
        and (country = any($1) or hq_country = any($1))
        and company_name is not null
      order by research_priority asc, created_at desc
      limit $2`,
    [countries, context.budget],
  );

  for (const company of candidates) {
    if (context.outOfTime()) break;
    if (await context.alreadyActed("prospect_company", company.id, "sourced")) continue;

    await glashQuery(
      `update public.prospect_companies set retry_requested_at = now(), updated_at = now() where id = $1`,
      [company.id],
    );
    actions.push({
      subjectType: "prospect_company",
      subjectId: company.id,
      action: "sourced",
      outcome: "done",
      detail: { company: company.company_name, country: company.country, has_domain: Boolean(company.domain) },
    });
  }

  return {
    examined: candidates.length,
    actions,
    summary: actions.length
      ? `Queued ${actions.length} ${actions.length === 1 ? "company" : "companies"} for research across ${countries.length} target markets.`
      : "No new companies in the target markets were waiting for research.",
    detail: { countries: countries.slice(0, 12) },
  };
}

/**
 * Agent 3: decides whether a researched company is worth approaching, and
 * puts the ones that are on the checklist.
 *
 * The checks are deliberately about whether we know enough rather than
 * whether the company is impressive. A company with no website, an excluded
 * domain or nothing found about it cannot be written to honestly, and a
 * proposal built on a blank is worse than no proposal.
 */
async function runVerification(context: AgentContext): Promise<AgentResult> {
  const countries = countriesFrom(context.config.settings);
  const minimumScore = Number(context.config.settings.minimum_deal_score ?? 0) || 0;
  const actions: AgentAction[] = [];

  const candidates = await glashQuery<{
    id: string; company_name: string; domain: string | null; website: string | null;
    deal_score: number | null; website_status: string | null; activity_status: string | null; emails: unknown;
  }>(
    `select id, company_name, domain, website, deal_score, website_status, activity_status, emails
       from public.prospect_companies
      where enrichment_status = 'enriched'
        and prospect_id is null
        and coalesce(review_status, 'new') not in ('rejected', 'promoted', 'shortlisted')
        and (country = any($1) or hq_country = any($1))
      order by deal_score desc nulls last, enriched_at desc
      limit $2`,
    [countries, Math.max(context.budget * 3, context.budget)],
  );

  let promoted = 0;
  for (const company of candidates) {
    if (context.outOfTime() || promoted >= context.budget) break;
    if (await context.alreadyActed("prospect_company", company.id, "verified")) continue;

    // Each of these is a reason we could not write honestly about them.
    const reasons: string[] = [];
    if (!company.domain && !company.website) reasons.push("no website was found");
    if (company.domain && isExcludedDomain(company.domain)) reasons.push("the domain is on the exclusion list");
    if (company.activity_status === "inactive") reasons.push("the company looks inactive");
    if (company.website_status === "dead") reasons.push("the website does not respond");
    if (minimumScore && (company.deal_score ?? 0) < minimumScore) {
      reasons.push(`the score is below ${minimumScore}`);
    }

    if (reasons.length) {
      await glashQuery(
        `update public.prospect_companies set review_status = 'rejected', updated_at = now() where id = $1`,
        [company.id],
      );
      actions.push({
        subjectType: "prospect_company",
        subjectId: company.id,
        action: "verified",
        outcome: "skipped",
        detail: { company: company.company_name, reasons },
      });
      continue;
    }

    const result = await promoteCompanyToChecklist(company.id, `agent:${context.config.key}`, "promoted");
    if ("error" in result) {
      actions.push({
        subjectType: "prospect_company",
        subjectId: company.id,
        action: "verified",
        outcome: "failed",
        detail: { company: company.company_name, error: result.error },
      });
      continue;
    }
    promoted += 1;
    actions.push({
      subjectType: "prospect_company",
      subjectId: company.id,
      action: "verified",
      outcome: "done",
      detail: { company: company.company_name, score: company.deal_score },
    });
  }

  return {
    examined: candidates.length,
    actions,
    summary: promoted
      ? `Put ${promoted} ${promoted === 1 ? "company" : "companies"} on the checklist, and set aside ${actions.length - promoted} that could not be written about honestly.`
      : `Looked at ${candidates.length} researched ${candidates.length === 1 ? "company" : "companies"} and none were ready.`,
  };
}

/**
 * Agent 6: finds the address the proposal will go to, and says how sure it is.
 *
 * Reads the company's own pages and the contact box on its social profiles,
 * then falls back to the addresses it is likely to have, checked against its
 * own mail server where that server answers honestly.
 *
 * An address read off a page is recorded as the one to use. A guess is
 * recorded as a guess, and the proposal agent will not send to one unless the
 * super admin has said it may. A proposal that goes to an address nobody ever
 * had is worse than one that goes nowhere.
 */
async function runAddressConfirmation(context: AgentContext): Promise<AgentResult> {
  const acceptUnconfirmed = context.config.settings.accept_unconfirmed === true;
  const actions: AgentAction[] = [];

  const candidates = await glashQuery<{
    id: string; display_name: string; company_name: string | null; website: string | null;
    social_url: string | null; email: string | null;
  }>(
    `select id, display_name, company_name, website, social_url, email
       from public.deal_prospects
      where (email is null or email = '')
        and (website is not null and website <> '')
      order by created_at desc
      limit $1`,
    [context.budget],
  );

  for (const prospect of candidates) {
    if (context.outOfTime()) break;
    if (await context.alreadyActed("deal_prospect", prospect.id, "address_confirmed")) continue;

    const domain = usableDomain(prospect.website || "");
    if (!domain) {
      actions.push({
        subjectType: "deal_prospect",
        subjectId: prospect.id,
        action: "address_confirmed",
        outcome: "skipped",
        detail: { company: prospect.display_name, reason: "no usable domain" },
      });
      continue;
    }

    const found = await huntCompanyEmails({
      companyName: prospect.company_name || prospect.display_name,
      domain,
      website: prospect.website,
      country: null,
      socials: prospect.social_url ? [prospect.social_url] : [],
      budgetMs: 25_000,
    }).catch(() => null);

    // An address somebody published is a fact. Prefer one on their own domain.
    const published = (found?.emails || []).sort((a, b) => Number(b.on_domain) - Number(a.on_domain))[0];
    if (published) {
      await glashQuery(
        `update public.deal_prospects set email = $2, updated_at = now() where id = $1`,
        [prospect.id, published.email],
      );
      actions.push({
        subjectType: "deal_prospect",
        subjectId: prospect.id,
        action: "address_confirmed",
        outcome: "done",
        detail: { company: prospect.display_name, email: published.email, basis: "published", source: published.source_url },
      });
      continue;
    }

    // Nothing published. Build the likely ones and see if the mail server will
    // own up to any of them.
    const report = await resolveLikelyAddresses({ domain, people: [], known: [], limit: 20 }).catch(() => null);
    const accepted = report?.guesses.find((guess) => guess.state === "valid");
    const best = accepted || (acceptUnconfirmed ? report?.guesses[0] : undefined);

    if (!best) {
      actions.push({
        subjectType: "deal_prospect",
        subjectId: prospect.id,
        action: "address_confirmed",
        outcome: "skipped",
        detail: { company: prospect.display_name, reason: report?.note || "no address could be confirmed" },
      });
      continue;
    }

    await glashQuery(
      `update public.deal_prospects set email = $2, updated_at = now() where id = $1`,
      [prospect.id, best.email],
    );
    actions.push({
      subjectType: "deal_prospect",
      subjectId: prospect.id,
      action: "address_confirmed",
      outcome: "done",
      detail: {
        company: prospect.display_name,
        email: best.email,
        basis: accepted ? "accepted by their mail server" : "unconfirmed guess",
        note: report?.note,
      },
    });
  }

  const confirmed = actions.filter((action) => action.outcome === "done").length;
  return {
    examined: candidates.length,
    actions,
    summary: confirmed
      ? `Found an address for ${confirmed} of ${candidates.length}.`
      : `Looked at ${candidates.length} and could not confirm an address for any of them.`,
  };
}

export const sourcingAgent: AgentDefinition = {
  key: "prospect_sourcing",
  label: "Prospect sourcing",
  description: "Each day, brings companies in the target markets to the front of the research queue. Currently the Americas and the Middle East.",
  handsOverFrom: null,
  handsOverTo: "prospect_verification",
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 720,
    perRunLimit: 40,
    dailyLimit: 120,
    autonomy: "act",
    instructions: "Favour companies that already have a website, and companies whose industry we have delivered for before.",
    settings: { countries: DEFAULT_COUNTRIES },
  },
  run: runSourcing,
};

export const verificationAgent: AgentDefinition = {
  key: "prospect_verification",
  label: "Prospect verification",
  description: "Checks what research found, sets aside anything we could not write about honestly, and puts the rest on the checklist.",
  handsOverFrom: "prospect_sourcing",
  handsOverTo: "address_confirmation",
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 180,
    perRunLimit: 15,
    dailyLimit: 60,
    autonomy: "act",
    instructions: "Set aside anything where the website is dead, the company looks inactive, or there is too little to say something specific about them.",
    settings: { minimum_deal_score: 0 },
  },
  run: runVerification,
};

export const addressAgent: AgentDefinition = {
  key: "address_confirmation",
  label: "Address confirmation",
  description: "Reads their site and the contact box on their social profiles, then checks likely addresses against their own mail server.",
  handsOverFrom: "prospect_verification",
  handsOverTo: "proposal_writer",
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 120,
    perRunLimit: 10,
    dailyLimit: 60,
    autonomy: "act",
    instructions: "Prefer an address the company published itself. Never record a guess as though it were confirmed.",
    settings: { accept_unconfirmed: false },
  },
  run: runAddressConfirmation,
};
