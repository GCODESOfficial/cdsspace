/**
 * The four agents that talk to people.
 *
 * Three of them reach outside the company, which is why the runner gives them
 * a budget and a switch rather than a free hand. An email to a real company
 * cannot be taken back, so each of these can be left in 'draft', where it
 * prepares everything and stops short of sending, and every message it does
 * send is written to the ledger before the next run can consider the same
 * person again.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { sendEmail } from "@/lib/email-from";
import { firstContactableEmail } from "@/lib/email-infrastructure";
import { brandedEmailHtml } from "@/lib/email-template";
import { notifyAdminFeatureEvent } from "@/lib/admin-feature-notifications";
import { buildDealProposalContent, buildProposalDeck, buildProposalEmail } from "@/lib/deals-ai";
import { buildFollowUpEmail } from "@/lib/prospect-followup";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function paragraphs(message: string): string {
  return message
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#2b3550;">${escapeHtml(block.trim()).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

/**
 * Agent 1: tells a new client what the platform can actually do for them.
 *
 * The welcome email confirms their account exists. This is the one that
 * answers the question they have a few days later, which is what any of it is
 * for. It goes out once per client and never again, which is what the ledger
 * is for: the cost of getting this wrong is a client being told twice how to
 * use a product they have been using for a month.
 */
async function runClientOnboarding(context: AgentContext): Promise<AgentResult> {
  const delayHours = Number(context.config.settings.delay_hours ?? 24) || 24;
  const actions: AgentAction[] = [];

  const clients = await glashQuery<{ id: string; name: string | null; brand_name: string | null; email: string | null; industry: string | null }>(
    `select id, name, brand_name, email, industry
       from public.clients
      where email is not null and email <> ''
        and coalesce(status, 'active') = 'active'
        and created_at <= now() - ($1 || ' hours')::interval
        and created_at >= now() - interval '60 days'
      order by created_at desc
      limit $2`,
    [String(delayHours), context.budget * 3],
  );

  let sent = 0;
  for (const client of clients) {
    if (context.outOfTime() || sent >= context.budget) break;
    if (await context.alreadyActed("client", client.id, "oriented")) continue;

    const name = (client.brand_name || client.name || "there").split(" ")[0];
    const subject = `What you can do on CDS Space, ${name}`;
    const body = [
      `Hello ${name},`,
      "Your account is live, so here is what is waiting inside it and what we can take off your hands.",
      "On the platform and the mobile app you can raise a brand brief, send and track invoices, book a consultation, sign documents, join a cMeet call, and watch work move through delivery without asking anyone where it is.",
      "The work we are usually asked for is brand identity and corporate profiles, websites and product design, packaging and print, social media and content, and event branding. If what you need is not on that list, say so and we will tell you honestly whether it is ours to do.",
      context.config.instructions.trim(),
      "Reply to this message and it reaches a person, not a queue.",
    ].filter(Boolean).join("\n\n");

    if (!context.mayAct) {
      actions.push({
        subjectType: "client",
        subjectId: client.id,
        action: "oriented",
        outcome: "drafted",
        detail: { to: client.email, subject, preview: body.slice(0, 400) },
      });
      sent += 1;
      continue;
    }

    try {
      await sendEmail({
        to: client.email as string,
        subject,
        html: brandedEmailHtml(paragraphs(body), { preheader: "What your CDS Space account can do", eyebrow: "Getting started" }),
        text: body,
        kind: "marketing",
      });
      actions.push({
        subjectType: "client",
        subjectId: client.id,
        action: "oriented",
        outcome: "done",
        detail: { to: client.email, subject },
      });
      sent += 1;
    } catch (error) {
      actions.push({
        subjectType: "client",
        subjectId: client.id,
        action: "oriented",
        outcome: "failed",
        detail: { to: client.email, error: error instanceof Error ? error.message : "send failed" },
      });
    }
  }

  return {
    examined: clients.length,
    actions,
    summary: sent
      ? `${context.mayAct ? "Wrote to" : "Drafted a message for"} ${sent} new ${sent === 1 ? "client" : "clients"}.`
      : "No new clients were waiting to hear what the platform does.",
  };
}

/**
 * Agent 4: writes the proposal. It does not send it.
 *
 * Only for a checklist entry that has a confirmed address and no proposal
 * yet. The writing is the same path the admin screen uses, so what it
 * produces is what a person would have produced, and the proposal appears in
 * the proposals list like any other.
 *
 * Sending is a separate job with a separate agent, because it is almost
 * entirely about timing: the same proposal is worth sending at nine in the
 * morning where the reader is, and worth very little at four. This one leaves
 * a finished draft with a recipient on it, which is what the dispatch agent
 * looks for.
 */
async function runProposalWriter(context: AgentContext): Promise<AgentResult> {
  const actions: AgentAction[] = [];

  const candidates = await glashQuery<{
    id: string; display_name: string; company_name: string | null; website: string | null;
    social_url: string | null; email: string | null; research_brief: string | null; next_action: string | null;
  }>(
    `select p.id, p.display_name, p.company_name, p.website, p.social_url, p.email,
            p.research_brief, p.next_action
       from public.deal_prospects p
      where p.email is not null and p.email <> ''
        and not exists (select 1 from public.deal_proposals d where d.prospect_id = p.id)
      order by p.created_at desc
      limit $1`,
    [context.budget],
  );

  let produced = 0;
  for (const prospect of candidates) {
    if (context.outOfTime() || produced >= context.budget) break;
    if (await context.alreadyActed("deal_prospect", prospect.id, "proposal_prepared")) continue;

    const brandName = prospect.company_name || prospect.display_name;

    /**
     * The address this would be sent to, checked before anything is written.
     *
     * A prospect whose only address administers a domain is not somebody we
     * can write to, and a proposal built for one is a finished draft pointing
     * at Google. Checked here rather than after the writing, so the model is
     * not paid for a proposal that must not be sent.
     */
    const recipient = firstContactableEmail([prospect.email]);
    if (!recipient) {
      actions.push({
        subjectType: "deal_prospect",
        subjectId: prospect.id,
        action: "proposal_prepared",
        outcome: "skipped",
        detail: { company: brandName, reason: "the only address on file administers a domain rather than answering for the business" },
      });
      continue;
    }

    const focusArea = [prospect.research_brief, prospect.next_action, context.config.instructions]
      .filter((value) => value && String(value).trim())
      .join("\n\n")
      .slice(0, 6000);

    if (focusArea.trim().length < 40) {
      actions.push({
        subjectType: "deal_prospect",
        subjectId: prospect.id,
        action: "proposal_prepared",
        outcome: "skipped",
        detail: { company: brandName, reason: "there is too little research to argue from" },
      });
      continue;
    }

    try {
      const [content, deck] = await Promise.all([
        buildDealProposalContent({
          brandName,
          focusArea,
          targetUrl: prospect.website || "",
          socialUrl: prospect.social_url || "",
          research: null,
          marketSources: [],
        }),
        buildProposalDeck({
          brandName,
          focusArea,
          targetUrl: prospect.website || "",
          socialUrl: prospect.social_url || "",
          title: `A proposal for ${brandName}`,
          research: null,
          marketSources: [],
        }),
      ]);
      const email = await buildProposalEmail({ brandName, focusArea, deck });

      const created = await glashMaybeOne<{ id: string; public_token: string }>(
        `insert into public.deal_proposals
           (prospect_id, brand_name, target_url, social_url, recipient_email, focus_area, title,
            content, deck, sources, email_subject, status, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, '[]'::jsonb, $10, 'draft', $11, $11)
         returning id, public_token`,
        [
          prospect.id,
          brandName,
          prospect.website || null,
          prospect.social_url || null,
          recipient,
          focusArea,
          `A proposal for ${brandName}`,
          JSON.stringify(content),
          JSON.stringify(deck),
          email.subject,
          `agent:${context.config.key}`,
        ],
      );
      if (!created) throw new Error("The proposal row could not be created.");

      // Written, with a recipient on it. The dispatch agent takes it from
      // here and decides the hour.
      actions.push({
        subjectType: "deal_proposal",
        subjectId: created.id,
        action: "proposal_prepared",
        outcome: "done",
        detail: { company: brandName, to: recipient, subject: email.subject, prospect_id: prospect.id },
      });
      produced += 1;
    } catch (error) {
      actions.push({
        subjectType: "deal_prospect",
        subjectId: prospect.id,
        action: "proposal_prepared",
        outcome: "failed",
        detail: { company: brandName, error: error instanceof Error ? error.message : "the proposal could not be written" },
      });
    }
  }

  return {
    examined: candidates.length,
    actions,
    summary: produced
      ? `Wrote ${produced} ${produced === 1 ? "proposal" : "proposals"}, ready for dispatch to time.`
      : "No checklist entries were ready for a proposal.",
  };
}

/**
 * Working days between two moments, so a Friday send is not chased on Sunday.
 *
 * Used by the dispatch agent, which owns follow ups now.
 */
export function businessDaysBetween(from: Date, to: Date): number {
  if (to <= from) return 0;
  let days = 0;
  const cursor = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const end = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()));
  while (cursor < end) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) days += 1;
  }
  return days;
}

/**
 * Agent 7: reminds the people who can close a deal that one is waiting.
 *
 * Aimed at proposals that have been read and then gone quiet, because those
 * are the ones worth a call rather than another email. The reminder goes to
 * marketing, once per proposal per quiet spell, not every time the schedule
 * fires.
 */
async function runClosingReminder(context: AgentContext): Promise<AgentResult> {
  const quietDays = Math.max(Number(context.config.settings.quiet_days ?? 3) || 3, 1);
  const repeatDays = Math.max(Number(context.config.settings.repeat_after_days ?? 7) || 7, 1);
  const departments = Array.isArray(context.config.settings.departments)
    ? (context.config.settings.departments as unknown[]).map((value) => String(value)).filter(Boolean)
    : ["Marketing"];
  const actions: AgentAction[] = [];

  const stalled = await glashQuery<{
    id: string; brand_name: string; stage: string | null; deal_value: number | null; currency: string | null;
    last_viewed_at: string | null; view_count: number | null; owner_email: string | null;
  }>(
    `select id, brand_name, stage, deal_value, currency, last_viewed_at, view_count, owner_email
       from public.deal_proposals
      where status = 'sent'
        and coalesce(stage, '') not in ('won', 'lost')
        and coalesce(view_count, 0) > 0
        and last_viewed_at is not null
        and last_viewed_at <= now() - ($1 || ' days')::interval
      order by coalesce(deal_value, 0) desc, last_viewed_at asc
      limit $2`,
    [String(quietDays), context.budget * 2],
  );

  let reminded = 0;
  for (const proposal of stalled) {
    if (context.outOfTime() || reminded >= context.budget) break;

    // Already reminded recently? Leave it. A reminder that arrives every hour
    // is one nobody reads.
    const recent = await glashMaybeOne<{ id: string }>(
      `select id from public.agent_actions
        where agent_key = $1 and subject_type = 'deal_proposal' and subject_id = $2
          and action = 'reminded' and outcome = 'done'
          and created_at > now() - ($3 || ' days')::interval
        limit 1`,
      [context.config.key, proposal.id, String(repeatDays)],
    );
    if (recent) continue;

    const quietFor = Math.floor((Date.now() - new Date(proposal.last_viewed_at as string).getTime()) / 86_400_000);
    const value = proposal.deal_value ? `${proposal.currency || "NGN"} ${Number(proposal.deal_value).toLocaleString()}` : null;

    try {
      await notifyAdminFeatureEvent({
        permissionKeys: ["deals.proposals", "deals.pipeline"],
        departmentNames: departments,
        title: `${proposal.brand_name} has gone quiet`,
        body: [
          `They opened the proposal${proposal.view_count && proposal.view_count > 1 ? ` ${proposal.view_count} times` : ""} and there has been nothing for ${quietFor} ${quietFor === 1 ? "day" : "days"}.`,
          value ? `It is worth ${value}.` : "",
          context.config.instructions.trim() || "A call usually moves this further than another email.",
        ].filter(Boolean).join(" "),
        link: "/admin/deals/pipeline",
        eyebrow: "Deal waiting to close",
        details: { proposal: proposal.brand_name, stage: proposal.stage, quiet_days: quietFor },
      });

      actions.push({
        subjectType: "deal_proposal",
        subjectId: proposal.id,
        action: "reminded",
        outcome: "done",
        detail: { company: proposal.brand_name, quiet_days: quietFor, value },
      });
      reminded += 1;
    } catch (error) {
      actions.push({
        subjectType: "deal_proposal",
        subjectId: proposal.id,
        action: "reminded",
        outcome: "failed",
        detail: { company: proposal.brand_name, error: error instanceof Error ? error.message : "the reminder failed" },
      });
    }
  }

  return {
    examined: stalled.length,
    actions,
    summary: reminded
      ? `Reminded ${departments.join(", ")} about ${reminded} ${reminded === 1 ? "deal" : "deals"} waiting to close.`
      : "No read proposals have gone quiet.",
  };
}

export const clientOnboardingAgent: AgentDefinition = {
  key: "client_onboarding",
  label: "Client orientation",
  description: "After the welcome email, tells a new client what the platform and the app can do and what we can help with.",
  handsOverFrom: null,
  handsOverTo: null,
  reachesOutside: true,
  defaults: {
    scheduleMinutes: 360,
    perRunLimit: 5,
    dailyLimit: 25,
    autonomy: "draft",
    instructions: "Keep it short and concrete. Name what they can do today rather than describing the company.",
    settings: { delay_hours: 24 },
  },
  run: runClientOnboarding,
};

export const proposalWriterAgent: AgentDefinition = {
  key: "proposal_writer",
  label: "Proposal writer",
  description: "Writes a proposal for a checklist entry with a confirmed address. Sending is dispatch's job, not this one's.",
  handsOverFrom: "claim_verification",
  handsOverTo: "proposal_dispatch",
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 240,
    perRunLimit: 3,
    dailyLimit: 12,
    autonomy: "act",
    instructions: "Lead with the result the work produces. Talk about advancement rather than what is wrong with what they have.",
    settings: {},
  },
  run: runProposalWriter,
};

export const closingReminderAgent: AgentDefinition = {
  key: "deal_closing_reminder",
  label: "Deal closing reminder",
  description: "Tells marketing which read proposals have gone quiet and are waiting on somebody to close them.",
  handsOverFrom: "proposal_dispatch",
  handsOverTo: null,
  reachesOutside: false,
  defaults: {
    scheduleMinutes: 720,
    perRunLimit: 10,
    dailyLimit: 40,
    autonomy: "act",
    instructions: "A call usually moves this further than another email.",
    settings: { quiet_days: 3, repeat_after_days: 7, departments: ["Marketing"] },
  },
  run: runClosingReminder,
};
