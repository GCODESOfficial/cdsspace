/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { recordProposalEvent, sendProposalNow, validateRecipients, type ProposalSendInput } from "@/lib/proposal-send";

/**
 * Proposals held until the company is at work.
 *
 * The send panel knows the recipient's local time; this is what lets a sender
 * act on it. A scheduled send stores the exact message that was approved, and
 * a worker sends it at the chosen instant using the same send path as the
 * button, so nothing about the email is different for having waited.
 */

/** How far ahead a send may be scheduled. A week covers any working week. */
const MAX_DAYS_AHEAD = 14;
/** A send more than this far overdue is not worth making any more. */
const STALE_AFTER_HOURS = 12;
/** Tries before a schedule is given up on, so a broken address stops failing. */
const MAX_ATTEMPTS = 3;

const SWEEP_EVERY_MS = 60_000;

declare global {
  var cdsProposalSendSweepAt: number | undefined;
  var cdsProposalSendSweepRunning: boolean | undefined;
}

export type ScheduledSend = {
  id: string;
  proposal_id: string;
  send_at: string;
  reason: string | null;
  status: string;
  attempts: number;
  last_error: string | null;
  sent_at: string | null;
  created_by: string | null;
  recipients: string[];
};

const COLUMNS = `id::text, proposal_id::text, send_at::text, reason, status, attempts, last_error, sent_at::text, created_by,
  coalesce(payload->'recipient_emails', '[]'::jsonb) as recipients`;

function mapped(row: any): ScheduledSend {
  return { ...row, recipients: Array.isArray(row.recipients) ? row.recipients.map(String) : [] };
}

/** Every send still waiting, newest first. The page shows these on their proposal. */
export async function listScheduledProposalSends() {
  const rows = await glashQuery<any>(
    `select ${COLUMNS} from public.deal_scheduled_sends where status = 'pending' order by send_at`,
  ).catch(() => []);
  return rows.map(mapped);
}

export async function scheduleProposalSend(input: {
  proposalId: string;
  sendAt: Date;
  body: ProposalSendInput;
  reason?: string | null;
  actor: string;
}): Promise<{ ok: true; scheduled: ScheduledSend } | { ok: false; status: number; error: string }> {
  const proposal = await glashMaybeOne<any>(
    `select id::text, title, recipient_email from public.deal_proposals where id = $1::uuid`,
    [input.proposalId],
  );
  if (!proposal) return { ok: false, status: 404, error: "Proposal not found." };

  const when = input.sendAt;
  if (!(when instanceof Date) || Number.isNaN(when.getTime())) {
    return { ok: false, status: 400, error: "That is not a usable time." };
  }
  // A minute's grace, so a moment that has just passed while the panel was
  // open is treated as "now" rather than refused.
  if (when.getTime() < Date.now() - 60_000) {
    return { ok: false, status: 400, error: "That moment has already passed. Pick the next time they are open." };
  }
  if (when.getTime() > Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60 * 1000) {
    return { ok: false, status: 400, error: `A proposal can be scheduled up to ${MAX_DAYS_AHEAD} days ahead.` };
  }

  // Checked now, while the person who typed it is still looking at the screen.
  // A bad address found at six in the morning helps nobody.
  const addresses = validateRecipients(input.body, proposal.recipient_email);
  if (addresses.error) return { ok: false, status: 400, error: addresses.error };

  const payload = {
    ...input.body,
    recipient_emails: addresses.toList,
    cc: addresses.ccList,
    bcc: addresses.bccList,
  };

  // One waiting send per proposal: scheduling again moves the existing one
  // rather than queueing a second copy of the same email.
  const [row] = await glashQuery<any>(
    `insert into public.deal_scheduled_sends (proposal_id, send_at, payload, reason, created_by)
     values ($1::uuid, $2::timestamptz, $3::jsonb, $4, $5)
     on conflict (proposal_id) where status = 'pending'
       do update set send_at = excluded.send_at, payload = excluded.payload, reason = excluded.reason,
                     created_by = excluded.created_by, attempts = 0, last_error = null, updated_at = now()
     returning ${COLUMNS}`,
    [input.proposalId, when.toISOString(), JSON.stringify(payload), (input.reason || "").slice(0, 300) || null, input.actor],
  );

  await recordProposalEvent({
    proposalId: input.proposalId,
    type: "note",
    actor: input.actor,
    detail: `Scheduled to send ${when.toISOString()} to ${addresses.toList.join(", ")}${input.reason ? ` (${input.reason})` : ""}`,
  });

  return { ok: true, scheduled: mapped(row) };
}

export async function cancelScheduledProposalSend(input: { id: string; actor: string }) {
  const row = await glashMaybeOne<any>(
    `update public.deal_scheduled_sends
        set status = 'cancelled', updated_at = now()
      where id = $1::uuid and status = 'pending'
      returning id::text, proposal_id::text`,
    [input.id],
  );
  if (!row) return { ok: false as const, status: 404, error: "That scheduled send is no longer waiting." };
  await recordProposalEvent({ proposalId: row.proposal_id, type: "note", actor: input.actor, detail: "Scheduled send cancelled" });
  return { ok: true as const };
}

/**
 * Sends everything that has come due.
 *
 * Rows are claimed in one statement, so two workers, or a worker and an admin
 * page, can never send the same proposal twice.
 */
export async function runDueProposalSends(options: { limit?: number } = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 5, 25));

  // A send that has sat unsent for half a day has missed its moment. It is
  // given up rather than arriving at the wrong hour with no warning.
  await glashQuery(
    `update public.deal_scheduled_sends
        set status = 'failed', last_error = 'It was not sent within ' || $1 || ' hours of its time, so it was not sent at all.', updated_at = now()
      where status = 'pending' and send_at < now() - ($1 || ' hours')::interval`,
    [String(STALE_AFTER_HOURS)],
  ).catch(() => []);

  const claimed = await glashQuery<any>(
    `update public.deal_scheduled_sends
        set attempts = attempts + 1, updated_at = now()
      where id in (
        select id from public.deal_scheduled_sends
         where status = 'pending' and send_at <= now()
         order by send_at
         limit $1
         for update skip locked
      )
      returning id::text, proposal_id::text, payload, attempts, created_by`,
    [limit],
  ).catch(() => []);

  let sent = 0;
  let failed = 0;
  let abandoned = 0;
  for (const row of claimed) {
    // The payload is a snapshot of what was true when this was queued, and a
    // queue is a gap in which the world changes. Two sends sat here addressed
    // to a hosting root account and a privacy mailbox after both had been
    // cleared from the proposals they belonged to and the agent that queued
    // them had been switched off: nothing between the queue and the mail
    // server looked at the proposal again.
    //
    // So the recipient is confirmed against the proposal at the moment of
    // sending. A correction made after queueing is the most likely reason an
    // address changes, and it is exactly the correction that must win.
    const stillWanted = await glashMaybeOne<{ recipient_email: string | null }>(
      `select recipient_email from public.deal_proposals where id = $1::uuid`,
      [row.proposal_id],
    ).catch(() => null);
    const queuedTo = String((row.payload as { recipient_email?: unknown })?.recipient_email || "").trim().toLowerCase();
    const wantedTo = String(stillWanted?.recipient_email || "").trim().toLowerCase();
    if (queuedTo && wantedTo !== queuedTo) {
      abandoned += 1;
      await glashQuery(
        `update public.deal_scheduled_sends
            set status = 'cancelled',
                last_error = 'Not sent: the proposal no longer names this recipient.',
                updated_at = now()
          where id = $1::uuid`,
        [row.id],
      ).catch(() => []);
      continue;
    }

    const result = await sendProposalNow({
      proposalId: row.proposal_id,
      actor: row.created_by || "scheduled send",
      body: (row.payload || {}) as ProposalSendInput,
    }).catch((error) => ({ ok: false as const, status: 500, error: error instanceof Error ? error.message : "The send failed." }));

    if (result.ok) {
      sent += 1;
      await glashQuery(
        `update public.deal_scheduled_sends set status = 'sent', sent_at = now(), last_error = null, updated_at = now() where id = $1::uuid`,
        [row.id],
      ).catch(() => []);
      continue;
    }

    failed += 1;
    // A mail server having a bad minute is worth another try; a refused
    // address is not, and after three attempts it stops either way.
    const giveUp = Number(row.attempts || 1) >= MAX_ATTEMPTS || result.status === 400 || result.status === 404;
    await glashQuery(
      `update public.deal_scheduled_sends set status = $2, last_error = $3, updated_at = now() where id = $1::uuid`,
      [row.id, giveUp ? "failed" : "pending", result.error.slice(0, 500)],
    ).catch(() => []);
    if (giveUp) {
      await recordProposalEvent({
        proposalId: row.proposal_id,
        type: "note",
        actor: row.created_by || "scheduled send",
        detail: `Scheduled send failed: ${result.error.slice(0, 380)}`,
      });
    }
  }

  return { claimed: claimed.length, sent, failed, abandoned };
}

/**
 * The platform's own heartbeat. Ordinary admin traffic sends anything due, so
 * a scheduled proposal still goes out if the external schedule misses a beat.
 */
export async function sweepDueProposalSends() {
  const now = Date.now();
  if (globalThis.cdsProposalSendSweepRunning) return null;
  if (globalThis.cdsProposalSendSweepAt && now - globalThis.cdsProposalSendSweepAt < SWEEP_EVERY_MS) return null;
  globalThis.cdsProposalSendSweepAt = now;
  globalThis.cdsProposalSendSweepRunning = true;
  try {
    return await runDueProposalSends({ limit: 3 });
  } catch (error) {
    console.error("[proposal-schedule] sweep failed", error);
    return null;
  } finally {
    globalThis.cdsProposalSendSweepRunning = false;
  }
}
