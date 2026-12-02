/**
 * The agent that checks what we are about to tell a company about itself.
 *
 * A proposal for Arista Networks opened by telling them their website does
 * not respond on www.arista.com. It responds, and it responded then. The
 * check had run once, at one moment, got an answer it read as failure, and
 * that answer became the first sentence of a document sent to the company.
 *
 * It is the worst possible place to be wrong. Everything else in a proposal
 * is a judgement they might weigh; this is a fact they can disprove in four
 * seconds, and once they have, nothing else in the document is worth reading.
 *
 * So this runs between finding a way to reach a company and writing to them.
 * It re-checks the claims that have a true answer, now rather than whenever
 * research happened to run, and deletes the ones the site disproves. It does
 * not touch judgements about design or brand: those are arguments, and an
 * agent that deleted arguments would be censoring the proposal rather than
 * checking it.
 */
import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";
import { checkClaimsAgainstSite, isCheckableClaim, verifySite } from "@/lib/claim-verification";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

type Row = {
  id: string;
  company_name: string;
  website: string | null;
  domain: string | null;
  website_findings: unknown;
  issues: unknown;
  pain_points: unknown;
  website_status: string | null;
};

/** The strings inside a findings or issues column, whatever shape it takes. */
function sentences(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      if (typeof entry === "string") return entry;
      const record = entry as { detail?: unknown; text?: unknown; label?: unknown; title?: unknown };
      return String(record?.detail || record?.text || record?.label || record?.title || "");
    })
    .filter(Boolean);
}

/** Puts the surviving sentences back in the shape the column already used. */
function rebuild(value: unknown, removed: Set<string>): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter((entry) => {
    if (typeof entry === "string") return !removed.has(entry.trim());
    const record = entry as { detail?: unknown; text?: unknown; label?: unknown; title?: unknown };
    const text = String(record?.detail || record?.text || record?.label || record?.title || "").trim();
    return !removed.has(text);
  });
}

async function runClaimCheck(context: AgentContext): Promise<AgentResult> {
  const actions: AgentAction[] = [];

  // Companies on the checklist that have not had a proposal written yet.
  // After that point the claim is already in a document, which is the thing
  // this exists to prevent.
  const candidates = await glashQuery<Row>(
    `select c.id::text, c.company_name, c.website, c.domain, c.website_findings, c.issues,
            c.pain_points, c.website_status
       from public.prospect_companies c
       join public.deal_prospects p on p.id = c.prospect_id
      where c.website is not null and c.website <> ''
        and not exists (select 1 from public.deal_proposals d where d.prospect_id = p.id)
      order by c.updated_at desc
      limit $1`,
    [context.budget * 2],
  );

  let checked = 0;
  let corrected = 0;

  for (const row of candidates) {
    if (context.outOfTime() || checked >= context.budget) break;
    if (await context.alreadyActed("prospect_company", row.id, "claims_checked")) continue;

    const claims = [...sentences(row.website_findings), ...sentences(row.issues), ...sentences(row.pain_points)];
    const worthChecking = claims.filter(isCheckableClaim);

    // Nothing mechanical is being asserted, so there is nothing to disprove.
    if (!worthChecking.length) {
      checked += 1;
      actions.push({
        subjectType: "prospect_company",
        subjectId: row.id,
        action: "claims_checked",
        outcome: "done",
        detail: { company: row.company_name, claims: claims.length, checkable: 0, removed: 0 },
      });
      continue;
    }

    const verdict = await verifySite(row.website || row.domain || "");
    checked += 1;

    const results = checkClaimsAgainstSite(worthChecking, verdict);
    const removed = new Set(results.filter((entry) => entry.verdict === "removed").map((entry) => entry.claim.trim()));

    if (!removed.size) {
      actions.push({
        subjectType: "prospect_company",
        subjectId: row.id,
        action: "claims_checked",
        outcome: "done",
        detail: { company: row.company_name, checkable: worthChecking.length, removed: 0 },
      });
      continue;
    }

    await glashQuery(
      `update public.prospect_companies
          set website_findings = $2::jsonb, issues = $3::jsonb, pain_points = $4::jsonb,
              website_status = case when $5::boolean then 'live' else website_status end,
              updated_at = now()
        where id = $1::uuid`,
      [
        row.id,
        JSON.stringify(rebuild(row.website_findings, removed)),
        JSON.stringify(rebuild(row.issues, removed)),
        JSON.stringify(rebuild(row.pain_points, removed)),
        Boolean(verdict && (verdict.apex.serves || verdict.www.serves)),
      ],
    );

    corrected += 1;
    actions.push({
      subjectType: "prospect_company",
      subjectId: row.id,
      action: "claims_checked",
      outcome: "done",
      detail: {
        company: row.company_name,
        checkable: worthChecking.length,
        removed: removed.size,
        dropped: results.filter((entry) => entry.verdict === "removed").map((entry) => ({
          claim: entry.claim.slice(0, 160),
          why: entry.reason,
        })),
      },
    });
  }

  return {
    examined: candidates.length,
    actions,
    summary: corrected
      ? `Checked ${checked} ${checked === 1 ? "company" : "companies"} and removed claims from ${corrected} that their own site disproved.`
      : checked
        ? `Checked ${checked} ${checked === 1 ? "company" : "companies"}. Everything we were going to say held up.`
        : "Nothing was waiting to be checked.",
  };
}

export const claimCheckAgent: AgentDefinition = {
  key: "claim_verification",
  label: "Claim verification",
  description: "Re-checks the facts a proposal is about to assert, and removes anything the company's own site disproves.",
  handsOverFrom: "address_confirmation",
  handsOverTo: "proposal_writer",
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 60,
    perRunLimit: 15,
    dailyLimit: 200,
    autonomy: "act",
    instructions: "Only remove what the evidence disproves. A judgement about design or brand is an argument, not a claim to check.",
    settings: {},
  },
  run: runClaimCheck,
};
