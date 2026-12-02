import "server-only";

import { CDS_SENDER, CDS_VOICE, FIRST_EMAIL_PRINCIPLES, MATERIALITY_RULE, VALUE_FIRST_RULE, cleanCopy } from "@/lib/ai/cds-voice";
import { outreachGuidanceFor } from "@/lib/prospect-country-norms";
import { clientSafeClaims } from "@/lib/prospect-claims";
import { resolveSocialAccount } from "@/lib/prospect-social-accounts";
import { composeFirstEmail, friendlyCompanyName } from "@/lib/prospect-outreach-writer";

import { promises as dns } from "node:dns";

import { chatComplete } from "@/lib/ai/openai";
import { CATEGORIES } from "@/lib/constants";
import { fetchPublicPage, isSocialHost, normalizeDomain, researchPublicSite, searchOpenWeb, type SiteResearch } from "@/lib/sales-growth-research";
import { detectListing, looksLikeStartup, normalizeCountry, sizeBandFor, type SizeBand } from "@/lib/prospect-directory";
import { isInfrastructureMailbox } from "@/lib/email-infrastructure";
import { isExcludedDomain } from "@/lib/prospect-exclusions";
import { assessBrandConsistency, checkDomainVariants, domainVariantFinding, type BrandFinding, type DomainVariant } from "@/lib/prospect-brand";
import { EMPTY_WEBSITE_SIGNALS, detectProspectIssues, type ProspectIssue, type WebsiteSignals } from "@/lib/prospect-issues";
import { extractFacts, factsForPrompt, bandForCount, type ExtractedFacts } from "@/lib/prospect-facts";
import { aiAllowed, evidenceBudget, prospectAiMode, shouldAskModelForCompetitors } from "@/lib/prospect-ai-mode";
import { likelyMailboxes, traceDomainContacts, type DnsContact } from "@/lib/prospect-dns";
import {
  competitorIdentity,
  competitorsFromSearch,
  sanitizeCompetitors,
  type CompetitorSearchResult,
  type CompetitorType,
  type ProspectCompetitor,
} from "@/lib/prospect-competitors";

export type ActivityStatus = "unknown" | "active" | "dormant" | "inactive";
export type WebsiteStatus = "unknown" | "missing" | "broken" | "outdated" | "dated" | "modern";

export interface EnrichedContact {
  full_name: string;
  job_title: string | null;
  seniority: "decision_maker" | "influencer" | "operational" | "unknown";
  email: string | null;
  email_confidence: "verified_public" | "pattern_guess" | "unknown";
  phone: string | null;
  linkedin_url: string | null;
  source_url: string | null;
}

export interface EnrichedCompany {
  company_name: string;
  domain: string | null;
  website: string | null;
  country: string | null;
  city: string | null;
  industry: string | null;
  employee_range: string | null;
  employee_count: number | null;
  size_band: SizeBand | null;
  founded_year: number | null;
  is_public: boolean | null;
  stock_exchanges: string[];
  ticker: string | null;
  is_startup: boolean | null;
  countries: string[];
  activity_status: ActivityStatus;
  activity_evidence: string;
  website_status: WebsiteStatus;
  website_score: number | null;
  website_findings: string[];
  /** The five issues the directory filters on, from the signals above. */
  issues: ProspectIssue[];
  brand_consistency: BrandFinding[];
  domain_variants: DomainVariant[];
  dns_contacts: DnsContact[];
  suggested_mailboxes: string[];
  socials: Array<{ platform: string; url: string }>;
  emails: Array<{ email: string; source_url: string; kind: string }>;
  phones: string[];
  brief: string;
  pain_points: string[];
  how_we_help: string[];
  service_fit: Array<{ service: string; reason: string }>;
  competitors_local: ProspectCompetitor[];
  competitors_global: ProspectCompetitor[];
  outreach_angle: string;
  outreach_subject: string;
  outreach_email: string;
  deal_score: number;
  priority: "high" | "medium" | "low";
  sources: string[];
  contacts: EnrichedContact[];
}

const SERVICE_NAMES = CATEGORIES.map((category) => category.name);

const DECISION_TITLES = /\b(founder|co-?founder|owner|ceo|chief|cxo|coo|cmo|cto|cfo|president|managing director|md\b|director|partner|principal|head of|vp\b|vice president|general manager|proprietor)\b/i;
const INFLUENCER_TITLES = /\b(manager|lead|marketing|brand|communications|growth|product|design|creative|digital)\b/i;
export const GENERIC_MAILBOX = /^(info|hello|contact|support|admin|sales|enquiry|enquiries|inquiries|office|mail)@/i;

function clip(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
}

function list(value: unknown, max: number, itemMax = 400) {
  return Array.isArray(value) ? value.map((entry) => clip(entry, itemMax)).filter(Boolean).slice(0, max) : [];
}

function objectList<T extends Record<string, string>>(value: unknown, shape: Record<keyof T, number>, max: number): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const source = entry as Record<string, unknown>;
    const result = {} as Record<string, string>;
    for (const [key, maxLength] of Object.entries(shape)) result[key] = clip(source[key], maxLength);
    return Object.values(result).some(Boolean) ? [result as T] : [];
  }).slice(0, max);
}

function parseJson(text: string) {
  const cleaned = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("AI returned an invalid object.");
  return parsed as Record<string, unknown>;
}

function seniorityFor(title: string): EnrichedContact["seniority"] {
  if (DECISION_TITLES.test(title)) return "decision_maker";
  if (INFLUENCER_TITLES.test(title)) return "influencer";
  return title ? "operational" : "unknown";
}

/**
 * Scores how modern the public website is. Every signal is read off the served
 * markup, so a low score is evidence we can quote back in outreach rather than
 * an opinion. Lower score means a more outdated site, which is a stronger lead.
 */
function assessWebsite(html: string, research: SiteResearch | null): { status: WebsiteStatus; score: number; findings: string[]; signals: WebsiteSignals } {
  const findings: string[] = [];
  let score = 100;
  const penalise = (points: number, finding: string) => { score -= points; findings.push(finding); };
  // Each signal is recorded as well as narrated: the issue filters read these,
  // so they never depend on how a finding happens to be worded.
  const signals: WebsiteSignals = { ...EMPTY_WEBSITE_SIGNALS };

  if (!/<meta[^>]+name=["']viewport["']/i.test(html)) {
    signals.noViewport = true;
    penalise(22, "No responsive viewport meta tag, so the site is unlikely to adapt to mobile screens.");
  }
  if (/<table[^>]*>[\s\S]{0,4000}?<table/i.test(html) && !/<main|<section|<article/i.test(html)) {
    signals.tableLayout = true;
    penalise(18, "Layout appears to be built with nested tables rather than modern layout elements.");
  }
  if (/<(font|center|marquee|frameset|blink)\b/i.test(html)) {
    signals.deprecatedElements = true;
    penalise(20, "Deprecated HTML elements (font, center, marquee, or frames) are still in use.");
  }
  if (/\bbgcolor=|\balign=["']?(left|right|center)/i.test(html)) {
    signals.presentationalAttributes = true;
    penalise(8, "Presentational HTML attributes are used in place of CSS.");
  }
  if (/jquery[.-](1|2)\.\d+/i.test(html)) {
    signals.endOfLifeLibraries = true;
    penalise(12, "The site loads a long-unsupported jQuery 1.x or 2.x build.");
  }
  if (/\.swf\b|application\/x-shockwave-flash/i.test(html)) {
    signals.flash = true;
    penalise(25, "Flash content is still referenced, which no browser has supported since 2020.");
  }
  if (!/<!doctype html>/i.test(html.slice(0, 400))) {
    signals.noDoctype = true;
    penalise(10, "The page does not declare a modern HTML5 doctype.");
  }
  if (!research?.description) penalise(8, "No meta description is published, which weakens search and social previews.");
  if (/bootstrap[.-]?3\.|bootstrap[.-]?2\./i.test(html)) {
    signals.endOfLifeLibraries = true;
    penalise(8, "An end-of-life Bootstrap 2 or 3 build is loaded.");
  }
  // twitter.com links still resolve to X and remain common in official share
  // widgets. The hostname alone is not evidence of an unmaintained website.
  if (!/<img[^>]+(srcset|loading=["']lazy["'])/i.test(html) && (html.match(/<img\b/gi) || []).length > 6) {
    signals.imagesNotResponsive = true;
    penalise(6, "Images are served without responsive srcset or lazy loading.");
  }

  // The copyright year is not scored. "© 1995-2026" records when the site's
  // content was first published, not when it was last touched, and even a
  // stale footer year says nothing about the user flow, the interface design
  // or how consistently the brand is presented, which is what we sell against.

  score = Math.max(0, Math.min(100, score));
  const status: WebsiteStatus = score < 45 ? "outdated" : score < 70 ? "dated" : "modern";
  return { status, score, findings, signals };
}

/** Recent public mentions are the cheapest proxy for "is this company still trading". */
function assessActivity(input: { reachable: boolean; blocked?: boolean; html: string; mentions: Array<{ title: string; description: string }> }): { status: ActivityStatus; evidence: string } {
  // A site that refused the check tells us nothing about whether the company
  // trades, so it must not be read as a company gone quiet.
  if (input.blocked) {
    return { status: "unknown", evidence: "The website refused automated checks, so trading status was not assessed." };
  }
  if (!input.reachable) {
    return { status: "unknown", evidence: "The website could not be reached, so trading status could not be confirmed from the site itself." };
  }
  const thisYear = new Date().getFullYear();
  const recentYear = new RegExp(`\\b(${thisYear}|${thisYear - 1})\\b`);
  const siteRecent = recentYear.test(input.html);
  const mentionRecent = input.mentions.some((entry) => recentYear.test(`${entry.title} ${entry.description}`));
  const closureSignal = input.mentions.some((entry) => /\b(ceased trading|liquidation|wound up|shut down|closed down|acquired by|dissolved|bankrupt)\b/i.test(`${entry.title} ${entry.description}`));

  if (closureSignal) return { status: "inactive", evidence: "Public results mention closure, dissolution, or acquisition; verify with a registry before any outreach." };
  if (siteRecent && mentionRecent) return { status: "active", evidence: `The website and recent public results both reference ${thisYear} or ${thisYear - 1}.` };
  if (siteRecent || mentionRecent) return { status: "active", evidence: `Recent activity found in ${siteRecent ? "the website content" : "public search results"}.` };
  return { status: "dormant", evidence: "The website responds but shows no recent dated activity, and no recent public mentions were found." };
}

function scoreDeal(input: { website: { status: WebsiteStatus; score: number }; activity: ActivityStatus; contacts: EnrichedContact[]; socials: number; emails: number }) {
  let score = 0;
  // An outdated site on a trading company is exactly the brief: real need, real budget.
  if (input.website.status === "outdated") score += 35;
  else if (input.website.status === "dated") score += 25;
  else if (input.website.status === "missing" || input.website.status === "broken") score += 20;
  else score += 8;

  if (input.activity === "active") score += 25;
  else if (input.activity === "dormant") score += 8;
  else if (input.activity === "inactive") score -= 15;

  const decisionMakers = input.contacts.filter((contact) => contact.seniority === "decision_maker");
  score += Math.min(20, decisionMakers.length * 10);
  if (decisionMakers.some((contact) => contact.email)) score += 10;
  else if (input.emails > 0) score += 5;
  if (input.socials >= 2) score += 10;
  else if (input.socials === 1) score += 5;

  return Math.max(0, Math.min(100, score));
}

/** Whether a domain exists at all, so a remembered website is never stored if it is not real. */
export async function domainResolves(url: string) {
  let host = "";
  try { host = new URL(url).hostname; } catch { return false; }
  if (!host.includes(".")) return false;
  const lookup = dns.lookup(host).then(() => true, () => false);
  const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4000));
  return Promise.race([lookup, timeout]);
}

/**
 * Competitors identified from what the company does rather than from a search
 * result page. Public search rarely returns a clean "who competes with X"
 * answer, so a company with a clear industry and description is matched
 * against the businesses known to serve the same customers. Local means
 * based in the company's own country; global means based in any other.
 * Each answer must name the competitor's official site, and a site whose
 * domain does not resolve is dropped.
 */
async function competitorsFromKnowledge(input: {
  companyName: string;
  website: string | null;
  country: string;
  industry: string;
  brief: string;
  services: string[];
}): Promise<{ local: ProspectCompetitor[]; global: ProspectCompetitor[] }> {
  const none = { local: [], global: [] };
  if (!canUseAi() || (!input.brief && !input.industry)) return none;
  try {
    const { text } = await chatComplete([
      {
        role: "system",
        content: [
          "You are a market analyst. Identify the real competitors of the company described, using your knowledge of its industry and market.",
          "A direct competitor sells a substantially similar product or service to the same customers. An indirect competitor meets the same customer need another way, or competes for the same budget.",
          "Only name companies you are confident exist and operate today, with their official website homepage. Never name the company itself, its subsidiaries, its parent, a directory, a marketplace listing, a news site, or a review site.",
          "For every competitor give the country where it is headquartered, as a full country name.",
          "Return up to 6 competitors based in the same country as the company and up to 6 based in other countries, mixing direct and indirect. Prefer well-established companies a buyer in that market would actually compare.",
          "If you do not know enough about the company's market to name competitors with confidence, return an empty list.",
          "Write in plain professional English. Do not use em dashes.",
          'Return only JSON: {"competitors":[{"name":"","url":"","country":"","type":"direct|indirect","note":"one sentence on why it competes"}]}',
        ].join(" "),
      },
      {
        role: "user",
        content: [
          `Company: ${input.companyName}`,
          input.website ? `Website: ${input.website}` : "",
          input.country ? `Country: ${input.country}` : "Country: unknown",
          input.industry ? `Industry: ${input.industry}` : "",
          input.brief ? `What it does: ${input.brief.slice(0, 1500)}` : "",
          input.services.length ? `Offers include: ${input.services.slice(0, 8).join("; ")}` : "",
        ].filter(Boolean).join("\n"),
      },
    ], { temperature: 0.2, max_tokens: 1400, response_format: { type: "json_object" } });

    const parsed = parseJson(text);
    const rows = (Array.isArray(parsed.competitors) ? parsed.competitors : []) as Array<Record<string, unknown>>;
    const home = normalizeCountry(input.country);
    const checked = await Promise.all(rows.slice(0, 16).map(async (row) => {
      const url = clip(row.url, 500);
      if (!url || !(await domainResolves(/^https?:\/\//i.test(url) ? url : `https://${url}`))) return null;
      const country = normalizeCountry(clip(row.country, 80)) || clip(row.country, 80);
      return {
        name: clip(row.name, 160),
        url,
        note: clip(row.note, 500),
        type: (clip(row.type, 20).toLowerCase() === "indirect" ? "indirect" : "direct") as CompetitorType,
        country,
        basis: "knowledge" as const,
      };
    }));
    const found = checked.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry?.name));
    // Without a known home country there is nothing to be local to.
    if (!home) return { local: [], global: found };
    return {
      local: found.filter((entry) => entry.country === home),
      global: found.filter((entry) => entry.country && entry.country !== home),
    };
  } catch {
    return none;
  }
}

function canUseAi() {
  return aiAllowed();
}

async function synthesise(input: {
  companyName: string;
  website: string | null;
  research: SiteResearch | null;
  websiteFindings: string[];
  activityEvidence: string;
  mentions: Array<{ title: string; url: string; description: string }>;
  localResults: CompetitorSearchResult[];
  globalResults: CompetitorSearchResult[];
  contacts: EnrichedContact[];
  country: string | null;
  listing: { is_public: boolean; exchanges: string[]; ticker: string | null };
  brandFindings: string[];
  domainNotes: string;
  mailNotes: string;
  facts: ExtractedFacts;
}) {
  const fallback = {
    brief: input.research?.description || `${input.companyName} is a company sourced from a pasted prospect list; public detail was limited, so confirm the business description before outreach.`,
    industry: input.facts.industry || "",
    country: input.country || "",
    city: input.facts.city || "",
    employee_range: input.facts.employee_range || "",
    employee_count: input.facts.employee_count || 0,
    founded_year: input.facts.founded_year || 0,
    countries: [] as string[],
    // Domain and mail notes are contact intelligence: true, useful to us, and
    // not a problem the company has. They stay out of what we put to them.
    pain_points: clientSafeClaims([...input.websiteFindings, ...input.brandFindings]).slice(0, 6),
    how_we_help: ["Review the brand and digital experience against the findings above, then propose the smallest change that removes the biggest friction."],
    service_fit: [{ service: "UX/UI Design & Website Development", reason: "The public website is the clearest observable gap." }],
    competitors_local: competitorsFromSearch(input.localResults, { companyName: input.companyName, website: input.website }, 6),
    competitors_global: competitorsFromSearch(input.globalResults, { companyName: input.companyName, website: input.website }, 6),
    outreach_angle: "Lead with the specific website findings rather than a generic pitch.",
    outreach_subject: `A few observations on ${friendlyCompanyName(input.companyName)}`,
    outreach_email: "",
    contact_titles: [] as Array<{ full_name: string; seniority: string }>,
  };
  if (!canUseAi()) return fallback;

  // Business custom in the company's own country, researched once per country
  // and corrected by the team on the outreach training page.
  const countryGuidance = (await outreachGuidanceFor(input.country).catch(() => ({ instruction: "" }))).instruction;
  const budget = evidenceBudget();
  const known = factsForPrompt(input.facts);

  const prompt = [
    `Company: ${input.companyName}`,
    input.website ? `Website: ${input.website}` : "Website: none found",
    input.country ? `Stated location: ${input.country}` : "",
    `Activity evidence: ${input.activityEvidence}`,
    `Website findings: ${input.websiteFindings.join(" ") || "none"}`,
    `Brand consistency between the website and the social accounts: ${input.brandFindings.join(" ") || "not assessed"}`,
    `Domain configuration: ${input.domainNotes || "not assessed"}`,
    `Mail configuration: ${input.mailNotes || "not assessed"}`,
    // Facts already read from the company's own markup and prose. Naming them
    // stops the model being paid to work out what is settled.
    known ? `Already established from the company's own pages, treat as correct and do not contradict: ${known}` : "",
    `Homepage summary: ${clip(input.research?.description || input.research?.title, budget.homepage)}`,
    `Site text sample: ${clip(input.research?.text, budget.siteText)}`,
    `Stock listing signals read from the site: ${input.listing.is_public ? `${input.listing.exchanges.join(", ") || "investor relations pages present"}${input.listing.ticker ? ` ticker ${input.listing.ticker}` : ""}` : "none found"}`,
    `Named people found publicly: ${input.contacts.map((contact) => `${contact.full_name} (${contact.job_title || "title unknown"})`).join("; ") || "none"}`,
    `Public mentions: ${input.mentions.map((entry) => `${entry.title} - ${entry.description}`).join(" | ").slice(0, budget.mentions)}`,
    `Possible local-market competitors from search: ${input.localResults.map((entry) => `[${entry.type}] ${entry.title} (${entry.url}) - ${entry.description}`).join("; ").slice(0, budget.competitorResults)}`,
    `Possible global competitors from search: ${input.globalResults.map((entry) => `[${entry.type}] ${entry.title} (${entry.url}) - ${entry.description}`).join("; ").slice(0, budget.competitorResults)}`,
    `CDS Space services: ${SERVICE_NAMES.join("; ")}`,
  ].filter(Boolean).join("\n");

  try {
    const { text } = await chatComplete([
      {
        role: "system",
        content: [
          "You are a B2B research analyst at CDS Space, a branding, design, and digital product agency.",
          "You summarise ONLY what the supplied evidence supports. Never invent people, emails, revenue, or client names.",
          "If the evidence does not support a field, return an empty string or an empty array for it.",
          VALUE_FIRST_RULE,
          "pain_points is the opportunity list, whatever the field is called. Each entry is a full paragraph of 40 to 90 words, not a headline, and it opens with what this company stands to gain. Then, in as few words as make it credible, the present position the evidence shows and where it was seen. Then what the gain is worth in something the business already measures.",
      "Each opportunity must be specific to this company and traceable to the supplied evidence. Never write a generic marketing statement that would read the same for any company.",
      "Order them by how much the company stands to gain, largest first, and return between three and six of them where the evidence supports it.",
      "Each how_we_help entry pairs with the opportunity at the same position: say concretely what CDS Space would do, what the company would have at the end, and roughly how quickly.",
          "Every service you recommend must be chosen from the supplied CDS Space service list, verbatim.",
          "Competitors must be real, separately named companies supported by the supplied search evidence. Never return the target company, one of its own pages, a subsidiary using the same brand, a news article, jobs or careers page, login or portal, directory, comparison site, social network, or generic page title as a competitor.",
          "A company qualifies as a competitor because it can threaten adoption of the target company's offer, not merely because it appears in the same country or industry. Direct means it sells a substantially similar core product or service to the same customers and use case. Indirect means a different product, service, substitute, or delivery model satisfies the same customer job or reduces the need for the target offer. For example, Pepsi is a direct competitor to Coca-Cola while bottled water is an indirect substitute.",
          "Geography is a separate scope. A local competitor is a company based in the same country as the target company. A global competitor is a company based outside that country. Either scope can contain direct and indirect competitors. Use official company website URLs, keep companies unique across both lists, and return an empty array when evidence is insufficient.",
          "Judge a website by what a visitor experiences: how easily they can find what they came for and complete a task (user flow), the quality and modernity of the interface design, and whether the brand is presented consistently and professionally across pages and channels.",
          "A copyright year or year range in a footer is not evidence that a website is outdated or unmaintained. Never infer the age of a site, or how long since it was updated, from a copyright notice.",
          "Write in plain professional English. Do not use em dashes.",
          "Return only JSON matching: {brief, industry, country, city, countries[], employee_range, employee_count, founded_year, pain_points[], how_we_help[], service_fit[{service, reason}], competitors_local[{name,url,note,type}], competitors_global[{name,url,note,type}], outreach_angle, outreach_subject, outreach_email, contact_titles[{full_name, seniority}]}.",
      "countries lists every country the evidence shows the company operates, is registered, or has an office in, including the head office country. Use full country names. Return an empty array when the evidence names none.",
      "employee_count is a whole number staff estimate and must be 0 unless the evidence states or clearly implies a headcount.",
          "contact_titles classifies only the named people supplied, with seniority one of decision_maker, influencer, operational, unknown.",
          `For the first email, follow this voice and these rules. ${CDS_VOICE} ${MATERIALITY_RULE} ${FIRST_EMAIL_PRINCIPLES}`,
          // How a first approach is properly made where this company sits.
          countryGuidance,
          "outreach_angle is two sentences: what makes this company distinctive and what its website and channels are for, then the single largest opportunity worth leading with, written as what they stand to gain and why it matters to that purpose. It opens a proposal, so it must never begin by saying what the company lacks or how its website falls short.",
          `outreach_email is the body of that first email, written as ${CDS_SENDER.name}, ${CDS_SENDER.title}, in the first person singular. Write the body only, with no greeting line and no sign-off; they are added for you.`,
        ].join(" "),
      },
      { role: "user", content: prompt },
    ], { temperature: 0.35, max_tokens: 1800, response_format: { type: "json_object" } });

    const parsed = parseJson(text);
    return {
      brief: clip(parsed.brief, 2000) || fallback.brief,
      industry: clip(parsed.industry, 120),
      country: clip(parsed.country, 120) || input.country || "",
      city: clip(parsed.city, 120),
      employee_range: clip(parsed.employee_range, 60),
      employee_count: Number(parsed.employee_count) || 0,
      founded_year: Number(parsed.founded_year) || 0,
      countries: list(parsed.countries, 40, 60),
      pain_points: list(parsed.pain_points, 8, 1200).length ? list(parsed.pain_points, 8, 1200) : fallback.pain_points,
      how_we_help: list(parsed.how_we_help, 8, 1200).length ? list(parsed.how_we_help, 8, 1200) : fallback.how_we_help,
      service_fit: objectList<{ service: string; reason: string }>(parsed.service_fit, { service: 120, reason: 500 }, 6)
        .filter((entry) => SERVICE_NAMES.includes(entry.service)),
      competitors_local: objectList<{ name: string; url: string; note: string; type: string }>(parsed.competitors_local, { name: 160, url: 500, note: 500, type: 20 }, 8),
      competitors_global: objectList<{ name: string; url: string; note: string; type: string }>(parsed.competitors_global, { name: 160, url: 500, note: 500, type: 20 }, 8),
      outreach_angle: cleanCopy(clip(parsed.outreach_angle, 1000)) || fallback.outreach_angle,
      outreach_subject: cleanCopy(clip(parsed.outreach_subject, 200)) || fallback.outreach_subject,
      // Our greeting and the CEO's sign-off are added here, so they are always exact.
      outreach_email: clip(parsed.outreach_email, 4000)
        ? composeFirstEmail({ displayName: friendlyCompanyName(input.companyName), body: clip(parsed.outreach_email, 4000) })
        : "",
      contact_titles: objectList<{ full_name: string; seniority: string }>(parsed.contact_titles, { full_name: 160, seniority: 40 }, 20),
    };
  } catch {
    // Research must still produce a usable record when the AI step is unavailable.
    return fallback;
  }
}

const PROFILE_HOSTS: Array<{ host: string; platform: string }> = [
  { host: "linkedin.com", platform: "linkedin" },
  { host: "facebook.com", platform: "facebook" },
  { host: "instagram.com", platform: "instagram" },
  { host: "x.com", platform: "x" },
  { host: "twitter.com", platform: "x" },
  { host: "youtube.com", platform: "youtube" },
  { host: "tiktok.com", platform: "tiktok" },
];

/**
 * Keeps only links that are really accounts, as the account's own address.
 *
 * One entry per platform, the first that resolves, so a page carrying six
 * embedded videos does not produce six YouTube "accounts".
 */
async function normaliseSocialAccounts(links: Array<{ platform: string; url: string }>) {
  const kept: Array<{ platform: string; url: string }> = [];
  for (const link of links.slice(0, 12)) {
    if (kept.some((entry) => entry.platform === link.platform)) continue;
    const account = await resolveSocialAccount(link).catch(() => null);
    if (!account) continue;
    if (kept.some((entry) => entry.url === account)) continue;
    kept.push({ platform: link.platform, url: account });
  }
  return kept.slice(0, 6);
}

const EMAIL_IN_TEXT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

// Placeholder addresses are everywhere: in tutorial snippets, and inside the
// mock screenshots companies put on their own marketing pages. Bolt's site
// publishes "hello@janesbakery.com" in a product mock, which is not a way to
// reach Bolt.
const PLACEHOLDER_DOMAIN = /^(example|test|sample|domain|email|mail|company|yourcompany|yourdomain|acme|mycompany|business|website|site|brand|demo|placeholder)\./;
const FREE_MAIL = /^(gmail|yahoo|hotmail|outlook|live|icloud|aol|protonmail|proton|zoho|yandex|mail|gmx|web)\./;

/**
 * Decides whether an address is plausibly a way to reach this company. It has to
 * sit on the company's own domain, or read like the company's name, or be a free
 * mailbox published on the company's own site, which is how a great many small
 * businesses actually publish contact details.
 */
export function plausibleEmail(
  email: string,
  companyDomain: string | null,
  companyName: string,
  options: { allowFreeMail: boolean },
) {
  const domain = email.split("@")[1]?.toLowerCase() || "";
  if (!domain || PLACEHOLDER_DOMAIN.test(domain)) return false;
  // A mailbox that administers a domain is not a way to reach the business,
  // even when it sits on the business's own domain.
  if (isInfrastructureMailbox(email)) return false;
  if (companyDomain) {
    const base = companyDomain.replace(/^www\./, "");
    if (domain === base || domain.endsWith(`.${base}`)) return true;
  }
  if (FREE_MAIL.test(domain)) return options.allowFreeMail;
  const label = domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  const key = companyName.toLowerCase().replace(/[^a-z0-9]/g, "");
  return label.length > 3 && key.length > 3 && (key.startsWith(label) || label.startsWith(key.slice(0, 8)));
}

/**
 * Last resort for a company with no reachable website. Rather than recording
 * nothing, the open web is searched for the company's social profiles and any
 * publicly published address, so there is still a way to reach it.
 */
async function resolveOnlinePresence(companyName: string, country: string | null, companyDomain: string | null) {
  const scope = `"${companyName}" ${country || ""}`.trim();
  const [profiles, contact] = await Promise.all([
    searchOpenWeb(`${scope} linkedin OR facebook OR instagram`, 12, { includeSocial: true }),
    searchOpenWeb(`${scope} contact email`, 8),
  ]);

  const socials: Array<{ platform: string; url: string }> = [];
  for (const result of profiles) {
    if (isExcludedDomain(result.url)) continue;
    const match = PROFILE_HOSTS.find((entry) => result.domain === entry.host || result.domain.endsWith(`.${entry.host}`));
    // Only keep a profile whose title actually mentions the company, so a
    // search that drifted onto a similarly named account is discarded.
    const named = result.title.toLowerCase().includes(companyName.toLowerCase().split(" ")[0]);
    if (match && named && !socials.some((entry) => entry.platform === match.platform)) {
      socials.push({ platform: match.platform, url: result.url });
    }
  }

  const emails: Array<{ email: string; source_url: string; kind: string }> = [];
  for (const result of [...contact, ...profiles]) {
    for (const found of `${result.title} ${result.description}`.match(EMAIL_IN_TEXT) || []) {
      const email = found.toLowerCase();
      if (/\.(png|jpe?g|gif|webp)$/i.test(email) || emails.some((entry) => entry.email === email)) continue;
      // A search snippet is weak evidence, so a free mailbox is not accepted here.
      if (!plausibleEmail(email, companyDomain, companyName, { allowFreeMail: false })) continue;
      emails.push({ email, source_url: result.url, kind: GENERIC_MAILBOX.test(email) ? "general" : "personal" });
    }
  }

  return { socials: socials.slice(0, 6), emails: emails.slice(0, 6), searched: profiles.length + contact.length > 0 };
}

// Words that carry no identity. "Bank" matching inside "urbankitchengroup" is
// how "Monzo Bank" ends up pointing at a catering company.
const GENERIC_TOKEN = /^(the|and|for|ltd|inc|llc|plc|corp|group|limited|company|technology|technologies|holdings|international|global|services|solutions|bank|banking|capital|partners|ventures|digital|media|studio|studios|agency|consulting|systems|labs|works|industries|enterprises|trading|logistics|foods|energy|health|care|store|shop)$/;

/**
 * Significant words of a company name, with legal forms and filler dropped, used
 * to decide whether a search result is really about this company.
 */
export function nameTokens(companyName: string) {
  return companyName
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2 && !GENERIC_TOKEN.test(token));
}

/**
 * Rejects a search result whose domain has nothing to do with the company. A
 * search for "Xendit" returns xvideos.com among the results, and without this
 * check that becomes the company's recorded website.
 */
export function domainLooksLikeCompany(domain: string, companyName: string) {
  const label = domain.replace(/^www\./, "").split(".")[0].replace(/[^a-z0-9]/g, "");
  if (!label) return false;
  const tokens = nameTokens(companyName);
  const key = tokens.join("");
  if (!key) return false;
  if (label === key) return true;
  // A short or numeric fragment is not distinctive enough: "007 Autohaus" must
  // not resolve to 007.com on the strength of three characters.
  if (label.length >= 4 && (key.startsWith(label) || label.startsWith(key))) return true;
  // Only the leading distinctive word counts. Matching any word lets a generic
  // one hit by accident somewhere inside an unrelated domain.
  const lead = tokens[0];
  return Boolean(lead && lead.length >= 4 && label.includes(lead));
}

export const EXCLUDED_RESULT_HOSTS = /wikipedia|linkedin|facebook|crunchbase|bloomberg|yelp|indeed|glassdoor|zoominfo|dnb\.com|pitchbook|owler|tracxn|reuters|forbes/i;

/** Finds the official website for a company that was pasted in without one. */
async function resolveWebsite(companyName: string, country: string | null) {
  const results = await searchOpenWeb(`"${companyName}" ${country || ""} official website`.trim(), 8);
  const candidate = results.find((result) =>
    !isSocialHost(result.domain)
    && !EXCLUDED_RESULT_HOSTS.test(result.domain)
    && !isExcludedDomain(result.domain)
    && domainLooksLikeCompany(result.domain, companyName));
  return candidate ? { website: `https://${candidate.domain}`, domain: candidate.domain, source: candidate.url } : null;
}

/**
 * Full public-source research pass for one company: confirm it is still trading,
 * grade the website, collect socials, emails, and decision makers, classify
 * local and global competitors as direct or indirect, and produce an
 * outreach-ready record.
 */
export async function enrichCompany(input: {
  company_name: string;
  domain: string | null;
  website: string | null;
  country: string | null;
  industry: string | null;
}): Promise<EnrichedCompany> {
  const sources: string[] = [];
  let website = input.website;
  let domain = input.domain;

  if (!website) {
    const resolved = await resolveWebsite(input.company_name, input.country);
    if (resolved) {
      website = resolved.website;
      domain = resolved.domain;
      sources.push(resolved.source);
    }
  }

  let research: SiteResearch | null = null;
  let html = "";
  let reachable = false;
  /**
   * The site answered, but refused us.
   *
   * Cloudflare, Akamai and similar return 403, 429 or 503 to anything that is
   * not a browser. That is a live, healthy website defending itself, and
   * calling it broken is a false finding we would put in front of a client:
   * upwork.com answers 403 to every automated request and was being listed as
   * a broken website.
   */
  let blocked = false;
  const searchResolved = !input.website;
  if (website) {
    try {
      research = await researchPublicSite(website, true);
      reachable = true;
      sources.push(...research.sources);
      domain = domain || research.domain;
    } catch (error) {
      reachable = false;
      // A refusal carries a status code; a dead site does not answer at all.
      const message = error instanceof Error ? error.message : "";
      blocked = /\b(401|403|405|406|409|418|429|451|503)\b/.test(message);
    }
    if (reachable) {
      try {
        html = (await fetchPublicPage(website)).html;
      } catch {
        html = "";
      }
      // A site we found by search has to mention the company somewhere before it
      // is treated as theirs. Wrong-company research is worse than none.
      if (searchResolved && research) {
        const haystack = `${research.title} ${research.description} ${research.text}`.toLowerCase();
        const lead = nameTokens(input.company_name)[0];
        // Word boundaries matter here for the same reason they do above.
        const mentioned = lead ? new RegExp(`\\b${lead.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(haystack) : true;
        if (!mentioned) {
          research = null;
          html = "";
          reachable = false;
          website = null;
          domain = input.domain;
        }
      }
    }
  }

  /**
   * One failed request is not proof a site is down.
   *
   * A timeout, a dropped connection or a slow first byte used to be recorded
   * as "broken website" and put in front of the client as a fault: kuka.com
   * loads in two seconds and was listed as broken. Before that verdict, both
   * the bare and the www address are checked, and the read is tried again on
   * whichever one serves a page. A site that answers there but still cannot be
   * read is "not assessed", never "broken": only a site that nothing answers
   * for is called broken.
   */
  let unreadable = false;
  let earlyVariants: DomainVariant[] | null = null;
  if (website && !reachable && !blocked && domain && !searchResolved) {
    earlyVariants = await checkDomainVariants(domain).catch(() => [] as DomainVariant[]);
    const serving = earlyVariants.find((variant) => variant.status !== null && variant.status >= 200 && variant.status < 300);
    const anyAnswer = earlyVariants.some((variant) => variant.status !== null);
    for (const retryUrl of Array.from(new Set([serving?.url, website].filter((value): value is string => Boolean(value))))) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      try {
        research = await researchPublicSite(retryUrl, true);
        reachable = true;
        sources.push(...research.sources);
        html = await fetchPublicPage(retryUrl).then((page) => page.html).catch(() => "");
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/\b(401|403|405|406|409|418|429|451|503)\b/.test(message)) blocked = true;
      }
    }
    // It answered, so it is up; we just could not read it this time.
    if (!reachable && (serving || anyAnswer)) unreadable = true;
  }

  const searchName = `"${input.company_name}"`;
  const market = [input.country, input.industry].filter(Boolean).join(" ");
  const siteExclusion = domain ? `-site:${normalizeDomain(domain)}` : "";
  const [mentions, localDirect, localIndirect, globalDirect, globalIndirect] = await Promise.all([
    searchOpenWeb(`${searchName} ${new Date().getFullYear()} news`, 8),
    searchOpenWeb(`${searchName} direct competitors serving ${market} same products services customers ${siteExclusion}`.trim(), 10),
    searchOpenWeb(`${searchName} indirect competitor substitute businesses serving ${market} same customer need ${siteExclusion}`.trim(), 10),
    searchOpenWeb(`${searchName} global direct competitors same products services ${input.industry || ""} ${siteExclusion}`.trim(), 10),
    searchOpenWeb(`${searchName} global indirect competitors substitute companies same customer need ${input.industry || ""} ${siteExclusion}`.trim(), 10),
  ]);
  const withType = (type: CompetitorType) => (entry: { title: string; url: string; description: string; domain: string }): CompetitorSearchResult => ({ ...entry, type });
  const localResults = [...localDirect.map(withType("direct")), ...localIndirect.map(withType("indirect"))];
  const globalResults = [...globalDirect.map(withType("direct")), ...globalIndirect.map(withType("indirect"))];
  sources.push(...mentions.slice(0, 5).map((entry) => entry.url));

  const websiteAssessment = website && reachable
    ? assessWebsite(html, research)
    : {
        // A site that turned us away is recorded as unknown, not broken. We
        // learned nothing about it, which is different from finding it dead,
        // and only one of those is safe to tell a client.
        status: (website ? (blocked || unreadable ? "unknown" : "broken") : "missing") as WebsiteStatus,
        score: website ? (blocked || unreadable ? 0 : 15) : 0,
        signals: { ...EMPTY_WEBSITE_SIGNALS },
        findings: [website
          ? (blocked
            ? "The website refused automated checks, which is normal for a protected site. It was not assessed, and nothing here should be read as a fault."
            : unreadable
              ? "The website answers, but our check could not read it this time. It was not assessed, and nothing here should be read as a fault."
              : "The website did not return a usable page when checked twice, on both its bare and www address, so customers may be hitting the same failure.")
          : "No public website could be found for this company."],
      };

  // The bare host and the www host are checked separately, and the domain's own
  // DNS is read for contact routes, whether or not the site itself loaded.
  const [domainVariants, dnsContacts] = domain
    ? await Promise.all([earlyVariants ? Promise.resolve(earlyVariants) : checkDomainVariants(domain), traceDomainContacts(domain)])
    : [[] as DomainVariant[], [] as DnsContact[]];

  const activity = assessActivity({ reachable, blocked, html, mentions });

  // A ticker printed on the company's own site is far stronger evidence of a
  // listing than any model guess, so it is read from the markup first.
  const listing = detectListing(`${html} ${research?.text || ""} ${mentions.map((entry) => `${entry.title} ${entry.description}`).join(" ")}`);

  // An address on the company's own site is good evidence, so a free mailbox is
  // accepted here, but a placeholder from a mock screenshot still is not.
  const publicEmails = (research?.emails || [])
    .filter((entry) => plausibleEmail(entry.email, domain, input.company_name, { allowFreeMail: true }))
    .map((entry) => ({
      email: entry.email,
      source_url: entry.source_url,
      kind: GENERIC_MAILBOX.test(entry.email) ? "general" : "personal",
    }));

  let socialLinks = (research?.socialLinks || []).filter((entry) => !isExcludedDomain(entry.url));

  // Most registry rows arrive with no website at all. When the site could not be
  // found or could not be read, and nothing else turned up a way to reach the
  // company, fall back to searching the open web for its profiles and address.
  let presenceSearched = false;
  if (!socialLinks.length || !publicEmails.length) {
    const presence = await resolveOnlinePresence(input.company_name, input.country, domain);
    presenceSearched = presence.searched;
    if (!socialLinks.length) socialLinks = presence.socials;
    for (const entry of presence.emails) {
      if (!publicEmails.some((existing) => existing.email === entry.email)) publicEmails.push(entry);
    }
  }

  // A site embeds its own videos and posts, and those links look like social
  // accounts to a scraper. Each one is turned into the account that published
  // it where the platform will say so, and dropped where it will not, because
  // an embedded video recorded as a company's YouTube account is what made the
  // brand check report a channel with no picture when it plainly has one.
  socialLinks = await normaliseSocialAccounts(socialLinks);

  let contacts: EnrichedContact[] = (research?.people || []).map((person) => {
    const emailMatch = publicEmails.find((entry) => {
      const local = entry.email.split("@")[0].toLowerCase().replace(/[^a-z]/g, "");
      const parts = person.name.toLowerCase().split(/\s+/).filter(Boolean);
      return parts.length > 1 && parts.every((part) => local.includes(part.slice(0, 4)));
    });
    return {
      full_name: person.name,
      job_title: person.job_title || null,
      seniority: seniorityFor(person.job_title || ""),
      email: person.email || emailMatch?.email || null,
      email_confidence: (person.email || emailMatch) ? "verified_public" : "unknown",
      phone: null,
      linkedin_url: socialLinks.find((entry) => entry.platform === "linkedin")?.url || null,
      source_url: person.source_url,
    } as EnrichedContact;
  });

  // Brand consistency between the site and each social account.
  const brandConsistency = await assessBrandConsistency({
    companyName: input.company_name,
    siteHtml: html,
    siteUrl: website || "",
    socials: socialLinks,
    searchedForAccounts: presenceSearched,
  }).catch(() => [] as BrandFinding[]);

  const variantFinding = domainVariantFinding(domainVariants);
  if (variantFinding) websiteAssessment.findings.push(variantFinding);
  for (const finding of brandConsistency) {
    if (finding.status === "differs" || finding.status === "missing") websiteAssessment.findings.push(`${finding.area}: ${finding.detail}`);
  }

  const mailWorks = !dnsContacts.some((entry) => entry.kind === "no_mail");
  for (const entry of dnsContacts) {
    if ((entry.kind === "soa_admin" || entry.kind === "txt_email") && !publicEmails.some((existing) => existing.email === entry.value)) {
      publicEmails.push({ email: entry.value, source_url: `dns:${domain}`, kind: "dns" });
    }
  }

  // Read for free from the company's own markup and prose before anything is
  // asked of a model. These are statements of fact, not judgements.
  const facts = extractFacts({ html, text: research?.text, description: research?.description });

  const synthesis = await synthesise({
    companyName: input.company_name,
    website,
    research,
    websiteFindings: websiteAssessment.findings,
    activityEvidence: activity.evidence,
    mentions,
    localResults,
    globalResults,
    contacts,
    country: input.country,
    listing,
    brandFindings: brandConsistency.filter((entry) => entry.status === "differs" || entry.status === "missing").map((entry) => `${entry.area}: ${entry.detail}`),
    domainNotes: variantFinding || domainVariants.map((entry) => `${entry.host} ${entry.note}`).join("; "),
    mailNotes: dnsContacts.map((entry) => entry.detail).join(" "),
    facts,
  });

  // The model may read a title the page markup did not label clearly; it can only
  // reclassify people we already found, never add new ones.
  if (synthesis.contact_titles.length) {
    contacts = contacts.map((contact) => {
      const match = synthesis.contact_titles.find((entry) => entry.full_name.toLowerCase() === contact.full_name.toLowerCase());
      const seniority = match?.seniority as EnrichedContact["seniority"] | undefined;
      return seniority && ["decision_maker", "influencer", "operational", "unknown"].includes(seniority)
        ? { ...contact, seniority }
        : contact;
    });
  }

  // A general mailbox is still a route to a decision maker when no named contact exists.
  if (!contacts.some((contact) => contact.email) && publicEmails.length) {
    const general = publicEmails[0];
    contacts.push({
      full_name: "General enquiries",
      job_title: "Published company mailbox",
      seniority: "unknown",
      email: general.email,
      email_confidence: "verified_public",
      phone: null,
      linkedin_url: null,
      source_url: general.source_url,
    });
  }

  // Say plainly what the search did and did not turn up, so the record never
  // implies a company has no presence when we simply could not find one.
  if (!website && presenceSearched) {
    websiteAssessment.findings.push(socialLinks.length
      ? `No website was found, but the company is reachable through ${socialLinks.map((entry) => entry.platform).join(", ")}. Building a site is the obvious first gap.`
      : "No website and no social profiles could be found through an open web search, so this company has no confirmed online presence.");
  }

  const dealScore = scoreDeal({
    website: { status: websiteAssessment.status, score: websiteAssessment.score },
    activity: activity.status,
    contacts,
    socials: socialLinks.length,
    emails: publicEmails.length,
  });

  // A figure the company published about itself beats a figure a model
  // inferred, so the freely read fact wins wherever there is one.
  const modelFoundedYear = synthesis.founded_year > 1700 && synthesis.founded_year <= new Date().getFullYear() ? synthesis.founded_year : null;
  const foundedYear = facts.founded_year ?? modelFoundedYear;
  const modelEmployeeCount = synthesis.employee_count > 0 && synthesis.employee_count < 5_000_000 ? synthesis.employee_count : null;
  const employeeCount = facts.employee_count ?? modelEmployeeCount;
  // The head office country leads, then every other country the evidence named.
  const countries = Array.from(new Set([
    normalizeCountry(synthesis.country || input.country),
    ...synthesis.countries.map((entry) => normalizeCountry(entry)),
  ].filter(Boolean) as string[]));

  const competitorTarget = { companyName: input.company_name, domain, website };
  // Search-backed competitors lead. Competitors identified from what the
  // company does fill the rest, so a scope is not left empty just because no
  // search result happened to list them.
  //
  // That second call used to run for every company and then have its answer
  // thrown away whenever the synthesis had already named competitors, so it is
  // now made only when the free evidence genuinely came up short.
  const competitorsAlreadyNamed = synthesis.competitors_local.length + synthesis.competitors_global.length;
  const knowledge = shouldAskModelForCompetitors(competitorsAlreadyNamed)
    ? await competitorsFromKnowledge({
      companyName: input.company_name,
      website,
      country: normalizeCountry(synthesis.country || input.country) || "",
      industry: synthesis.industry || input.industry || "",
      brief: synthesis.brief || "",
      services: [research?.title || "", research?.description || ""].filter(Boolean),
    })
    : { local: [], global: [] };
  // Raw search hits are only a last resort: with no AI reading of the evidence
  // they match on words, not markets (an advanced-materials maker was handed
  // Vietnamese medical suppliers), and they carry no country to sort by.
  const knowledgeFound = knowledge.local.length + knowledge.global.length > 0;
  const searchedLocal = (synthesis.competitors_local.length ? synthesis.competitors_local : knowledgeFound ? [] : competitorsFromSearch(localResults, competitorTarget))
    .map((entry) => ({ basis: "search", ...entry }));
  const searchedGlobal = (synthesis.competitors_global.length ? synthesis.competitors_global : knowledgeFound ? [] : competitorsFromSearch(globalResults, competitorTarget))
    .map((entry) => ({ basis: "search", ...entry }));
  const competitorsLocal = sanitizeCompetitors([...searchedLocal, ...knowledge.local], competitorTarget, "direct");
  const competitorsGlobal = sanitizeCompetitors(
    [...searchedGlobal, ...knowledge.global],
    competitorTarget,
    "direct",
    8,
    competitorsLocal.map(competitorIdentity),
  );

  return {
    company_name: input.company_name,
    domain: domain ? normalizeDomain(domain) : null,
    website: website || null,
    country: synthesis.country || input.country || null,
    city: facts.city || synthesis.city || null,
    industry: synthesis.industry || input.industry || null,
    employee_range: (employeeCount ? bandForCount(employeeCount) : null) || synthesis.employee_range || null,
    employee_count: employeeCount,
    size_band: sizeBandFor(employeeCount),
    is_public: listing.is_public ? true : null,
    stock_exchanges: listing.exchanges,
    ticker: listing.ticker,
    is_startup: looksLikeStartup({ founded_year: foundedYear, employee_count: employeeCount, is_public: listing.is_public }),
    countries: countries,
    founded_year: foundedYear,
    activity_status: activity.status,
    activity_evidence: activity.evidence,
    website_status: websiteAssessment.status,
    website_score: websiteAssessment.score,
    website_findings: websiteAssessment.findings,
    issues: detectProspectIssues({
      websiteStatus: websiteAssessment.status,
      websiteScore: websiteAssessment.score,
      reachable,
      signals: websiteAssessment.signals,
      brandFindings: brandConsistency,
      socialCount: socialLinks.length,
    }),
    brand_consistency: brandConsistency,
    domain_variants: domainVariants,
    dns_contacts: dnsContacts,
    suggested_mailboxes: domain ? likelyMailboxes(domain, mailWorks) : [],
    socials: socialLinks,
    emails: publicEmails,
    phones: [],
    brief: synthesis.brief,
    pain_points: synthesis.pain_points,
    how_we_help: synthesis.how_we_help,
    service_fit: synthesis.service_fit,
    competitors_local: competitorsLocal,
    competitors_global: competitorsGlobal,
    outreach_angle: synthesis.outreach_angle,
    outreach_subject: synthesis.outreach_subject,
    outreach_email: synthesis.outreach_email,
    deal_score: dealScore,
    priority: dealScore >= 70 ? "high" : dealScore >= 45 ? "medium" : "low",
    sources: Array.from(new Set([
      ...sources,
      ...socialLinks.map((entry) => entry.url),
      ...competitorsLocal.map((entry) => entry.url),
      ...competitorsGlobal.map((entry) => entry.url),
    ])).slice(0, 30),
    contacts: contacts.slice(0, 25),
  };
}
