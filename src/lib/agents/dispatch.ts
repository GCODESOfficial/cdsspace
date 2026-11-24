/**
 * The agent that decides what a proposal email says and when it lands.
 *
 * Writing a proposal and sending it are different jobs, and they were one
 * agent until now. Separating them matters because the second job is almost
 * entirely about timing: a proposal written at two in the afternoon in Lagos
 * reaches Dubai at the end of their day and Los Angeles at four in the
 * morning, where it sits under everything that arrives before they wake up.
 *
 * So this agent owns every proposal email that leaves the building, the first
 * one and the follow ups, and it never sends anything outside the recipient's
 * own working hours. Where their hours are is worked out from the company's
 * country, city, phone number and domain, in that order of reliability, and
 * where none of that is known the proposal is left alone rather than guessed
 * at: a well-written proposal arriving at the wrong hour is a worse outcome
 * than one arriving a day later.
 *
 * It does not deliver the mail itself. It writes the message and puts it in
 * the scheduled-send queue at the right moment, where the existing sender
 * picks it up. That queue already holds one pending send per proposal, which
 * is what stops a restart or an overlapping run sending the same proposal
 * twice.
 */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { clockStatus, resolveCompanyClock, type CompanyClock } from "@/lib/business-hours";
import { scheduleProposalSend } from "@/lib/proposal-schedule";
import { buildProposalEmail } from "@/lib/deals-ai";
import { buildFollowUpEmail } from "@/lib/prospect-followup";
import { businessDaysBetween } from "@/lib/agents/outreach";
import { isInfrastructureMailbox } from "@/lib/email-infrastructure";
import type { AgentAction, AgentContext, AgentDefinition, AgentResult } from "@/lib/agents/types";

/** The domain of a website or an address, bare and lowercased. */
function hostOf(value: string | null | undefined): string {
  if (!value) return "";
  const raw = String(value).includes("@") ? String(value).split("@")[1] : String(value);
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return raw.replace(/^www\./, "").toLowerCase();
  }
}

/**
 * Why this address must not be written to, or empty when it may be.
 *
 * Three refusals, each one something that actually happened. An address that
 * is not an address, because an image filename parsed as one. A mailbox that
 * administers a domain rather than answering for a business. And an address
 * at a domain that is not the company's own website, which is what sent a
 * realty trust's proposal to a university.
 *
 * The last one is deliberately strict. A company can legitimately take mail
 * elsewhere, so this will hold back a few real sends, and somebody can
 * approve those by hand. Sending to the wrong organisation cannot be undone
 * by anybody.
 */
function recipientDomainMismatch(candidate: Candidate): string {
  const email = String(candidate.recipient_email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return `"${email}" is not an email address.`;
  }
  if (isInfrastructureMailbox(email)) {
    return `${email} administers a domain rather than answering for the company.`;
  }
  const mail = hostOf(email);
  const site = hostOf(candidate.website);
  if (!site) return "";
  if (mail === site || mail.endsWith(`.${site}`) || site.endsWith(`.${mail}`)) return "";
  return `the address is at ${mail}, which is not their website ${site}.`;
}

type Candidate = {
  id: string;
  brand_name: string;
  recipient_email: string | null;
  email_subject: string | null;
  content: Record<string, unknown> | null;
  deck: Record<string, unknown> | null;
  focus_area: string | null;
  status: string;
  sent_at: string | null;
  last_sent_at: string | null;
  view_count: number | null;
  stage: string | null;
  created_at: string;
  prospect_id: string | null;
  location: string | null;
  phone: string | null;
  website: string | null;
  company_country: string | null;
  company_city: string | null;
};

/**
 * Where the recipient works, and therefore when they read their mail.
 *
 * Returns null when there is not enough to be sure. That is a real answer:
 * sending into a guessed timezone is how a proposal lands at four in the
 * morning, and the whole point of this agent is that it does not do that.
 */
function clockFor(candidate: Candidate): CompanyClock | null {
  return resolveCompanyClock({
    city: candidate.company_city,
    country: candidate.company_country,
    location: candidate.location,
    phones: [candidate.phone],
    domain: candidate.website,
  });
}

/**
 * The moment to send, in real time.
 *
 * Inside working hours, now. Outside them, the next moment the whole of the
 * company's area is at work, which `clockStatus` already works out and which
 * handles weekends and the countries whose week is not Monday to Friday.
 *
 * A window is applied on top: nothing is sent in the first or last half hour
 * of their day, because a proposal arriving as somebody walks in lands under
 * everything else, and one arriving as they leave is read tomorrow anyway.
 */
function sendMomentFor(clock: CompanyClock, now: Date): { at: Date; why: string } | null {
  const status = clockStatus(clock, now);

  if (status.state === "open") {
    return { at: now, why: `they are at work now in ${clock.place}` };
  }
  if (status.state === "closing_soon") {
    // Less than an hour left. It would arrive as they pack up.
    return status.nextOpen
      ? { at: status.nextOpen, why: `their day is nearly over, so this waits for the next morning in ${clock.place}` }
      : null;
  }
  if (status.state === "partly_open") {
    // A country wide enough that some of it is at work and some is not. Wait
    // for the moment all of it is, so whoever opens it is at their desk.
    return status.nextOpen
      ? { at: status.nextOpen, why: `only part of ${clock.place} is at work, so this waits until all of it is` }
      : { at: now, why: `part of ${clock.place} is at work` };
  }
  if (!status.nextOpen) return null;
  return {
    at: status.nextOpen,
    why: status.state === "day_off"
      ? `it is not a working day in ${clock.place}`
      : `they are closed in ${clock.place}`,
  };
}

/** The message that goes with a proposal that has never been sent. */
async function firstMessage(candidate: Candidate, instructions: string) {
  const existing = typeof candidate.content?.email_message === "string" ? String(candidate.content.email_message) : "";
  const existingSubject = candidate.email_subject || "";
  if (existing.trim() && existingSubject.trim()) {
    return { subject: existingSubject, message: existing, written: false };
  }
  const written = await buildProposalEmail({
    brandName: candidate.brand_name,
    focusArea: [candidate.focus_area, instructions].filter(Boolean).join("\n\n").slice(0, 6000),
    deck: (candidate.deck || {}) as never,
  });
  return { subject: written.subject, message: written.message, written: true };
}

async function runDispatch(context: AgentContext): Promise<AgentResult> {
  const maxFollowUps = Math.min(Number(context.config.settings.max_follow_ups ?? 3) || 3, 5);
  const windowDays = Math.min(Number(context.config.settings.business_day_window ?? 7) || 7, 30);
  const spacingDays = Math.max(Number(context.config.settings.business_days_between ?? 2) || 2, 1);
  const actions: AgentAction[] = [];

  // Everything with a recipient that is either waiting for its first send or
  // has been sent and not yet read. The country hints come from the prospect
  // and from the researched company behind it.
  const candidates = await glashQuery<Candidate>(
    `select d.id::text, d.brand_name, d.recipient_email, d.email_subject, d.content, d.deck,
            d.focus_area, d.status, d.sent_at::text, d.last_sent_at::text, d.view_count, d.stage,
            d.created_at::text, d.prospect_id::text,
            p.location, p.phone, coalesce(d.target_url, p.website) as website,
            c.country as company_country, c.city as company_city
       from public.deal_proposals d
       left join public.deal_prospects p on p.id = d.prospect_id
       left join public.prospect_companies c on c.prospect_id = p.id
      where d.recipient_email is not null and d.recipient_email <> ''
        and coalesce(d.stage, '') not in ('won', 'lost')
        and (
          (d.status = 'draft' and d.sent_at is null)
          or (d.status = 'sent' and coalesce(d.view_count, 0) = 0
              and d.sent_at >= now() - interval '40 days')
        )
        -- Nothing already waiting in the queue for this proposal.
        and not exists (
          select 1 from public.deal_scheduled_sends s
           where s.proposal_id = d.id and s.status = 'pending'
        )
      order by d.created_at asc
      limit $1`,
    [context.budget * 4],
  );

  const now = new Date();
  let queued = 0;

  for (const candidate of candidates) {
    if (context.outOfTime() || queued >= context.budget) break;

    const isFirstSend = candidate.status === "draft" || !candidate.sent_at;

    // How many times this proposal has already been chased.
    let followUpNumber = 0;
    if (!isFirstSend) {
      const done = await glashQuery<{ n: number }>(
        `select count(*)::int as n from public.agent_actions
          where agent_key = $1 and subject_type = 'deal_proposal' and subject_id = $2
            and action = 'follow_up_queued' and outcome in ('done', 'drafted')`,
        [context.config.key, candidate.id],
      );
      followUpNumber = (done[0]?.n ?? 0) + 1;
      if (followUpNumber > maxFollowUps) continue;

      const firstSent = new Date(candidate.sent_at as string);
      if (businessDaysBetween(firstSent, now) > windowDays) continue;
      const lastTouch = new Date(candidate.last_sent_at || candidate.sent_at as string);
      if (businessDaysBetween(lastTouch, now) < spacingDays) continue;
    } else if (await context.alreadyActed("deal_proposal", candidate.id, "first_send_queued")) {
      continue;
    }

    const action = isFirstSend ? "first_send_queued" : "follow_up_queued";

    // The address has to belong to the company this proposal is about.
    //
    // Nine proposals went out before this existed, six of them to another
    // organisation entirely: a realty trust's proposal reached a university's
    // admissions office because the company had been matched to the wrong
    // website and the address was correctly found at it. Dispatch is the last
    // place that can notice, and the cost of being wrong here is a real email
    // to a real stranger.
    const mismatch = recipientDomainMismatch(candidate);
    if (mismatch) {
      actions.push({
        subjectType: "deal_proposal",
        subjectId: candidate.id,
        action,
        outcome: "skipped",
        detail: { company: candidate.brand_name, reason: mismatch },
      });
      continue;
    }

    const clock = clockFor(candidate);
    if (!clock) {
      actions.push({
        subjectType: "deal_proposal",
        subjectId: candidate.id,
        action,
        outcome: "skipped",
        detail: { company: candidate.brand_name, reason: "their country and timezone could not be worked out, so the hour would be a guess" },
      });
      continue;
    }

    const moment = sendMomentFor(clock, now);
    if (!moment) {
      actions.push({
        subjectType: "deal_proposal",
        subjectId: candidate.id,
        action,
        outcome: "skipped",
        detail: { company: candidate.brand_name, reason: `no working hour was found for ${clock.place} in the next week` },
      });
      continue;
    }

    try {
      const email = isFirstSend
        ? await firstMessage(candidate, context.config.instructions)
        : await buildFollowUpEmail({
          companyName: candidate.brand_name,
          previous: {
            subject: candidate.email_subject || `A proposal for ${candidate.brand_name}`,
            message: typeof candidate.content?.email_message === "string"
              ? String(candidate.content.email_message)
              : `We sent you a proposal for ${candidate.brand_name}.`,
            sentAt: candidate.last_sent_at || candidate.sent_at,
          },
          attachingProposal: true,
        }).then((followUp) => ({ ...followUp, written: true }));

      const detail = {
        company: candidate.brand_name,
        to: candidate.recipient_email,
        subject: email.subject,
        send_at: moment.at.toISOString(),
        local_place: clock.place,
        reason: moment.why,
        follow_up: isFirstSend ? null : followUpNumber,
      };

      if (!context.mayAct) {
        actions.push({ subjectType: "deal_proposal", subjectId: candidate.id, action, outcome: "drafted", detail });
        queued += 1;
        continue;
      }

      // The first message is kept on the proposal so the next follow up is
      // written from what was actually said rather than from a blank.
      if (isFirstSend && email.written) {
        await glashQuery(
          `update public.deal_proposals
              set email_subject = $2,
                  content = coalesce(content, '{}'::jsonb) || jsonb_build_object('email_message', $3::text),
                  updated_at = now()
            where id = $1::uuid`,
          [candidate.id, email.subject, email.message],
        );
      }

      const scheduled = await scheduleProposalSend({
        proposalId: candidate.id,
        sendAt: moment.at,
        reason: moment.why,
        actor: `agent:${context.config.key}`,
        body: {
          recipient_email: candidate.recipient_email,
          subject: email.subject,
          message: email.message,
          attach_proposal: !isFirstSend,
        },
      });

      if (!scheduled.ok) {
        actions.push({
          subjectType: "deal_proposal",
          subjectId: candidate.id,
          action,
          outcome: "failed",
          detail: { ...detail, error: scheduled.error },
        });
        continue;
      }

      actions.push({ subjectType: "deal_proposal", subjectId: candidate.id, action, outcome: "done", detail });
      queued += 1;
    } catch (error) {
      actions.push({
        subjectType: "deal_proposal",
        subjectId: candidate.id,
        action,
        outcome: "failed",
        detail: { company: candidate.brand_name, error: error instanceof Error ? error.message : "the email could not be written" },
      });
    }
  }

  const first = actions.filter((entry) => entry.action === "first_send_queued" && (entry.outcome === "done" || entry.outcome === "drafted")).length;
  const chased = actions.filter((entry) => entry.action === "follow_up_queued" && (entry.outcome === "done" || entry.outcome === "drafted")).length;
  const waiting = actions.filter((entry) => entry.outcome === "skipped").length;

  return {
    examined: candidates.length,
    actions,
    summary: queued
      ? `${context.mayAct ? "Queued" : "Prepared"} ${first} first ${first === 1 ? "send" : "sends"} and ${chased} follow ${chased === 1 ? "up" : "ups"}, each for the next working hour where they are.`
      : waiting
        ? `Nothing could be timed: ${waiting} had no usable country or no working hour in the next week.`
        : "Nothing was waiting to be sent.",
  };
}

/**
 * How much is still waiting, for the screen and for the daily check that
 * everything raised today actually went out.
 */
export async function proposalsAwaitingDispatch() {
  return glashMaybeOne<{ unsent_today: number; pending_queue: number; unsent_total: number }>(
    `select
       (select count(*)::int from public.deal_proposals
         where status = 'draft' and sent_at is null and created_at >= date_trunc('day', now())) as unsent_today,
       (select count(*)::int from public.deal_scheduled_sends where status = 'pending') as pending_queue,
       (select count(*)::int from public.deal_proposals
         where status = 'draft' and sent_at is null
           and recipient_email is not null and recipient_email <> '') as unsent_total`,
  );
}

export const dispatchAgent: AgentDefinition = {
  key: "proposal_dispatch",
  label: "Proposal dispatch",
  description: "Writes the covering email and the follow ups, and queues every one for the next working hour in the recipient's own country.",
  handsOverFrom: "proposal_writer",
  handsOverTo: "deal_closing_reminder",
  reachesOutside: true,
  defaults: {
    scheduleMinutes: 30,
    perRunLimit: 10,
    dailyLimit: 60,
    // This one sends. Every other outbound agent starts off preparing,
    // because somebody should read a few of its messages first. This agent
    // exists precisely because nobody is coming to press send: a proposal
    // that waits for a person has missed the working hour it was timed for,
    // which is the whole thing it was built to get right.
    autonomy: "act",
    instructions: "Lead with the result the work produces. Keep the covering email short: the proposal does the arguing.",
    settings: { max_follow_ups: 3, business_day_window: 7, business_days_between: 2 },
  },
  run: runDispatch,
};
