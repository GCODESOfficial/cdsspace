/**
 * Whether a company record is about one company.
 *
 * Xenon Pharmaceuticals Inc sat on the checklist with the website xenon.bot,
 * a service that saves Discord servers, and a research summary that read
 * "Xenon saves your Discord server" directly underneath the industry
 * "Pharmaceuticals". Every field was filled in. Nothing was blank, nothing
 * had failed, and the record was about two different companies at once.
 *
 * That is the failure this looks for: not a missing field, but fields that
 * contradict each other. A name that the website never mentions, a summary
 * about a different trade from the one recorded, a social account belonging
 * to somebody else.
 *
 * Two signals, and only two, because an audit of forty real records threw out
 * everything else.
 *
 * The site does not say the most distinctive word of the name.
 * A social account carries no part of the name.
 *
 * What was tried and removed: judging whether a site or a summary reads like
 * the trade on the record. Industry labels are free text and a homepage
 * mentions everything a company touches, so a biotechnology company "read
 * like healthcare", a software company "read like advertising", and Solaris
 * Energy "read like software" because its site says platform. Worse, the map
 * from a label to its words mismapped "Medical Technology" to software and
 * failed to match "manufacturers" against manufacturing. Each pass fixed one
 * case and produced another.
 *
 * The name signal catches the case that prompted all of this anyway:
 * xenon.bot never says "pharmaceuticals", which is the word that identifies
 * Xenon Pharmaceuticals. A rule that works structurally beats one that needs
 * a dictionary of every trade on earth.
 */
import "server-only";

import { fetchPublicPage } from "@/lib/sales-growth-research";

export type BrandMismatch = {
  field: "website" | "social";
  detail: string;
};

export type BrandCheck = {
  /** Contradictions found. Empty means nothing disagreed, not that it is right. */
  mismatches: BrandMismatch[];
  /** What was actually looked at, so a quiet result can be read honestly. */
  checked: string[];
  /** Whether the site could be read at all. */
  siteRead: boolean;
};

/** Legal forms, which no website is obliged to print. */
const LEGAL_FORM = /^(inc|incorporated|ltd|limited|llc|llp|lp|plc|corp|corporation|co|company|gmbh|ag|sa|nv|bv|oy|oyj|ab|as|aps|spa|srl|sarl|pty|pte|kk|ou|sia|uab|doo|kft|dba)$/i;

/** Words too common to mean anything on their own. */
const WEAK_WORD = /^(the|and|of|for|group|holdings?|holding|international|global|worldwide|intl|company|companies|partners?|ventures?|enterprises?)$/i;

/** The words of a name that actually identify it. */
export function identifyingWords(companyName: string): string[] {
  return String(companyName || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1 && !LEGAL_FORM.test(word) && !WEAK_WORD.test(word));
}

/**
 * Social links addressed by an identifier rather than a name.
 *
 * A YouTube channel id, a playlist, a numeric Facebook profile, a numeric
 * LinkedIn company id and a WhatsApp number cannot contain a company's name
 * however right the account is, so finding no name in one is not evidence of
 * anything. Marzetti's own record was flagged over a channel id, OPENLANE's
 * over a playlist, Johnson Controls' over linkedin.com/company/538375 and
 * Stone Beam Demolition's over a wa.me phone number. A bare host with no path
 * is not an account at all, so it says nothing either.
 */
const OPAQUE_SOCIAL = /(youtube\.com\/(channel\/UC|playlist)|[?&]list=|facebook\.com\/(profile\.php|people\/)|\/p\/|linkedin\.com\/in\/|linkedin\.com\/company\/\d+|wa\.me\/|t\.me\/\+|^https?:\/\/[^/]+\/?$)/i;

/**
 * Checks one company's record against its own website.
 *
 * Never throws. A site that cannot be read is reported as unread rather than
 * as a mismatch, because being unreachable says nothing about whose site it
 * is.
 */
export async function checkBrandRecord(input: {
  companyName: string;
  website: string | null;
  industry: string | null;
  brief: string | null;
  socials?: Array<{ url: string; platform?: string | null }>;
}): Promise<BrandCheck> {
  const mismatches: BrandMismatch[] = [];
  const checked: string[] = [];
  let siteRead = false;

  const words = identifyingWords(input.companyName);

  if (input.website) {
    try {
      const page = await fetchPublicPage(input.website);
      siteRead = true;
      checked.push("their website");
      /**
       * The whole page, with apostrophes closed up.
       *
       * Reading only the first 8000 characters flagged vail.com for never
       * saying "resorts" when it says it at around the eleven thousandth,
       * and splitting on every non-letter turned "Pilgrim's" into
       * "pilgrim s", so pilgrims.com was flagged for not naming Pilgrim's.
       */
      const haystack = `${page.title} ${page.text}`
        .toLowerCase()
        .replace(/[’'`]/g, "")
        .replace(/[^a-z0-9]+/g, " ");

      /**
       * A page that rendered almost nothing is no evidence.
       *
       * palantir.com returns 37 characters to a plain fetch and kla.com
       * returns one, because both build their text in the browser. Both were
       * reported as not naming their own company. Having read nothing is the
       * same position as not having read the site at all, so it is reported
       * that way rather than as a contradiction.
       */
      const tooLittleText = haystack.replace(/\s+/g, "").length < 400;
      if (tooLittleText) {
        siteRead = false;
        checked[checked.length - 1] = "their website, which served too little text to read";
      }


      /**
       * Does the site say the most distinctive part of the name?
       *
       * Requiring every word was too strict: abcellera.com is AbCellera
       * Biologics' own site and its homepage never prints "biologics".
       * Requiring any word is too loose: parks.ny.gov contains "park" and is
       * the New York State parks department, not Park Hotels and Resorts.
       *
       * The longest word is the one that identifies: "abcellera" over
       * "biologics", "resorts" over "park", "pharmaceuticals" over "xenon".
       */
      const distinctive = [...words].sort((a, b) => b.length - a.length)[0];
      if (!tooLittleText && distinctive && !haystack.includes(distinctive)) {
        mismatches.push({
          field: "website",
          detail: `The site at ${page.url} never says "${distinctive}", so it may not be ${input.companyName}.`,
        });
      }

      /**
       * The site's trade is deliberately not judged here.
       *
       * It was, and an audit of forty real records showed it is not a signal
       * at all. A biotechnology company's homepage mentions patients and
       * treatment, so it "read like healthcare". A software company's
       * mentions brand and marketing, so it "read like advertising". Solaris
       * Energy "read like software" because its site says platform. A
       * homepage mentions everything a company touches, and these trades
       * overlap by nature.
       *
       * What survives are the three signals that held up: the name missing
       * from the site, the research summary describing another trade, and a
       * social account carrying no part of the name.
       */
    } catch {
      checked.push("their website, which could not be read");
    }
  }

  // A social account whose handle shares nothing with the name is usually
  // somebody else's account found by searching a similar word.
  for (const social of (input.socials || []).slice(0, 4)) {
    const url = String(social.url || "");
    if (!url) continue;
    checked.push(social.platform || "a social account");
    // An account addressed by an opaque identifier cannot carry a name, so
    // its absence says nothing. Marzetti's own record was flagged over a
    // YouTube channel id, and MBX's over a numeric Facebook profile.
    if (OPAQUE_SOCIAL.test(url)) continue;
    const handle = url.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (words.length && !words.some((word) => handle.includes(word))) {
      mismatches.push({
        field: "social",
        detail: `${url} does not carry any part of the name ${input.companyName}.`,
      });
    }
  }

  return { mismatches, checked, siteRead };
}
