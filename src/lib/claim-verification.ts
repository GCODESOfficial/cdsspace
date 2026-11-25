/**
 * Checking a claim before it is put in front of the company it is about.
 *
 * A proposal for Arista Networks opened by telling them their website does
 * not respond on www.arista.com. It responds. The check ran once, at one
 * moment, got an answer it read as failure, and that answer became a sentence
 * in a document sent to the company, where it is the first thing they can
 * disprove and the last thing they will trust us about.
 *
 * Two different faults produced it, and both are addressed here.
 *
 * A single look is not evidence. Sites rate limit, time out, and refuse
 * unfamiliar clients, and all of those look identical to being down if you
 * only look once. So a claim of this kind is re-checked, more than once, at
 * the moment of writing rather than whenever research happened to run.
 *
 * Being refused is not being down. A 403 means the site is there and does not
 * want robots; a 429 means it is there and we asked too often. Reading either
 * as "does not respond" is how a working site gets described as broken.
 *
 * Nothing here judges design or branding. Those are opinions and are argued
 * as opinions. This only settles the claims that have a true answer, and its
 * job is to delete the ones that turn out to be false.
 */
import "server-only";

export type SiteFacts = {
  host: string;
  /** What the server said, or null when nothing answered at all. */
  status: number | null;
  /** The site served something: any answer below 400. */
  serves: boolean;
  /**
   * The site is there but would not serve us: 401, 403, 405, 406, 429, 503.
   * Not down, and never to be described as down.
   */
  refusedUs: boolean;
  /** Nothing answered after every attempt. The only state worth claiming. */
  unreachable: boolean;
  attempts: number;
  note: string;
};

/** Answers that mean "not like this", rather than "not at all". */
const REFUSAL = new Set([401, 403, 405, 406, 429, 503]);

const USER_AGENT = process.env.RESEARCH_CONTACT_EMAIL
  ? `CDSSpaceResearch/1.0 (+${process.env.RESEARCH_CONTACT_EMAIL})`
  : "CDSSpaceResearch/1.0 (+https://cdsspace.pro)";

/**
 * Whether one host serves a page, asked more than once.
 *
 * Three attempts with a pause between them, because the failure this exists
 * to prevent is a single unlucky request. A host that answers on any attempt
 * is serving, and that settles it.
 */
export async function checkHost(host: string, attempts = 3): Promise<SiteFacts> {
  const url = `https://${host.replace(/^https?:\/\//, "").replace(/\/.*$/, "")}/`;
  let status: number | null = null;
  let refusedUs = false;
  let used = 0;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    used = attempt + 1;
    try {
      const response = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" },
        signal: AbortSignal.timeout(15_000),
      });
      await response.body?.cancel();
      status = response.status;
      if (response.status < 400) {
        return {
          host, status, serves: true, refusedUs: false, unreachable: false, attempts: used,
          note: `Answered ${response.status}.`,
        };
      }
      if (REFUSAL.has(response.status)) refusedUs = true;
    } catch {
      // Timed out or would not connect. Worth another try, not a conclusion.
    }
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 1_200));
  }

  return {
    host,
    status,
    serves: false,
    refusedUs,
    // Refusing us is not being unreachable, and must never be claimed as one.
    unreachable: !refusedUs && status === null,
    attempts: used,
    note: refusedUs
      ? `The site is there and would not serve us (${status}). That is a block on robots, not an outage.`
      : status === null
        ? "Nothing answered after three attempts."
        : `Answered ${status}.`,
  };
}

export type SiteVerdict = {
  apex: SiteFacts;
  www: SiteFacts;
  /** True only when neither host served and neither merely refused us. */
  wholeSiteDown: boolean;
  /** True only when one genuinely serves and the other is genuinely unreachable. */
  oneVariantBroken: boolean;
};

/** Both forms of the address, checked properly. */
export async function verifySite(website: string): Promise<SiteVerdict | null> {
  const bare = String(website || "")
    .replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/^www\./i, "").toLowerCase();
  if (!bare || !bare.includes(".")) return null;

  const [apex, www] = await Promise.all([checkHost(bare), checkHost(`www.${bare}`)]);
  return {
    apex,
    www,
    wholeSiteDown: apex.unreachable && www.unreachable,
    oneVariantBroken: (apex.serves && www.unreachable) || (www.serves && apex.unreachable),
  };
}

/**
 * Claims that assert something mechanical about a website.
 *
 * Only these are checkable. A sentence about how a brand feels is an opinion
 * and is left alone, because deleting opinions is censorship rather than
 * verification.
 */
const SITE_DOWN_CLAIM = /\b(does not respond|doesn't respond|not responding|did not respond|is down|was down|offline|unreachable|does not load|doesn't load|fails to load|no longer resolves|serves an error|reaches an error|returns an error|may be down|not served a page|served no page)\b/i;

const WWW_CLAIM = /\b(www\.|without www|bare domain|www prefix|www address)\b/i;

const HTTPS_CLAIM = /\b(no https|not secure|without https|insecure connection|missing ssl|no ssl certificate|certificate (is )?(invalid|expired))\b/i;

export type ClaimCheck = {
  claim: string;
  /** Kept, or removed because the site says otherwise. */
  verdict: "kept" | "removed";
  reason: string;
};

/**
 * Removes the claims this site disproves.
 *
 * One-directional, like every other check of its kind here: a claim survives
 * unless the evidence contradicts it. The aim is not to prove every sentence,
 * which is impossible for the ones about judgement; it is to make sure
 * nothing survives that we can see is untrue.
 */
export function checkClaimsAgainstSite(claims: string[], verdict: SiteVerdict | null): ClaimCheck[] {
  return claims.map((claim) => {
    const text = String(claim || "").trim();
    if (!verdict) return { claim: text, verdict: "kept" as const, reason: "No site was checked." };

    const saysDown = SITE_DOWN_CLAIM.test(text);
    const aboutWww = WWW_CLAIM.test(text);

    if (saysDown && aboutWww) {
      // The exact Arista case: a claim about one address form.
      if (!verdict.oneVariantBroken) {
        const serving = [verdict.apex, verdict.www].filter((entry) => entry.serves).map((entry) => entry.host);
        return {
          claim: text,
          verdict: "removed" as const,
          reason: serving.length
            ? `Both address forms answer now (${serving.join(" and ")}), so this is not true.`
            : "Neither address form could be confirmed broken, so this is not safe to assert.",
        };
      }
      return { claim: text, verdict: "kept" as const, reason: "One address form really is unreachable." };
    }

    if (saysDown) {
      if (!verdict.wholeSiteDown) {
        const refused = verdict.apex.refusedUs || verdict.www.refusedUs;
        return {
          claim: text,
          verdict: "removed" as const,
          reason: refused
            ? "The site is there and only refused our request, which is a block on robots rather than an outage."
            : "The site answers, so it is not down.",
        };
      }
      return { claim: text, verdict: "kept" as const, reason: "Neither address answered after three attempts." };
    }

    if (HTTPS_CLAIM.test(text) && (verdict.apex.serves || verdict.www.serves)) {
      // Every check here is made over https, so serving at all disproves it.
      return {
        claim: text,
        verdict: "removed" as const,
        reason: "The site served a page over https, so this is not true.",
      };
    }

    return { claim: text, verdict: "kept" as const, reason: "Nothing contradicts this." };
  });
}

/** Whether a sentence makes a mechanical claim worth checking at all. */
export function isCheckableClaim(value: string): boolean {
  return SITE_DOWN_CLAIM.test(value) || HTTPS_CLAIM.test(value);
}
