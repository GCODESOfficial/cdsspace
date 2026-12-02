import "server-only";

import { chatComplete } from "@/lib/ai/openai";
import {
  CDS_SENDER,
  CDS_VOICE,
  FIRST_EMAIL_PRINCIPLES,
  JARGON,
  MATERIALITY_RULE,
  WRITING_MODEL,
  cleanCopy,
  findBannedPhrases,
  friendlyCompanyName,
} from "@/lib/ai/cds-voice";
import { outreachGuidanceFor } from "@/lib/prospect-country-norms";
import { stackPitch } from "@/lib/prospect-stack-pitch";

export { friendlyCompanyName };

/**
 * Writes the first email to a company we have never spoken to.
 *
 * The model is made to understand the company before it is allowed to say
 * anything about it: what the business is, who it serves, what its website
 * and channels are for, and which findings actually matter to that. Only then
 * does it write, and it writes a diagnosis rather than a pitch, ending on a
 * small question that is easy to say yes to.
 */

export type OutreachFinding = { title: string; detail?: string; severity?: string; area?: string; evidence?: string };

export interface OutreachCompany {
  company_name: string;
  website?: string | null;
  industry?: string | null;
  country?: string | null;
  brief?: string | null;
  employee_range?: string | null;
  is_public?: boolean | null;
  website_findings?: string[];
  pain_points?: string[];
  brand_findings?: string[];
  /** What the site is built with, as our own checker read it. */
  website_stack?: string | null;
  website_stack_platform?: string | null;
  website_stack_confidence?: string | null;
}

export interface FirstEmail {
  subject: string;
  message: string;
  /** The reasoning behind the email, kept for the reader of the audit panel. */
  essence: string;
  observation: string;
  why_it_matters: string;
}

function wordCount(text: string) {
  return text.split(/\s+/).filter(Boolean).length;
}

function parse(text: string): Record<string, unknown> {
  try { return JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "")); } catch { return {}; }
}

/** The finished email: our greeting, the written body, our sign-off. */
export function composeFirstEmail(input: { displayName: string; body: string; sender?: { name: string; title: string } }) {
  const sender = input.sender || CDS_SENDER;
  // Strip any greeting or sign-off the model added despite being told not to.
  const body = cleanCopy(input.body)
    .replace(/^(?:hello|hi|dear|good (?:morning|afternoon|day))\b[^\n]*\n+/i, "")
    .replace(/\n+(?:best regards|kind regards|regards|warm regards|best|sincerely|thank you|thanks)[\s,]*\n[\s\S]*$/i, "")
    .trim();
  return `Hello ${input.displayName} team,\n\n${body}\n\nBest regards,\n${sender.name}\n${sender.title}`;
}

export async function writeFirstEmail(input: {
  company: OutreachCompany;
  findings?: OutreachFinding[];
  strengths?: string[];
  sender?: { name: string; title: string };
}): Promise<FirstEmail> {
  const company = input.company;
  const displayName = friendlyCompanyName(company.company_name);
  const sender = input.sender || CDS_SENDER;

  const evidence = [
    `Company: ${displayName} (registered as ${company.company_name})`,
    company.website ? `Website: ${company.website}` : "Website: none found",
    company.industry ? `Industry: ${company.industry}` : "",
    company.country ? `Country: ${company.country}` : "",
    company.employee_range ? `Size: ${company.employee_range}` : "",
    company.is_public ? "Publicly listed company." : "",
    company.brief ? `What we know about them: ${company.brief.slice(0, 1500)}` : "",
    input.findings?.length
      ? `Findings observed on their properties:\n${input.findings.slice(0, 12).map((finding, index) => `${index + 1}. ${finding.title}${finding.detail ? `: ${finding.detail}` : ""}${finding.evidence ? ` (seen at ${finding.evidence})` : ""}`).join("\n")}`
      : "",
    company.website_findings?.length ? `Website review notes:\n- ${company.website_findings.slice(0, 8).join("\n- ")}` : "",
    company.brand_findings?.length ? `Brand consistency notes:\n- ${company.brand_findings.slice(0, 6).join("\n- ")}` : "",
    company.website_stack === "php" && company.website_stack_confidence === "confirmed"
      ? `What the website is built on: ${company.website_stack_platform ? `${company.website_stack_platform}, running on PHP` : "PHP"}, read from the live site.`
      : "",
    input.strengths?.length ? `What they already do well:\n- ${input.strengths.slice(0, 6).join("\n- ")}` : "",
  ].filter(Boolean).join("\n");

  // A site our checker confirmed as PHP is a rebuild we can quote for, so the
  // email has to raise it rather than leave the strongest reason to reply out.
  const pitch = stackPitch(company);

  // How a stranger properly introduces themselves where this company sits,
  // plus anything our team has taught the writer about that country.
  const guidance = await outreachGuidanceFor(company.country).catch(() => ({ instruction: "" }));

  const system = [
    CDS_VOICE,
    MATERIALITY_RULE,
    FIRST_EMAIL_PRINCIPLES,
    guidance.instruction,
    `You are writing as ${sender.name}, ${sender.title}, in the first person singular.`,
    "Everything you say about the company must come from the supplied evidence. Never invent a statistic, a client, a result, or a finding.",
    "Write the body only: no greeting line and no sign-off. They are added for you.",
    "Work in this order and return every field:",
    "essence: two sentences on what the company is, who it serves, and what makes it distinctive.",
    "purpose: what its website and channels need to achieve for a business like this.",
    "material_findings: the findings that genuinely affect that purpose, each in a few words. Leave out the rest.",
    "observation: the single most useful observation, phrased as an opportunity.",
    pitch
      ? [
          "security: two or three sentences, written as a colleague passing on something useful rather than as a warning or a pitch. Say what the site is built on, that it is a sound choice, that a critical issue was published recently affecting every version of it and a fix is already out, dating it exactly as the supplied wording does, and that it is worth making sure whoever looks after the site has applied it. Then, briefly and as an option rather than advice, that we rebuild sites like this on a modern system that needs less of this attention, with their design and content kept as they are.",
          `Base it on this and do not overstate it: ${pitch.emailPoint}`,
          "Write it the way you would say it to a founder who is not technical. You may name what the site is built on, but do not use the words framework, plugin, codebase or source code.",
          "Never criticise PHP as a language, never suggest the site is insecure or has been broken into, and never imply the people who built or maintain it were careless. The issue affected every version, including current ones, so there is nothing for them to feel caught out by. Do not include a link.",
          "Place it with the observation, not as a separate warning, and keep the email inside its word count by giving less room to the smaller findings.",
        ].join(" ")
      : "",
    "standing: the sentences that make clear this is not a judgement on whoever built what they have, but care enough to bring global brand communication standards to them, with CDS Space as living proof of that standard.",
    "why_it_matters: one sentence linking it to their purpose.",
    "subject and body: the email itself.",
    `Return only JSON: {"essence":"","purpose":"","material_findings":[],"observation":"",${pitch ? '"security":"",' : ""}"why_it_matters":"","standing":"","subject":"","body":""}`,
  ].filter(Boolean).join("\n");

  const ask = async (extra?: string) => {
    const { text } = await chatComplete([
      { role: "system", content: system },
      { role: "user", content: evidence },
      ...(extra ? [{ role: "user" as const, content: extra }] : []),
    ], { model: WRITING_MODEL, temperature: 0.55, max_tokens: 1100, response_format: { type: "json_object" } });
    return parse(text);
  };

  let draft = await ask();
  const problems = (candidate: Record<string, unknown>) => {
    const body = String(candidate.body || "");
    const issues: string[] = [];
    const banned = findBannedPhrases(`${candidate.subject || ""}\n${body}`);
    if (banned.length) issues.push(`It uses phrases that read as a template: ${banned.join(", ")}. Say the same thing in your own words.`);
    const words = wordCount(body);
    if (words < 110 || words > 200) issues.push(`The body is ${words} words; keep it between 120 and 190.`);
    if (/\b(call|meeting|schedule|calendar)\b/i.test(body)) issues.push("It asks for a call or meeting. End instead on a small permission question, such as whether it would be useful if you sent the observations.");
    if (String(candidate.subject || "").length > 60) issues.push("The subject is longer than 60 characters.");
    const jargon = `${candidate.subject || ""} ${body}`.match(JARGON);
    if (jargon) issues.push(`It mentions "${jargon[0]}", which is technical language. Describe only what a visitor sees or experiences, or choose a different observation.`);
    return issues;
  };

  // Up to two corrections: a rewrite can fix one problem and bring back another.
  for (let round = 0; round < 2; round += 1) {
    const issues = problems(draft);
    if (!issues.length) break;
    const revised = await ask(`Revise the email. ${issues.join(" ")} Keep everything else that works. Return the full JSON again.`);
    if (String(revised.body || "").trim()) draft = revised;
  }

  const body = String(draft.body || "").trim();
  if (!body) throw new Error("The email could not be written. Try again.");
  return {
    subject: cleanCopy(String(draft.subject || `A few observations on ${displayName}`)).slice(0, 120),
    message: composeFirstEmail({ displayName, body, sender }),
    essence: cleanCopy(String(draft.essence || "")),
    observation: cleanCopy(String(draft.observation || "")),
    why_it_matters: cleanCopy(String(draft.why_it_matters || "")),
  };
}
