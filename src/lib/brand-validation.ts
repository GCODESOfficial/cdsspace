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
 * The checks are deliberately asymmetric. Agreement proves little, because a
 * page can mention a name by coincidence. Contradiction proves a great deal,
 * because two descriptions of the same company do not disagree about what it
 * sells. So this reports contradictions and stays quiet otherwise.
 */
import "server-only";

import { fetchPublicPage } from "@/lib/sales-growth-research";

export type BrandMismatch = {
  field: "website" | "industry" | "social";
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
 * Trades that cannot be the same trade.
 *
 * Only pairs that genuinely exclude each other, because an industry label is
 * coarse and a company can honestly sit in two of them. A pharmaceutical
 * company does not also run a Discord bot, and that is the kind of pair worth
 * acting on.
 */
const TRADE_TERMS: Record<string, RegExp> = {
  pharmaceuticals: /\b(pharmaceutical|medicine|medicines|drug|drugs|clinical|therapeutic|patients?|treatment|biotech|molecule|trials?)\b/i,
  healthcare: /\b(health|clinic|hospital|patients?|care|medical|dental|therapy)\b/i,
  software: /\b(software|app|platform|api|saas|developers?|cloud|dashboard|integration)\b/i,
  construction: /\b(construction|building|contractor|civil|concrete|roofing|renovation)\b/i,
  mining: /\b(mining|mineral|ore|drilling|exploration|gold|copper|quarry)\b/i,
  energy: /\b(energy|power|electricity|solar|turbine|grid|fuel|petroleum|coke|coal)\b/i,
  banking: /\b(bank|banking|deposits?|lending|loans?|branch|savings)\b/i,
  insurance: /\b(insurance|insurer|policyholders?|underwriting|claims?|premiums?)\b/i,
  logistics: /\b(logistics|freight|shipping|haulage|warehouse|courier|fleet)\b/i,
  hospitality: /\b(hotel|restaurant|hospitality|rooms?|guests?|dining|bar)\b/i,
  education: /\b(school|college|university|students?|courses?|curriculum|tuition)\b/i,
  retail: /\b(retail|store|shop|products?|checkout|basket|customers?)\b/i,
  manufacturing: /\b(manufactur|factory|production|assembly|plant|machining)\b/i,
  agriculture: /\b(farm|agricultur|crops?|livestock|harvest|seeds?)\b/i,
  realestate: /\b(real estate|property|properties|lettings|tenants?|landlord|realty)\b/i,
};

/** The trade key an industry label belongs to, if any is recognised. */
function tradeKeyFor(industry: string): string | null {
  const text = String(industry || "").toLowerCase().replace(/[^a-z]+/g, "");
  if (!text) return null;
  for (const key of Object.keys(TRADE_TERMS)) {
    if (text.includes(key) || key.includes(text)) return key;
  }
  // A few labels that do not share a word with their key.
  if (/pharma|biotech|lifescience/.test(text)) return "pharmaceuticals";
  if (/property|realty/.test(text)) return "realestate";
  if (/technolog|it|saas/.test(text)) return "software";
  if (/oilgas|petroleum|utilit/.test(text)) return "energy";
  if (/financ|invest|capital/.test(text)) return "banking";
  return null;
}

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
  const trade = tradeKeyFor(input.industry || "");

  if (input.website) {
    try {
      const page = await fetchPublicPage(input.website);
      siteRead = true;
      checked.push("their website");
      const haystack = `${page.title} ${page.text.slice(0, 8000)}`.toLowerCase().replace(/[^a-z0-9]+/g, " ");

      // Does the site name the company at all? Every identifying word has to
      // appear, because one of two matching is how Xenon Pharmaceuticals
      // became a Discord bot.
      const missing = words.filter((word) => !haystack.includes(word));
      if (words.length && missing.length) {
        mismatches.push({
          field: "website",
          detail: `The site at ${page.url} never says ${missing.map((word) => `"${word}"`).join(" or ")}, so it may not be ${input.companyName}.`,
        });
      }

      // Does what the site is about match the trade on the record?
      if (trade && TRADE_TERMS[trade] && !TRADE_TERMS[trade].test(haystack)) {
        mismatches.push({
          field: "industry",
          detail: `The record says ${input.industry}, and nothing on their site reads like ${input.industry?.toLowerCase()}.`,
        });
      }
    } catch {
      checked.push("their website, which could not be read");
    }
  }

  // The research summary describes a business. If it describes a different
  // trade from the one recorded, one of the two is about another company.
  if (trade && input.brief && TRADE_TERMS[trade]) {
    checked.push("the research summary");
    if (!TRADE_TERMS[trade].test(input.brief)) {
      const otherTrade = Object.entries(TRADE_TERMS)
        .find(([key, pattern]) => key !== trade && pattern.test(input.brief || ""));
      mismatches.push({
        field: "industry",
        detail: otherTrade
          ? `The record says ${input.industry}, and the research reads like ${otherTrade[0]}: "${input.brief.slice(0, 120)}".`
          : `The research summary does not read like ${input.industry?.toLowerCase()}: "${input.brief.slice(0, 120)}".`,
      });
    }
  }

  // A social account whose handle shares nothing with the name is usually
  // somebody else's account found by searching a similar word.
  for (const social of (input.socials || []).slice(0, 4)) {
    const handle = String(social.url || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (!handle) continue;
    checked.push(social.platform || "a social account");
    if (words.length && !words.some((word) => handle.includes(word))) {
      mismatches.push({
        field: "social",
        detail: `${social.url} does not carry any part of the name ${input.companyName}.`,
      });
    }
  }

  return { mismatches, checked, siteRead };
}
