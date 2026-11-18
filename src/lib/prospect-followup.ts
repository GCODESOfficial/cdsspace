/**
 * The second email to a company that has not replied to the first.
 *
 * A follow-up written without the first one in front of it is not a follow-up.
 * It repeats the same observation in the same words, or it opens as though
 * nothing had been sent, and a reader who ignored the first email now has two
 * cold emails from the same stranger. So the first email is read, named and
 * built on: this is the second time we have written, here is what we said,
 * and here is the thing that is new.
 *
 * What is new is usually the proposal. When one is attached, the email says so
 * plainly, because a PDF a reader did not expect is a reason to open the
 * message and the single strongest thing a follow-up can carry.
 */
import "server-only";

import { chatComplete } from "@/lib/ai/openai";
import {
  CDS_SENDER, PROPOSAL_EMAIL_RULE, VALUE_FIRST_RULE, WRITING_MODEL, cleanCopy, friendlyCompanyName,
} from "@/lib/ai/cds-voice";

/** Writing needs a key; without one the follow-up is still sent, plainly. */
function canUseAi() {
  return Boolean(process.env.OPENAI_API_KEY);
}

export type PreviousEmail = { subject: string; message: string; sentAt: string | null };

export type FollowUp = { subject: string; message: string };

/** How long ago the first email went, in words a sentence can use. */
export function timeSince(sentAt: string | null): string {
  if (!sentAt) return "";
  const then = new Date(sentAt).getTime();
  if (!Number.isFinite(then)) return "";
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return "earlier today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

function fallbackFollowUp(companyName: string, previous: PreviousEmail, attaching: boolean): FollowUp {
  const brand = friendlyCompanyName(companyName) || "your team";
  const when = timeSince(previous.sentAt);
  return {
    subject: previous.subject ? `Following up: ${previous.subject}`.slice(0, 120) : `Following up with ${brand}`,
    message: [
      `I wrote to you ${when || "recently"} about ${brand}'s digital presence and I know how easily a message like that gets buried.`,
      attaching
        ? "I have attached the proposal as a PDF so you can see exactly what we would do and what it is worth, without needing to open anything online."
        : "I am still happy to share what we put together whenever it is useful.",
      "If this is not the right time, say so and I will leave it there.",
    ].join("\n\n"),
  };
}

export async function buildFollowUpEmail(input: {
  companyName: string;
  previous: PreviousEmail;
  /** What the proposal argues, when one is being attached. */
  proposalSummary?: string;
  attachingProposal: boolean;
}): Promise<FollowUp> {
  const fallback = fallbackFollowUp(input.companyName, input.previous, input.attachingProposal);
  if (!canUseAi()) return fallback;

  const system = [
    `You are ${CDS_SENDER.name}, ${CDS_SENDER.title}, writing a second email to a company that did not reply to your first.`,
    VALUE_FIRST_RULE,
    PROPOSAL_EMAIL_RULE,
    "The first email is supplied. Make it unmistakable that this is the second time you have written: refer to what you said, in your own words and in one short clause, so the reader knows which message this follows without being made to feel they owe you an answer.",
    "Never repeat the first email. Say the one thing that is new, which is usually the proposal.",
    "Never imply the reader was rude, never say you are following up because you have not heard back, and never ask why they did not reply. The most common reason is that they were busy, and saying so for them is what makes a second email welcome rather than resented.",
    input.attachingProposal
      ? "A proposal is attached to this email as a PDF. Say so plainly, name what is in it in one line, and make that the reason to open the message."
      : "Nothing is attached. Offer what you have in one line and leave it with them.",
    "Give them an easy way out in the last line: if the timing is wrong, they can say so and hear nothing further. That line is what keeps a second email from reading as pressure.",
    "Between 70 and 120 words, in three or four short paragraphs. Do not greet the reader and do not sign off; both are added for you.",
    "Also write a subject line under 60 characters that reads as a continuation rather than a new pitch.",
    'Return strict JSON: {"subject": string, "message": string}.',
  ].filter(Boolean).join(" ");

  const evidence = {
    company: input.companyName,
    sent: timeSince(input.previous.sentAt),
    first_email_subject: input.previous.subject,
    first_email_body: input.previous.message.slice(0, 6000),
    proposal_summary: input.proposalSummary?.slice(0, 4000) || undefined,
    attaching_proposal_pdf: input.attachingProposal,
  };

  try {
    const { text } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence).slice(0, 14_000) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.4, max_tokens: 600 },
    );
    const parsed = JSON.parse(text) as Partial<FollowUp>;
    const message = cleanCopy(String(parsed.message || "")).trim();
    const subject = cleanCopy(String(parsed.subject || "")).replace(/\s+/g, " ").trim();
    if (!message) return fallback;
    return {
      message: message.slice(0, 4000),
      subject: (subject || fallback.subject).slice(0, 160),
    };
  } catch {
    return fallback;
  }
}
