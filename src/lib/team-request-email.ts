/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { glashMaybeOne } from "@/lib/glashdb/postgres";
import { brandedEmailHtml } from "@/lib/email-template";
import { sendEmail } from "@/lib/email-from";
import { requestKind } from "@/lib/team-requests";

/**
 * Email about a request, to the member who made it.
 *
 * The in-app notice is only seen by somebody who opens the portal, and the
 * whole point of these messages is that they reach a person who may not be
 * at their desk: an overnight stay approved at eight in the evening, a
 * question that needs an answer before a decision can be made. So the answer
 * goes to their inbox as well.
 *
 * Never fatal. A request that is decided but whose email bounces is still
 * decided, and the member still sees it in the portal; swallowing the failure
 * here keeps a mail problem from undoing a decision.
 */

const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character] || character);
}

function paragraphs(value: string) {
  return value
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p style="margin:0 0 16px;">${escapeHtml(block).replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

function button(label: string, href: string) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:18px 0 22px;"><tr><td style="border-radius:10px;background:#0A4FE8;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 22px;color:#ffffff;text-decoration:none;font-weight:700;">${escapeHtml(label)}</a></td></tr></table>`;
}

async function member(memberId: string) {
  return glashMaybeOne<{ full_name: string; email: string }>(
    `select full_name, email from public.team_members where id = $1::uuid`,
    [memberId],
  ).catch(() => null);
}

function firstName(fullName: string) {
  return fullName.split(/\s+/)[0] || "there";
}

/** Confirms to the member that their request was received. */
export async function emailRequestSubmitted(input: { memberId: string; kind: string; subject: string }) {
  const person = await member(input.memberId);
  if (!person?.email) return;
  const label = requestKind(input.kind)?.label || "request";

  const html = brandedEmailHtml(`
    <p style="margin:0 0 16px;">Hello ${escapeHtml(firstName(person.full_name))},</p>
    <p style="margin:0 0 16px;">Your request has been sent to management and is now in their queue.</p>
    <p style="margin:0 0 6px;"><strong>${escapeHtml(label)}</strong></p>
    <p style="margin:0 0 16px;color:#5C6C8B;">${escapeHtml(input.subject)}</p>
    <p style="margin:0 0 16px;">You will get another email when it is answered. If you need to add something, or change your mind, you can do that from your requests page.</p>
    ${button("See your requests", `${SITE}/team/requests`)}
  `, { eyebrow: "Team request", preheader: `We have your request: ${input.subject}` });

  await sendEmail({
    to: person.email,
    subject: `We have your request: ${input.subject || label}`,
    html,
  }).catch(() => undefined);
}

/** Tells the member the decision, and why. */
export async function emailRequestDecided(input: {
  memberId: string;
  kind: string;
  subject: string;
  outcome: "approved" | "declined";
  note: string;
  decidedBy: string;
}) {
  const person = await member(input.memberId);
  if (!person?.email) return;
  const label = requestKind(input.kind)?.label || "request";
  const approved = input.outcome === "approved";

  const html = brandedEmailHtml(`
    <p style="margin:0 0 16px;">Hello ${escapeHtml(firstName(person.full_name))},</p>
    <p style="margin:0 0 16px;">Your ${escapeHtml(label.toLowerCase())} has been <strong>${approved ? "approved" : "declined"}</strong>${input.decidedBy ? ` by ${escapeHtml(input.decidedBy)}` : ""}.</p>
    <p style="margin:0 0 6px;color:#5C6C8B;">${escapeHtml(input.subject)}</p>
    ${input.note ? `<div style="margin:16px 0;padding:14px 16px;border-radius:10px;background:${approved ? "#ECFDF5" : "#FEF2F2"};">${paragraphs(input.note)}</div>` : ""}
    ${approved
      ? "<p style=\"margin:0 0 16px;\">Nothing else is needed from you. The full request and this decision stay on your requests page.</p>"
      : "<p style=\"margin:0 0 16px;\">If something has changed, or there is more to say, you can ask again from your requests page.</p>"}
    ${button("Open your requests", `${SITE}/team/requests`)}
  `, {
    eyebrow: "Team request",
    preheader: `${approved ? "Approved" : "Declined"}: ${input.subject}`,
  });

  await sendEmail({
    to: person.email,
    subject: `${approved ? "Approved" : "Declined"}: ${input.subject || label}`,
    html,
  }).catch(() => undefined);
}

/** A reviewer has asked the member something before deciding. */
export async function emailRequestQuestion(input: {
  memberId: string;
  kind: string;
  subject: string;
  question: string;
  askedBy: string;
}) {
  const person = await member(input.memberId);
  if (!person?.email) return;
  const label = requestKind(input.kind)?.label || "request";

  const html = brandedEmailHtml(`
    <p style="margin:0 0 16px;">Hello ${escapeHtml(firstName(person.full_name))},</p>
    <p style="margin:0 0 16px;">${escapeHtml(input.askedBy || "Management")} has a question about your ${escapeHtml(label.toLowerCase())} before deciding on it.</p>
    <p style="margin:0 0 6px;color:#5C6C8B;">${escapeHtml(input.subject)}</p>
    <div style="margin:16px 0;padding:14px 16px;border-radius:10px;background:#FFFBEB;">${paragraphs(input.question)}</div>
    <p style="margin:0 0 16px;">Answering on your requests page puts it back in front of them.</p>
    ${button("Answer the question", `${SITE}/team/requests`)}
  `, { eyebrow: "Team request", preheader: `A question about: ${input.subject}` });

  await sendEmail({
    to: person.email,
    subject: `A question about your ${label.toLowerCase()}`,
    html,
  }).catch(() => undefined);
}
