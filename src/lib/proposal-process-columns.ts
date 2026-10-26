import "server-only";

import { chatComplete } from "@/lib/ai/openai";
import { PROPOSAL_VOICE, WRITING_MODEL, cleanCopy } from "@/lib/ai/cds-voice";
import { PROCESS_PROBLEMS, PROCESS_PAYOFF, type ProposalDeck } from "@/lib/proposal-deck";

/**
 * The two columns of the process table that belong to the client.
 *
 * Steps 1 to 5 are how CDS Space works and never change. "The Problem" and
 * "The Payoff" either name this company's situation or they are furniture: a
 * client who recognises the same seven bullets from someone else's proposal
 * has learned that nobody looked at their business.
 *
 * Kept apart from the deck writer so the columns can be rewritten on their own,
 * for a proposal drafted before this rule existed or one whose scope changed.
 */

const CANNED = new Set([...PROCESS_PROBLEMS, ...PROCESS_PAYOFF].map((entry) => entry.toLowerCase()));

export type ProcessColumns = { problems: string[]; payoff: string[] };

function labels(value: unknown, min: number, max: number): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const entry of value) {
    const raw = cleanCopy(String(entry || "")).replace(/[.;]+$/, "").trim();
    if (!raw) continue;
    // The table is set in sentence case, and a column where some cells start
    // lower case and others upper reads as a mistake rather than a style.
    const label = raw.charAt(0).toUpperCase() + raw.slice(1);
    const words = label.split(/\s+/).length;
    // A table cell holds a label, not a sentence, and a one-word label says
    // nothing. Anything outside that range is the writer missing the brief.
    if (words < 2 || words > 6) continue;
    if (CANNED.has(label.toLowerCase())) continue;
    if (kept.some((existing) => existing.toLowerCase() === label.toLowerCase())) continue;
    kept.push(label);
    if (kept.length >= max) break;
  }
  return kept.length >= min ? kept : [];
}

/**
 * Writes the client's problem and payoff labels from the proposal's own
 * argument. Returns null when the result would not be better than what the
 * deck already has, so a failed call never replaces real work with filler.
 */
export async function writeProcessColumns(input: {
  brandName: string;
  focusArea: string;
  /** What our team is recommending, which the payoff column has to reflect. */
  recommendations?: string;
  deck: ProposalDeck;
}): Promise<ProcessColumns | null> {
  const deck = input.deck;
  const evidence = {
    brand: input.brandName,
    engagement: input.focusArea.slice(0, 2500),
    what_we_understand_about_them: deck.who_we_are?.body?.join(" ").slice(0, 1200) || "",
    the_problem_as_written: deck.rewind?.problems || [],
    the_outcome_they_want: (deck.big_picture?.outcomes || []).map((entry) => `${entry.title}: ${entry.detail}`),
    opportunities: (deck.opportunities?.items || []).map((entry) => `${entry.title}: ${entry.detail}`),
    the_payoff_as_written: deck.payoff?.items || [],
    what_we_are_recommending: input.recommendations?.trim().slice(0, 2500) || undefined,
  };

  const system = [
    "You write the two client columns of the CDS Space process table.",
    PROPOSAL_VOICE,
    "The table's five middle steps are fixed and are not yours to write. You write only the first column, The Problem, and the last column, The Payoff.",
    "Each entry is a label of two to five words that fits in a narrow table cell. No sentences, no full stops, no semicolons.",
    "problems: four to seven labels naming what is actually wrong for this specific company, taken from the supplied argument.",
    "payoff: six to eight labels naming what this specific company gains once the work is done.",
    "Every label must belong to this company and no other. Name their sector, their market, their channel, their operation or their audience wherever the evidence supports it.",
    "Never write a label that could appear in any proposal ever written, such as: inconsistent brand experience, fragmented systems, poor customer experience, weak digital presence, stronger brand recognition, greater customer trust, consistent experiences, faster execution.",
    "Where we are recommending something, the payoff column must show what this client gains from it, said once and in their terms.",
    "Say nothing the supplied argument does not support. No invented figures, no invented facts, no hype, no em dashes.",
    'Return only JSON: {"problems":[],"payoff":[]}',
  ].join("\n");

  const { text } = await chatComplete([
    { role: "system", content: system },
    { role: "user", content: JSON.stringify(evidence) },
  ], { model: WRITING_MODEL, temperature: 0.4, max_tokens: 600, response_format: { type: "json_object" } });

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, ""));
  } catch {
    return null;
  }

  const problems = labels(parsed.problems, 3, 7);
  const payoff = labels(parsed.payoff, 4, 8);
  if (!problems.length || !payoff.length) return null;
  return { problems, payoff };
}
