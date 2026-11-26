/**
 * The agent that checks a company record is about one company.
 *
 * Xenon Pharmaceuticals Inc reached the checklist with the website
 * xenon.bot, a service that saves Discord servers, and a research summary
 * reading "Xenon saves your Discord server" printed directly under the
 * industry "Pharmaceuticals". Every field was filled in. Nothing had failed.
 * The record was simply about two companies at once, and the next step would
 * have been a proposal telling a pharmaceutical company about its Discord
 * bot.
 *
 * So this looks for fields that contradict each other rather than fields that
 * are missing, and when it finds one it takes the website off the record and
 * sends the company back for research instead of guessing which half is
 * right. Guessing is what produced the record.
 */
import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";
import { checkBrandRecord } from "@/lib/brand-validation";
import { detectCompanyLanguage } from "@/lib/company-language";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

type Row = {
  id: string;
  company_name: string;
  website: string | null;
  industry: string | null;
  brief: string | null;
  socials: unknown;
  prospect_id: string | null;
  country: string | null;
  language_code: string | null;
};

async function runBrandCheck(context: AgentContext): Promise<AgentResult> {
  const actions: AgentAction[] = [];

  // Companies on the checklist that have not yet had a proposal written.
  // After that the contradiction is already in a document.
  const candidates = await glashQuery<Row>(
    `select c.id::text, c.company_name, c.website, c.industry, c.brief, c.socials, c.prospect_id::text,
            coalesce(c.country, c.hq_country) as country, c.language_code
       from public.prospect_companies c
       join public.deal_prospects p on p.id = c.prospect_id
      where c.website is not null and c.website <> ''
        and not exists (select 1 from public.deal_proposals d where d.prospect_id = p.id)
      order by c.updated_at desc
      limit $1`,
    [context.budget * 2],
  );

  let checked = 0;
  let rejected = 0;

  for (const row of candidates) {
    if (context.outOfTime() || checked >= context.budget) break;
    if (await context.alreadyActed("prospect_company", row.id, "brand_checked")) continue;

    const socials = Array.isArray(row.socials)
      ? (row.socials as Array<{ url?: string; platform?: string }>)
        .map((entry) => ({ url: String(entry?.url || ""), platform: entry?.platform || null }))
        .filter((entry) => entry.url)
      : [];

    const result = await checkBrandRecord({
      companyName: row.company_name,
      website: row.website,
      industry: row.industry,
      brief: row.brief,
      socials,
    }).catch(() => null);
    checked += 1;

    if (!result) {
      actions.push({
        subjectType: "prospect_company",
        subjectId: row.id,
        action: "brand_checked",
        outcome: "failed",
        detail: { company: row.company_name, reason: "the record could not be checked" },
      });
      continue;
    }

    // A site that would not load tells us nothing about whose it is, so the
    // record is left alone and looked at again another day.
    if (!result.siteRead) {
      actions.push({
        subjectType: "prospect_company",
        subjectId: row.id,
        action: "brand_checked",
        outcome: "skipped",
        detail: { company: row.company_name, reason: "their site could not be read, so nothing was concluded" },
      });
      continue;
    }

    if (!result.mismatches.length) {
      // The record holds together, so while the site is in hand, work out
      // what language they do business in. A proposal in the wrong language
      // is read by whoever has the best English rather than by the person it
      // was written for.
      let language = row.language_code;
      if (!language) {
        const found = await detectCompanyLanguage({ website: row.website, country: row.country }).catch(() => null);
        if (found) {
          language = found.code;
          await glashQuery(
            `update public.prospect_companies set language_code = $2, language_basis = $3, updated_at = now() where id = $1::uuid`,
            [row.id, found.code, `${found.basis}${found.evidence ? `: ${found.evidence}` : ""}`.slice(0, 300)],
          ).catch(() => []);
        }
      }
      actions.push({
        subjectType: "prospect_company",
        subjectId: row.id,
        action: "brand_checked",
        outcome: "done",
        detail: { company: row.company_name, checked: result.checked, agrees: true, language },
      });
      continue;
    }

    // Something contradicts something else. The website is the field most
    // likely to be the wrong one, because it is the one that was guessed, so
    // it goes and the company returns to research rather than being judged.
    await glashQuery(
      `update public.prospect_companies
          set website = null, domain = null, enrichment_status = 'queued', enriched_at = null,
              domain_search_at = null, domain_search_method = null, domain_search_evidence = null,
              review_status = 'new', retry_requested_at = now(), updated_at = now()
        where id = $1::uuid`,
      [row.id],
    );
    if (row.prospect_id) {
      await glashQuery(
        `update public.deal_prospects set website = null, email = null, updated_at = now() where id = $1::uuid`,
        [row.prospect_id],
      ).catch(() => []);
    }

    rejected += 1;
    actions.push({
      subjectType: "prospect_company",
      subjectId: row.id,
      action: "brand_checked",
      outcome: "done",
      detail: {
        company: row.company_name,
        website_removed: row.website,
        mismatches: result.mismatches,
      },
    });
  }

  return {
    examined: candidates.length,
    actions,
    summary: rejected
      ? `Checked ${checked} and sent ${rejected} back for research: their own fields disagreed about which company they were.`
      : checked
        ? `Checked ${checked} ${checked === 1 ? "record" : "records"}. Nothing contradicted itself.`
        : "Nothing was waiting to be checked.",
  };
}

export const brandCheckAgent: AgentDefinition = {
  key: "brand_validation",
  label: "Brand validation",
  description: "Checks a company's name, website, trade and social accounts describe the same company, sends the record back for research when they do not, and notes the language they work in.",
  handsOverFrom: "prospect_verification",
  handsOverTo: "address_confirmation",
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 90,
    perRunLimit: 15,
    dailyLimit: 200,
    autonomy: "act",
    instructions: "Act on contradictions, not on gaps. A field nobody filled in is not evidence that the record is about the wrong company.",
    settings: {},
  },
  run: runBrandCheck,
};
