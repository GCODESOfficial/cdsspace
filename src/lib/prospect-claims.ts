/**
 * What we are willing to say to a prospect about their own business.
 *
 * Research produces three kinds of sentence, and only one of them belongs in
 * front of a company:
 *
 *   1. Something we observed and can point at. "The homepage publishes no
 *      social preview image." A prospect can check it and we are right.
 *   2. Something we failed to observe. "No profile image could be read."
 *      That is a fact about our scraper, not about their brand, and it is
 *      usually wrong: it is how a hospital with a perfectly good YouTube
 *      channel was told it had none.
 *   3. Something true but internal. "The domain receives mail through Google
 *      Workspace." That is how we reach them, not a problem they have.
 *
 * Only the first kind may reach an email, a proposal or a prospect-facing
 * list. The rest are either kept as an explicit "unchecked" status or dropped.
 *
 * No server imports: the admin panel filters by the same rule it displays.
 */

/** Sentences that describe our own failure to look, rather than anything observed. */
const NOT_OBSERVED = [
  /could not be read/i,
  /could be read/i,
  /was not assessed|has not been assessed|were not assessed|not assessed/i,
  /refus(?:ed|es) automated/i,
  // "No dated markup signals" was our own phrase for "nothing here looks
  // old-fashioned", which is the absence of a problem. The writer read it as
  // markup containing dates and invented a search-ranking consequence out of
  // it, so any mention of the phrase is excluded rather than trusted.
  /dated markup/i,
  /markup signals/i,
  /publishes no logo/i,
  /confirm .*by eye|compare .*by eye/i,
  /inconclusive/i,
  /did not expose/i,
  /could not be (?:opened|downloaded|checked|verified|confirmed)/i,
  /nothing here should/i,
];

/** True but ours, not theirs: contact intelligence, not a problem to solve. */
const INTERNAL_ONLY = [
  /receives mail through/i,
  /live and deliverable/i,
  /SOA record/i,
  /technical contact for the domain/i,
  /\bMX\b.*record/i,
  /name ?servers?\b/i,
];

/** Observations that are real but say nothing is wrong. */
const NOT_A_PROBLEM = [
  /^the website loads normally\.?$/i,
  /^the site answered \d+/i,
];

/**
 * May this sentence be shown to the company it is about?
 *
 * The test is deliberately one-directional: anything matching a doubt is
 * excluded. A claim we are unsure how to classify is excluded too, because the
 * cost of a wrong claim to a prospect is far higher than the cost of a quieter
 * email.
 */
export function isClientSafeClaim(value: unknown): boolean {
  const text = String(value || "").trim();
  if (text.length < 12) return false;
  if (NOT_OBSERVED.some((pattern) => pattern.test(text))) return false;
  if (INTERNAL_ONLY.some((pattern) => pattern.test(text))) return false;
  if (NOT_A_PROBLEM.some((pattern) => pattern.test(text))) return false;
  return true;
}

/** The same test over a list, keeping order and dropping duplicates. */
export function clientSafeClaims(values: unknown): string[] {
  const list = Array.isArray(values) ? values : [];
  const kept: string[] = [];
  for (const value of list) {
    const text = String(value || "").trim();
    if (!isClientSafeClaim(text)) continue;
    if (kept.some((entry) => entry.toLowerCase() === text.toLowerCase())) continue;
    kept.push(text);
  }
  return kept;
}

/**
 * A brand finding that may be quoted to the company.
 *
 * "Unchecked" exists precisely so a reader can see what was not looked at, so
 * it stays in the record and stays out of the pitch. "Missing" is only
 * trusted when the detail reads as an observation rather than a failure.
 */
export function isClientSafeFinding(finding: { status?: string; detail?: string } | null | undefined): boolean {
  if (!finding) return false;
  if (finding.status === "unchecked") return false;
  return isClientSafeClaim(finding.detail);
}
