import "server-only";

/**
 * How much of the research pass is allowed to reach a paid model.
 *
 * Research used to be all or nothing: with a key every company paid for a long
 * synthesis call, a competitor call and up to six vision calls, and without a
 * key the whole directory fell back to a thin hand-built record. Neither is
 * what a directory of a million companies needs.
 *
 *   off     Nothing reaches a model. Everything is read from the site, search
 *           results, DNS and public registers. Free, and still produces a
 *           graded website, issues, contacts, competitors and a deal score.
 *   assist  The default. Facts are read first and the model is told what is
 *           already known, so it is paid only for the judgement that is left:
 *           the narrative, the pain points and the first email. Vision is
 *           capped and the competitor call runs only when free search came up
 *           short.
 *   full    The original behaviour, for a company worth the spend.
 *
 * Set PROSPECT_AI_MODE to choose. An unset or unrecognised value means assist,
 * and no key at all always means off whatever the setting says.
 */

export type ProspectAiMode = "off" | "assist" | "full";

export function prospectAiMode(): ProspectAiMode {
  if (!process.env.OPENAI_API_KEY) return "off";
  const raw = String(process.env.PROSPECT_AI_MODE || "").trim().toLowerCase();
  if (raw === "off" || raw === "none" || raw === "free") return "off";
  if (raw === "full" || raw === "all") return "full";
  return "assist";
}

/** Whether the pass may make any paid model call at all. */
export function aiAllowed() {
  return prospectAiMode() !== "off";
}

/**
 * How many logo comparisons one company may pay for.
 *
 * A company with six social accounts used to mean six vision calls. Two is
 * enough to tell a consistent brand from an inconsistent one, and the free
 * checks (identical bytes, matching dimensions) still run on all of them.
 */
export function visionCallBudget() {
  const mode = prospectAiMode();
  if (mode === "off") return 0;
  if (mode === "full") return 6;
  return 2;
}

/**
 * How much evidence to send with the synthesis call.
 *
 * In assist mode the model is given enough to write about the company and no
 * more. The site sample is the single biggest part of the prompt, so it is the
 * one that matters most.
 */
export function evidenceBudget() {
  const mode = prospectAiMode();
  if (mode === "full") {
    return { siteText: 6000, mentions: 2500, competitorResults: 4000, homepage: 600 };
  }
  return { siteText: 2500, mentions: 1200, competitorResults: 1500, homepage: 400 };
}

/**
 * Whether to pay for competitors from model knowledge.
 *
 * Free search already names competitors for most companies. Paying a second
 * model call to name more, and then discarding the answer because the search
 * already filled the lists, is pure waste. In assist mode the call runs only
 * when search genuinely came up short.
 */
export function shouldAskModelForCompetitors(foundBySearch: number) {
  const mode = prospectAiMode();
  if (mode === "off") return false;
  if (mode === "full") return true;
  return foundBySearch < 3;
}
