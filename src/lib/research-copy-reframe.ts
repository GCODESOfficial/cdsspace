/**
 * Rewriting research copy that was written as a list of faults.
 *
 * The research used to be asked for pain points: what was wrong, what it was
 * costing, and who inside the company felt it. That is honest reporting and a
 * poor way to open a proposal, because the first thing a prospect read was a
 * paragraph explaining that their website was failing them. The prompts now
 * ask for the opportunity instead, which fixes everything written from here
 * on and nothing already stored against the five thousand companies that have
 * been researched.
 *
 * This rewrites what is stored, and it is a rewrite of the language only. The
 * model is given the existing copy and may not add a fact, a number or an
 * observation that is not already in it: the evidence was gathered once and
 * is not being revisited, so anything new here would be invention. If the
 * rewrite comes back the wrong shape, the original is kept, because copy that
 * reads badly is better than copy that says something nobody checked.
 */
import "server-only";

import { chatComplete } from "@/lib/ai/openai";
import { JARGON, VALUE_FIRST_RULE, WRITING_MODEL, cleanCopy } from "@/lib/ai/cds-voice";

export type ResearchCopy = {
  pain_points: string[];
  how_we_help: string[];
  outreach_angle: string;
};

export type ReframeResult =
  | { ok: true; copy: ResearchCopy; jargon: boolean }
  | { ok: false; reason: string };

const SYSTEM = [
  "You rewrite existing sales research so that it argues from what a company stands to gain.",
  VALUE_FIRST_RULE,
  "You are rewriting, not researching. Every fact, observation, place, platform, service and timescale in your answer must already appear in the text you were given. Never add a fact, a number, a percentage, a benchmark, a competitor or a claim about what something costs the business, however reasonable it would be.",
  "Never remove a material observation to make the copy more positive. The same thing is still being said; it is being said as the opportunity it is.",
  "Build each rewritten opportunity in three moves: what the company stands to gain, then the present position the original described, stated once and neutrally so the reason the gain is available stays visible, then what the gain is worth in something the business already measures, such as enquiries, orders, qualified leads, retention, the time a task takes or the confidence a buyer or investor takes away.",
  "Say the gain in concrete terms. A sentence that promises a better experience, a stronger presence or a more modern look, with nothing behind it, is worse than the sentence it replaced: it is vaguer and it still is not about the business.",
  "Each rewritten item is at least as long as the one it replaces and at most about twice its length. Keep the same number of items in the same order, because item 1 of the opportunities pairs with item 1 of what we would deliver.",
  "Never name code or technology. No HTML, CSS, markup, doctype, meta tags, viewport, JavaScript, frameworks, plugins or SEO tags, and no element names such as font, center, marquee or frames. Say what a visitor experiences instead: that the pages do not resize for a phone, that the look is inconsistent between pages, that a buyer cannot find what they came for. The visible effect is already in the copy you were given, so use it.",
  "Write plain professional English in ASCII. Never use em dashes.",
  'Return only JSON: {"pain_points": string[], "how_we_help": string[], "outreach_angle": string}.',
].join(" ");

/** Whether this copy still reads as an audit, so it is worth rewriting. */
const FAULT_LANGUAGE = /\b(outdated|out of date|lacks?|lacking|poor|weak|broken|failing|fails?|hampers?|hinders?|suffers?|deficien\w*|inadequate|obsolete|deprecated|neglect\w*|diminish\w*|undermin\w*|driving away|losing (?:customers|credibility|visitors|business)|holding (?:them|it) back|falls? behind|oversight|shortcoming|problem|issue)\b/i;

export function readsAsAnAudit(copy: Partial<ResearchCopy>): boolean {
  const text = [
    ...(Array.isArray(copy.pain_points) ? copy.pain_points : []),
    ...(Array.isArray(copy.how_we_help) ? copy.how_we_help : []),
    String(copy.outreach_angle || ""),
  ].join(" ");
  return FAULT_LANGUAGE.test(text);
}

function list(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => String(entry ?? "").trim()).filter(Boolean);
}

export async function reframeResearchCopy(input: {
  companyName: string;
  copy: Partial<ResearchCopy>;
}): Promise<ReframeResult> {
  const pains = list(input.copy.pain_points);
  const helps = list(input.copy.how_we_help);
  const angle = String(input.copy.outreach_angle || "").trim();
  if (!pains.length && !angle) return { ok: false, reason: "nothing to rewrite" };

  const payload = {
    company: input.companyName,
    pain_points: pains,
    how_we_help: helps,
    outreach_angle: angle,
  };

  const { text } = await chatComplete(
    [
      { role: "system", content: SYSTEM },
      { role: "user", content: JSON.stringify(payload).slice(0, 20_000) },
    ],
    { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.2, max_tokens: 2400 },
  );

  let parsed: Partial<ResearchCopy>;
  try {
    parsed = JSON.parse(text) as Partial<ResearchCopy>;
  } catch {
    return { ok: false, reason: "the rewrite was not valid JSON" };
  }

  const newPains = list(parsed.pain_points).map(cleanCopy);
  const newHelps = list(parsed.how_we_help).map(cleanCopy);
  const newAngle = cleanCopy(String(parsed.outreach_angle || "").trim());

  // The two lists pair up by position, so a rewrite that drops or adds an
  // item silently re-pairs every entry after it with the wrong one.
  if (newPains.length !== pains.length) return { ok: false, reason: "the rewrite changed the number of opportunities" };
  if (newHelps.length !== helps.length) return { ok: false, reason: "the rewrite changed the number of actions" };
  if (angle && !newAngle) return { ok: false, reason: "the rewrite dropped the angle" };

  const copy = { pain_points: newPains, how_we_help: newHelps, outreach_angle: newAngle || angle };
  // Reported rather than rejected: the copy it replaces names the same
  // technology, so a rewrite that still does is no worse, and a run that
  // leaves a lot of it behind is worth knowing about.
  const jargon = JARGON.test([...copy.pain_points, ...copy.how_we_help, copy.outreach_angle].join(" "));
  return { ok: true, copy, jargon };
}
