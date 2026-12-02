/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import { warmProposalPreview } from "@/lib/proposal-preview";

import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { companyProfileBytes, currentCompanyProfile, proposalPdf } from "@/lib/deal-company-profile";
import { translateDeck } from "@/lib/proposal-translate";
import { normalizeLang } from "@/lib/translate-server";
import { buildProposalEmailOpening } from "@/lib/deals-ai";
import { normalizeDeck } from "@/lib/proposal-deck";
import { brandedEmailHtml } from "@/lib/email-template";
import { emailSenderAlignmentWarning, sendEmail, verifyEmailDeliveryReady } from "@/lib/email-from";
import { CDS_SENDER, cleanCopy } from "@/lib/ai/cds-voice";
import { friendlyCompanyName } from "@/lib/prospect-outreach-writer";
import { emailCoverHtml, isEmailCoverPath, loadEmailCover } from "@/lib/email-cover";
import { logActivity } from "@/lib/activity-log";

/**
 * Sending a proposal, in one place.
 *
 * This used to live inside the admin route, which was fine while a person
 * pressing Send was the only way it happened. A proposal can now be scheduled
 * for the hour a company is actually at work, and the worker that sends it
 * has no request, no session and no admin to answer to. Both callers run
 * exactly the same send, so a scheduled proposal is not a second, thinner
 * version of the real one.
 */

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export type ProposalSendInput = {
  recipient_emails?: unknown;
  recipient_email?: unknown;
  cc?: unknown;
  bcc?: unknown;
  message?: unknown;
  subject?: unknown;
  recipient_name?: unknown;
  cover_storage_path?: unknown;
  attach_profile?: unknown;
  attach_proposal?: unknown;
};

export type ProposalSendResult =
  | { ok: true; status: 200; sent_at: string; recipients: string[]; cc: string[]; bcc: string[]; deliverability?: string }
  | { ok: false; status: number; error: string };

function str(value: unknown, max = 4000) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character] || character);
}

function siteUrl() {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");
}

export async function recordProposalEvent(input: {
  proposalId: string;
  type: "created" | "edited" | "sent" | "viewed" | "downloaded" | "stage_changed" | "note";
  actor?: string | null;
  detail?: string | null;
  metadata?: Record<string, unknown>;
}) {
  await glashQuery(
    `insert into public.deal_proposal_events (proposal_id,event_type,actor,detail,metadata) values ($1,$2,$3,$4,$5)`,
    [input.proposalId, input.type, input.actor || null, input.detail || null, JSON.stringify(input.metadata || {})],
  ).catch(() => []);
}

/** To, CC and BCC each take several addresses, in any of the usual separators. */
export function emailList(value: unknown) {
  return Array.from(new Set(
    (Array.isArray(value) ? value : String(value || "").split(/[\s,;]+/)).map((entry) => String(entry || "").trim().toLowerCase()).filter(Boolean),
  ));
}

/**
 * Checks a send before it is committed to, without sending anything.
 *
 * Scheduling runs this first, so an address typed wrong is refused while the
 * person is still looking at the screen rather than failing silently at three
 * in the morning when nobody is there to fix it.
 */
export function validateRecipients(input: ProposalSendInput, fallback?: unknown) {
  const toList = emailList(input.recipient_emails ?? input.recipient_email ?? fallback);
  const ccList = emailList(input.cc).filter((email) => !toList.includes(email));
  const bccList = emailList(input.bcc).filter((email) => !toList.includes(email) && !ccList.includes(email));
  const badAddress = [...toList, ...ccList, ...bccList].find((email) => !EMAIL_PATTERN.test(email));
  if (badAddress) return { error: `"${badAddress}" is not a valid email address.`, toList, ccList, bccList };
  if (!toList.length) return { error: "Add at least one recipient before sending.", toList, ccList, bccList };
  if (toList.length > 20 || ccList.length > 20 || bccList.length > 20) {
    return { error: "Send to at most 20 addresses in each of To, CC and BCC.", toList, ccList, bccList };
  }
  return { error: "", toList, ccList, bccList };
}

/**
 * Which files go with a send.
 *
 * Pulled out as a plain function because the interesting case is one that is
 * hard to reach by hand: a proposal sent before this choice existed, resent
 * afterwards. Its recorded send has no attach_proposal at all, and reading
 * that absence as "no" would quietly drop an attachment the recipient got the
 * first time. The absence means "whatever the profile flag used to imply",
 * which is what the old code did.
 */
export function resolveAttachments(body: ProposalSendInput) {
  const attachProfile = body.attach_profile === true;
  const unset = body.attach_proposal === undefined || body.attach_proposal === null;
  return { attachProfile, attachProposal: unset ? attachProfile : body.attach_proposal === true };
}

export async function sendProposalNow(options: {
  proposalId: string;
  actor: string;
  body: ProposalSendInput;
  /** A resend repeats the last send exactly, including who it went to. */
  resending?: boolean;
}): Promise<ProposalSendResult> {
  const id = options.proposalId;
  const body: ProposalSendInput & Record<string, unknown> = { ...options.body };
  const proposal = await glashMaybeOne<any>(`select * from public.deal_proposals where id=$1`, [id]);
  if (!proposal) return { ok: false, status: 404, error: "Proposal not found." };

  // A resend repeats the last send exactly: the same people, opening line,
  // subject, picture and attachments. A proposal sent before sends were
  // remembered goes to its recorded recipient with a fresh opening line.
  if (options.resending) {
    if (!proposal.last_sent_at) return { ok: false, status: 400, error: "This proposal has not been sent yet, so there is nothing to resend." };
    const last = proposal.last_send && typeof proposal.last_send === "object" ? proposal.last_send : {};
    Object.assign(body, {
      recipient_emails: Array.isArray(last.to) && last.to.length ? last.to : proposal.recipient_email,
      cc: Array.isArray(last.cc) ? last.cc : [],
      bcc: Array.isArray(last.bcc) ? last.bcc : [],
      message: typeof last.message === "string" ? last.message : "",
      subject: typeof last.subject === "string" ? last.subject : "",
      recipient_name: typeof last.recipient_name === "string" ? last.recipient_name : "",
      cover_storage_path: typeof last.cover_storage_path === "string" ? last.cover_storage_path : "",
      attach_profile: last.attach_profile === true,
      attach_proposal: last.attach_proposal,
    });
  }

  const addresses = validateRecipients(body, proposal.recipient_email);
  if (addresses.error) return { ok: false, status: 400, error: addresses.error };
  const { toList, ccList, bccList } = addresses;
  const recipient = toList[0];

  const readyError = await verifyEmailDeliveryReady();
  if (readyError) return { ok: false, status: 503, error: readyError };

  /**
   * The language this company does business in.
   *
   * Taken from the company record, which the brand agent establishes from the
   * lang their own site declares or, failing that, their country. English
   * when nobody has established one, because a proposal nobody can read is
   * worse than one in the wrong second language.
   *
   * Fixed onto the proposal at the moment of sending, so a document sent in
   * Portuguese still says so after somebody corrects the company record.
   */
  const languageRow = proposal.prospect_id
    ? await glashMaybeOne<{ language_code: string | null }>(
      `select language_code from public.prospect_companies where prospect_id = $1::uuid`,
      [proposal.prospect_id],
    ).catch(() => null)
    : null;
  const language = normalizeLang(proposal.language_code || languageRow?.language_code || "en");

  // The link carries the language, so the page opens in it rather than
  // waiting for the reader to find the control.
  const link = language === "en"
    ? `${siteUrl()}/proposal/${proposal.public_token}`
    : `${siteUrl()}/proposal/${proposal.public_token}?lang=${language}`;
  // The recipient forwards this link far more often than they reply to it, so
  // the card is rendered now rather than by the first chat app it lands in.
  void warmProposalPreview(proposal.public_token);
  const deck = normalizeDeck(proposal.deck, { brandName: proposal.brand_name, focusArea: proposal.focus_area, title: proposal.title });
  // Never send without an opening: an empty field gets one written now.
  const intro = cleanCopy(str(body.message, 1200) || await buildProposalEmailOpening({ brandName: proposal.brand_name, focusArea: proposal.focus_area, deck }));
  // The subject the sender typed wins, then the proposal's own stored subject,
  // and only then its title.
  const subject = cleanCopy(str(body.subject, 160)) || proposal.email_subject || proposal.title;
  // A real greeting: the person if we know their name, otherwise their team.
  const recipientName = cleanCopy(str(body.recipient_name, 120));
  const greeting = recipientName ? recipientName.split(/\s+/)[0] : `${friendlyCompanyName(proposal.brand_name)} team`;
  const coverPath = body.cover_storage_path ? String(body.cover_storage_path) : "";
  if (coverPath && !isEmailCoverPath(coverPath)) {
    return { ok: false, status: 400, error: "That cover image is not valid. Upload it again." };
  }
  const cover = coverPath ? await loadEmailCover(coverPath) : null;

  // What rides along with the link. The two are chosen separately: a reader
  // who will not open a link in a cold email still opens an attachment, and a
  // reader on a phone would rather have the page than a download. Letting the
  // sender pick both is the point, so the recipient chooses how to read it.
  //
  // The proposal PDF used to be attached only as a side effect of ticking the
  // company profile, which meant there was no way to send the proposal itself
  // as a file without also sending a profile the sender may not have wanted.
  const { attachProfile, attachProposal } = resolveAttachments(body);
  const documents: Array<{ filename: string; content: Buffer; contentType: string }> = [];
  const profile = attachProfile ? await currentCompanyProfile() : null;
  if (attachProfile && !profile) {
    return { ok: false, status: 400, error: "Upload the company profile on the Proposals page first, or untick it." };
  }
  try {
    // The attached file is in their language too. A translated page beside an
    // English attachment is worse than either on its own: it reads as though
    // the translation was an afterthought, which it would be.
    if (attachProposal) {
      documents.push(await proposalPdf(
        language === "en"
          ? proposal
          : { ...proposal, deck: await translateDeck(deck, language).catch(() => deck) },
      ));
    }
    if (profile) {
      documents.push({ filename: profile.file_name, content: await companyProfileBytes(profile), contentType: "application/pdf" });
    }
  } catch (error) {
    return { ok: false, status: 500, error: error instanceof Error ? error.message : "The attachments could not be prepared." };
  }

  const html = brandedEmailHtml(`
    ${cover ? emailCoverHtml() : ""}
    <p style="margin:0 0 16px;">Hello ${escapeHtml(greeting)},</p>
    ${intro.split(/\n\s*\n/).map((paragraph) => paragraph.trim()).filter(Boolean).map((paragraph) => `<p style="margin:0 0 16px;">${escapeHtml(paragraph)}</p>`).join("")}
    <p style="margin:0 0 6px;">The proposal, <strong>${escapeHtml(deck.cover.title)}</strong>, is ready for you here:</p>
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0 22px;"><tr><td style="border-radius:10px;background:#0A4FE8;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:13px 22px;color:#ffffff;text-decoration:none;font-weight:700;">View the proposal</a></td></tr></table>
    <p style="margin:0 0 16px;">It sets out what we understood about ${escapeHtml(friendlyCompanyName(proposal.brand_name))}, where we see the opportunity, and how we would approach the work. ${attachProposal && profile
      ? "I have also attached the proposal as a PDF, together with our company profile, so you have both to hand."
      : attachProposal
        ? "I have also attached the proposal as a PDF, so you can read it however suits you."
        : profile
          ? "I have also attached our company profile. The proposal itself can be downloaded as a PDF from the same page."
          : "You can also download it as a PDF from the same page."}</p>
    <p style="margin:0 0 16px;">If it resonates, the simplest next step is a short conversation to shape the scope together. You can choose a time at <a href="${escapeHtml(deck.cta.primary_url)}" style="color:#0A4FE8;">${escapeHtml(deck.cta.primary_url)}</a>, or simply reply to this email.</p>
    <p style="margin:0 0 4px;">Best regards,</p>
    <p style="margin:0;"><strong>${escapeHtml(CDS_SENDER.name)}</strong><br/>${escapeHtml(CDS_SENDER.title)}</p>
  `, { eyebrow: "CDS Space proposal", preheader: deck.cover.title });

  // A send that fails must say why, on the proposal's own timeline rather than
  // only in a server log nobody reads.
  /**
   * One message per person, each addressed only to them.
   *
   * Three addresses in one To line means every reader sees the other two, and
   * a proposal that arrives looking circulated reads as a mailshot rather
   * than as a letter to them. It also hands one company the names of
   * everybody else we are talking to there, which is theirs to share and not
   * ours.
   *
   * So the list is sent through one at a time. Not as blind copies of a
   * single message, which still arrives with an empty or unfamiliar To line
   * and is exactly the shape spam filters are built to catch, but as separate
   * messages that each look like what they are.
   *
   * Anyone deliberately copied in is copied on the first message only. A CC
   * exists so one person can follow the conversation, and repeating it for
   * every recipient would put the same email in their inbox three times.
   */
  const failures: string[] = [];
  /** The addresses that actually took the message. */
  const reached: string[] = [];

  for (const [index, address] of toList.entries()) {
    try {
      await sendEmail({
        to: address,
        cc: index === 0 ? ccList.join(", ") || undefined : undefined,
        bcc: index === 0 ? bccList.join(", ") || undefined : undefined,
        subject,
        html,
        // An unsolicited proposal is marketing, whatever else it is, so it
        // carries a way out and is never sent to someone who has used one.
        kind: "marketing",
        fromName: `${CDS_SENDER.name}, CDS Space`,
        ...(cover || documents.length ? { attachments: [...(cover ? [cover] : []), ...documents] } : {}),
      });
      reached.push(address);
    } catch (sendError) {
      const reason = sendError instanceof Error ? sendError.message : "The mail server rejected the message.";
      failures.push(`${address}: ${reason.slice(0, 160)}`);
    }
  }

  // One refused address among four is not a failed send, and recording it as
  // one would hide the three that arrived. It is only a failure when nobody
  // received it.
  if (!reached.length) {
    const reason = failures[0] || "The mail server rejected the message.";
    await recordProposalEvent({ proposalId: id, type: "note", actor: options.actor, detail: `Send failed: ${reason.slice(0, 380)}` });
    return { ok: false, status: 502, error: `The proposal was not sent: ${reason}` };
  }
  if (failures.length) {
    await recordProposalEvent({
      proposalId: id,
      type: "note",
      actor: options.actor,
      detail: `Sent to ${reached.length} of ${toList.length}. Did not reach: ${failures.join("; ").slice(0, 380)}`,
    });
  }

  /**
   * Remember who we actually wrote to.
   *
   * An address that received a proposal is better evidence than one found on
   * a page: somebody chose it, and it did not bounce. Writing it back onto
   * the company means the next proposal to that brand opens with the people
   * already on it rather than making somebody find them again.
   *
   * Stored on the company record because that is where the recipient lookup
   * reads from, so nothing else has to change for them to appear.
   */
  if (proposal.prospect_id && reached.length) {
    await glashQuery(
      `update public.prospect_companies
          set emails = (
                select coalesce(jsonb_agg(distinct entry), '[]'::jsonb)
                  from (
                    select entry from jsonb_array_elements(coalesce(emails, '[]'::jsonb)) as entry
                    union all
                    select jsonb_build_object(
                      'email', address,
                      'kind', 'general',
                      'on_domain', true,
                      'source_url', 'Written to on ' || to_char(now(), 'DD Mon YYYY'),
                      'channel', 'we wrote to them'
                    )
                      from unnest($2::text[]) as address
                     where not exists (
                       select 1 from jsonb_array_elements(coalesce(emails, '[]'::jsonb)) as existing
                        where lower(existing->>'email') = lower(address)
                     )
                  ) as merged
              ),
              updated_at = now()
        where prospect_id = $1::uuid`,
      [proposal.prospect_id, reached],
    ).catch(() => []);
  }

  await glashQuery(
    `update public.deal_proposals
        set recipient_email=$2, email_subject=$4, status='sent', language_code=$6,
            stage=case when stage in ('draft','ready') then 'sent' else stage end,
            sent_at=coalesce(sent_at, now()), last_sent_at=now(), send_count=send_count+1,
            updated_by=$3, updated_at=now(), last_send=$5::jsonb
      where id=$1`,
    [id, recipient, options.actor, subject, JSON.stringify({
      to: toList, cc: ccList, bcc: bccList, message: intro, subject,
      recipient_name: recipientName, cover_storage_path: coverPath, attach_profile: attachProfile, attach_proposal: attachProposal,
    }), language],
  );
  await recordProposalEvent({
    proposalId: id,
    type: "sent",
    actor: options.actor,
    detail: [options.resending ? "Resent" : "", toList.join(", "), ccList.length ? `CC ${ccList.join(", ")}` : "", bccList.length ? `BCC ${bccList.length}` : ""].filter(Boolean).join(" · "),
  });
  await logActivity({
    action: "deals.proposal.send", page: "deals/proposals", resource_type: "deal_proposal",
    resource_id: id, resource_label: proposal.title,
    metadata: { recipients: toList, cc: ccList, bcc: bccList, attachments: documents.map((document) => document.filename) },
  }).catch(() => undefined);

  return {
    ok: true,
    status: 200,
    sent_at: new Date().toISOString(),
    recipients: toList,
    cc: ccList,
    bcc: bccList,
    // Accepted by the mail server is not the same as delivered.
    deliverability: emailSenderAlignmentWarning() || undefined,
  };
}
