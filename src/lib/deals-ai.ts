import "server-only";

import { chatComplete } from "@/lib/ai/openai";
import { PROPOSAL_EMAIL_RULE, PROPOSAL_VOICE, WRITING_MODEL, cleanCopy, cleanDeep } from "@/lib/ai/cds-voice";
import { captureSiteVisuals, type SiteVisuals } from "@/lib/prospect-browser";
import type { BrandFinding } from "@/lib/prospect-brand";
import type { SiteResearch, WebSearchResult } from "@/lib/sales-growth-research";
import { emptyDeck, normalizeDeck, type ProposalDeck } from "@/lib/proposal-deck";

export interface DealProposalContent {
  executive_summary: string;
  current_state: string;
  opportunity: string;
  proposed_approach: string;
  deliverables: string[];
  market_metrics: Array<{ label: string; value: string; context: string; source_url: string }>;
  expected_impact: string[];
  timeline: string;
  next_step: string;
}

export interface DealAuditContent {
  summary: string;
  scores: Array<{ area: string; score: number; explanation: string }>;
  findings: Array<{ title: string; severity: "high" | "medium" | "low"; evidence: string; source_url: string }>;
  recommendations: Array<{ priority: number; title: string; action: string; expected_outcome: string }>;
  future_state: string;
  metrics: Array<{ label: string; value: number; maximum: number }>;
  /** One entry per place the brand is met, so nothing is judged on the homepage alone. */
  touchpoints: DealAuditTouchpoint[];
  /** What the company is and what its public presence has to do, judged before anything else. */
  context?: string;
  /** The audit in one plain sentence. */
  verdict?: string;
  /** Whether the site was actually looked at, and what the screenshots and measurements showed. */
  visual_review?: { checked: boolean; notes: string; signals?: SiteVisuals["signals"] | null };
}

/** The model that audits. It reads screenshots, so it must be vision-capable. */
const AUDIT_MODEL = process.env.OPENAI_AUDIT_MODEL || WRITING_MODEL;

/**
 * Measured facts set ceilings no reading can talk its way past. A homepage
 * that does not adapt to a phone cannot have a strong website score in 2026,
 * however the copy reads.
 */
function measuredCaps(signals: SiteVisuals["signals"] | null | undefined) {
  if (!signals) return [] as Array<{ match: RegExp; max: number; reason: string }>;
  const caps: Array<{ match: RegExp; max: number; reason: string }> = [];
  if (!signals.hasViewportMeta || signals.mobileOverflows) {
    caps.push({ match: /website|experience|digital|mobile|conversion/i, max: 40, reason: "The homepage does not adapt to a phone screen, so most visitors see a shrunken desktop page." });
  }
  if (signals.stylesheets === 0 && signals.usesDefaultBrowserFont) {
    caps.push({ match: /website|experience|digital|identity|visual|design/i, max: 35, reason: "The homepage has no stylesheet and uses the browser's default font, so there is no designed interface." });
  }
  return caps;
}

export type DealAuditTouchpoint = {
  key: string;
  label: string;
  state: "strong" | "adequate" | "weak" | "missing" | "unknown";
  observation: string;
  fix: string;
  evidence: string[];
};

/**
 * Everywhere a brand is met before anyone speaks to it. The audit answers for
 * each one, so a report cannot be strong on the homepage and silent everywhere
 * else. Kept here so the report, the PDF and the public page agree on the list.
 */
import type { SocialSweep } from "@/lib/deal-audit-social";
import { socialObservationFrom, socialScoreFrom } from "@/lib/deal-audit-social";

export const AUDIT_TOUCHPOINTS: Array<{ key: string; label: string; asks: string }> = [
  { key: "identity", label: "Visual identity", asks: "Logo use, colour, typography, imagery, and whether they hold together." },
  { key: "messaging", label: "Messaging", asks: "The promise on the homepage, who it is for, and how quickly it lands." },
  { key: "website", label: "Website experience", asks: "Structure, navigation, speed signals, mobile handling, and the path to an enquiry." },
  { key: "content", label: "Content and proof", asks: "Case studies, testimonials, and whether claims are evidenced." },
  { key: "social", label: "Social presence", asks: "Which channels exist, whether they are current, and whether they look like the same brand." },
  { key: "search", label: "Search and AI discovery", asks: "Titles, descriptions, structured data, and how the brand reads to a search or AI answer." },
  { key: "conversion", label: "Enquiry and conversion", asks: "Contact routes, forms, response promises, and friction before a first conversation." },
  { key: "consistency", label: "Cross-channel consistency", asks: "Whether the website, social and search results describe one recognisable business." },
];

function cleanArray(value: unknown, max = 10) {
  return Array.isArray(value)
    ? value.map((entry) => String(entry || "").trim()).filter(Boolean).slice(0, max)
    : [];
}

function objectFrom(text: string) {
  const cleaned = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("AI returned an invalid object.");
  return parsed as Record<string, unknown>;
}

function score(value: unknown, fallback = 60) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || fallback)));
}

function canUseAi() {
  return Boolean(process.env.OPENAI_API_KEY);
}

/**
 * Whether this engagement is actually about building or reworking a website.
 *
 * The prompts are told not to drift into a website overhaul unless the brief
 * really is one, so the additions below have to be gated on the same test.
 * Offering accessibility controls on an identity project is the same drift,
 * wearing a different hat.
 */
function isWebEngagement(focusArea: string): boolean {
  return /\b(website|web\s?app|webapp|web platform|site)\b/i.test(focusArea)
    && /\b(redesign|re-?design|rebuild|revamp|upgrade|overhaul|new site|build|development|modernis|moderniz)\w*/i.test(focusArea);
}

/**
 * What a website engagement should offer beyond the pages themselves.
 *
 * Three things, and all three are offered rather than assumed, because each
 * carries real cost and not every client wants them. They are written as
 * what the client gains rather than what their current site lacks, which is
 * the house rule for every proposal.
 *
 * Accessibility is first and is not optional in the same way as the others:
 * it widens who can buy, and in several of the markets we sell into it is
 * also the law. The chat and the agents are genuine options, and saying so
 * is what keeps the price legible.
 */
const WEB_ENGAGEMENT_ADDITIONS = [
  "This engagement is a website build or rework, so the scope includes three things beyond the pages, each written as a gain rather than as a fault in what they have.",
  "First, advanced accessibility controls: adjustable text size and spacing, high contrast and dark modes, reduced motion, keyboard-only navigation, screen reader structure, and visible focus. Say what it is worth in plain terms, that it widens who can use and buy from the site and that it is a legal requirement in several of the markets they sell into, and never imply their current site excludes people.",
  "Second, an AI chat assistant as an option: answering the questions their customers actually ask, around the clock, trained on their own services and prices, handing over to a person when it should. Offer it, price it separately, and say plainly when a business is too small to need it.",
  "Third, and only where the work genuinely suits it, agentic features: parts of the site that carry out a task rather than displaying a page, such as taking a booking end to end, preparing a quotation, or chasing an abandoned order. Say that these can run on their own or with a person approving each step before it happens, and that the choice is theirs and reversible. Never present this as standard, and leave it out entirely where the client would not use it.",
  "Keep all three in proportion. The website is the engagement; these are what make it worth more than the one it replaces.",
].join(" ");

export async function buildDealProposalContent(input: {
  brandName: string;
  focusArea: string;
  /** What our team wants to recommend, written by the person raising this proposal. */
  recommendations?: string;
  targetUrl: string;
  socialUrl: string;
  research: SiteResearch | null;
  marketSources: WebSearchResult[];
}): Promise<DealProposalContent> {
  const cleanedFocus = input.focusArea.replace(/\s+/g, " ").trim();
  const projectFocus = cleanedFocus.match(/^[^.!?]+[.!?]?/)?.[0]?.slice(0, 240).replace(/[.!?]+$/, "") || "the agreed project";
  const observed = input.research?.description || input.research?.title || `${input.brandName} has an opportunity to clarify how its value is communicated.`;
  const fallback: DealProposalContent = {
    executive_summary: `CDS Space proposes a focused engagement for ${input.brandName}: ${projectFocus}. The work will be shaped around the purpose of this project, the people it must serve, and the practical result the team needs to achieve.`,
    current_state: `${observed} The first step is to validate the underlying need, the intended audience, and the constraints around this specific project before defining what should be delivered.`,
    opportunity: `Turn ${projectFocus} into a clear, usable initiative that supports ${input.brandName}'s immediate priorities and creates lasting value beyond the initial delivery.`,
    proposed_approach: "Align on the project objective and success criteria, translate them into a fit-for-purpose scope, deliver the agreed outputs, and leave the team with the guidance needed to use and sustain the work.",
    deliverables: ["Project discovery and success criteria", `A defined direction for ${projectFocus}`, "The agreed project outputs", "Implementation and adoption guidance", "Handover and next-step roadmap"],
    market_metrics: [],
    expected_impact: ["Clearer communication of the business offer", "More consistent visual execution across priority touchpoints", "A stronger foundation for future campaigns and sales conversations"],
    timeline: "The detailed delivery schedule will be confirmed after scope validation and access to the required brand materials.",
    next_step: "Schedule a focused working session to validate the opportunity, agree the priority deliverables, and confirm the project scope.",
  };
  if (!canUseAi()) return fallback;

  const system = [
    "You are the senior proposal strategist for CDS Space Branding Agency.",
    PROPOSAL_VOICE,
    // The research reaches this prompt as evidence, and evidence of a gap
    // reads as an accusation unless it is turned round. The proposal argues
    // the gain; current_state says where they stand today and stops there.
    "The supplied focus_area and research may describe shortcomings. Do not repeat them as shortcomings. Convert each one into the opportunity it represents and argue the proposal from what the client stands to gain.",
    "current_state is one neutral paragraph on where the brand stands today and what it is positioned to do next. It is not an audit and it never lists faults.",
    "opportunity, expected_impact and the deliverables carry the weight of the proposal: what becomes possible, what it is worth in terms the client already measures, and how soon it is reasonable to expect it.",
    "Return strict JSON with client_essence, executive_summary, current_state, opportunity, proposed_approach, deliverables[], market_metrics[], expected_impact[], timeline, next_step.",
    "client_essence comes first: two or three sentences on what this client stands for, who it serves, and what this engagement must protect or advance. Every other section must follow from it. It is never shown to the client.",
    "Each market_metrics item must contain label, value, context, source_url. Include a metric only when the supplied source snippet explicitly supports the exact number. Otherwise omit it.",
    "Use only the supplied public evidence. Never invent market size, growth rates, customers, results, awards, budgets, or relationships.",
    "Expected impact must be framed as a reasonable outcome, not a guarantee. State uncertainty where evidence is incomplete.",
    "Write a detailed but editable professional proposal with clear commercial reasoning and no hype.",
    input.recommendations?.trim()
      ? [
          "our_recommendations carries what the CDS Space team wants to recommend to this client, written by the person raising the proposal. They have usually spoken to the client; treat it as evidence of equal standing with the research, not as a suggestion to consider.",
          "Every recommendation must be argued somewhere in the proposal: in the approach, in the deliverables, or in the opportunity it opens.",
          "Where a recommendation says the same thing as something the research found, merge the two into one item that makes the point once, in the clearest language of the two. Never state the same recommendation twice in different words.",
          "Where a recommendation goes beyond the research, include it as ours and keep it modest: describe what it is and what it achieves, and never invent a result, a figure or a timeline for it.",
          "Where a recommendation contradicts the evidence, follow the evidence and leave the recommendation out rather than arguing both.",
        ].join(" ")
      : "",

    "The focus_area is the primary source of truth for what the engagement actually is. Describe that project, its audience, deliverables, adoption, and business purpose.",
    "Do not default to a website overhaul, redesign, SEO, navigation, site performance, or digital transformation unless the focus_area or evidence makes that work central to the requested engagement.",
    isWebEngagement(input.focusArea || "") ? WEB_ENGAGEMENT_ADDITIONS : "",
    "Prefer precise project language such as programme, campaign, identity system, product, communications initiative, operational system, or research engagement when that is what the evidence supports.",
    // When research confirmed the site runs on PHP, the rebuild is a real,
    // separately priced piece of work. It is the one item a client can verify
    // for themselves, so it has to appear as its own deliverable rather than
    // being folded into a general redesign.
    /\bPHP\b/.test(input.focusArea)
      ? [
          "The focus_area records that the client's website runs on PHP. Carry that through: say so in current_state, and give it its own deliverable covering the immediate update and, as an option rather than a requirement, a rebuild on NestJS, a modern strongly typed server framework.",
          "Be careful with the tone. PHP is a capable, widely used language and the client chose it or paid someone who did, so never call it insecure, outdated or a mistake, and never criticise whoever built or maintains the site. The recent advisory affected every version of PHP including current ones, so there is nothing for the client to feel caught out by.",
          "Put the free, immediate recommendation first: apply the published fix. Present the rebuild second, as a way to carry less of this upkeep, not as the remedy for a danger they are in.",
          "Say that the existing design, content and web addresses carry over, because this is the engine underneath rather than the brand on top.",
        ].join(" ")
      : "",
  ].filter(Boolean).join("\n");
  const evidence = {
    brand_name: input.brandName,
    focus_area: input.focusArea,
    our_recommendations: input.recommendations?.trim() || undefined,
    target_url: input.targetUrl,
    social_url: input.socialUrl,
    website: input.research ? {
      title: input.research.title,
      description: input.research.description,
      text: input.research.text.slice(0, 14_000),
      sources: input.research.sources,
      signals: input.research.brandSignals,
      technical_metrics: input.research.technicalMetrics,
    } : null,
    market_sources: input.marketSources.map((source) => ({ title: source.title, url: source.url, description: source.description })),
  };
  try {
    const { text } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence).slice(0, 28_000) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.3, max_tokens: 2600 },
    );
    const data = cleanDeep(objectFrom(text));
    const rawMetrics = Array.isArray(data.market_metrics) ? data.market_metrics : [];
    const sourceUrls = new Set(input.marketSources.map((source) => source.url));
    const marketMetrics = rawMetrics.flatMap((entry) => {
      const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
      const sourceUrl = String(item.source_url || "").trim();
      const label = String(item.label || "").trim();
      const value = String(item.value || "").trim();
      if (!label || !value || !sourceUrls.has(sourceUrl)) return [];
      return [{ label, value, context: String(item.context || "").trim(), source_url: sourceUrl }];
    }).slice(0, 6);
    return {
      executive_summary: String(data.executive_summary || fallback.executive_summary).trim(),
      current_state: String(data.current_state || fallback.current_state).trim(),
      opportunity: String(data.opportunity || fallback.opportunity).trim(),
      proposed_approach: String(data.proposed_approach || fallback.proposed_approach).trim(),
      deliverables: cleanArray(data.deliverables, 10).length ? cleanArray(data.deliverables, 10) : fallback.deliverables,
      market_metrics: marketMetrics,
      expected_impact: cleanArray(data.expected_impact, 8).length ? cleanArray(data.expected_impact, 8) : fallback.expected_impact,
      timeline: String(data.timeline || fallback.timeline).trim(),
      next_step: String(data.next_step || fallback.next_step).trim(),
    };
  } catch {
    return fallback;
  }
}

export async function buildDealBrandAudit(input: {
  brandName: string;
  targetUrl: string;
  socialUrl: string;
  research: SiteResearch;
  /** Extra channels found by prospect research, so social is judged on evidence. */
  socials?: Array<{ platform: string; url: string }>;
  /** Website-to-social identity findings, including verified logo variants. */
  brandConsistency?: BrandFinding[];
  /** Every platform checked and what was found, so absence is evidenced. */
  socialSweep?: SocialSweep | null;
  /** What the team asked to be reconsidered on a refine, plus the audit it is refining. */
  refineNote?: string;
  previous?: DealAuditContent | null;
}): Promise<DealAuditContent> {
  const technical = input.research.technicalMetrics;
  const messagingScore = technical.meta_description_length >= 70 && technical.meta_description_length <= 170 ? 72 : 52;
  const experienceScore = technical.heading_count > 0 && technical.internal_link_count < 120 ? 68 : 50;
  const sweep = input.socialSweep || null;
  // Absence is only reportable when we actually went and looked for it.
  const sweptAndEmpty = Boolean(sweep && !sweep.found.length);
  const confirmedBrandDifferences = (input.brandConsistency || []).filter((finding) => finding.status === "differs");
  const confirmedBrandMatches = (input.brandConsistency || []).filter((finding) => finding.status === "consistent" || finding.status === "variant");
  const identityScore = confirmedBrandDifferences.length ? 44 : confirmedBrandMatches.length ? 74 : 64;
  const consistencyScore = confirmedBrandDifferences.length ? 46 : confirmedBrandMatches.length ? 76 : 60;
  const fallbackScores = [
    ...(sweep ? [{
      area: "Social presence",
      score: socialScoreFrom(sweep),
      explanation: socialObservationFrom(sweep, input.brandName),
    }] : []),
    { area: "Brand identity", score: identityScore, explanation: confirmedBrandMatches.length ? "The website and reviewed social channels use the same core identity, including valid crop, lockup, colour, and format variants." : "Preliminary score based on detectable public brand signals; visual confirmation is still required." },
    { area: "Messaging clarity", score: messagingScore, explanation: "Based on homepage title, description, and visible public copy." },
    { area: "Digital experience", score: experienceScore, explanation: "Based on public page structure, navigation signals, headings, and content density." },
    { area: "Consistency", score: consistencyScore, explanation: confirmedBrandDifferences.length ? "A high-confidence cross-channel identity difference requires review." : confirmedBrandMatches.length ? "Reviewed website and social identity assets belong to the same brand family." : "A preliminary benchmark pending review of more brand touchpoints." },
  ];
  const fallback: DealAuditContent = {
    summary: `${input.brandName} has a usable public foundation, with the clearest opportunity in aligning its message, visual identity, and digital experience into one recognisable system.`,
    scores: fallbackScores,
    findings: (sweptAndEmpty
      ? [{
        title: "The brand is not findable on any social platform",
        severity: "high" as const,
        evidence: `${input.brandName} could not be found on ${sweep!.checks.map((check) => check.label).join(", ")}. The website's own pages publish no link to any profile, and a search for each platform by name surfaced none. Anyone who hears the name and looks anywhere other than the website finds nothing.`,
        source_url: input.targetUrl,
      }]
      : (sweep?.undiscoverable.length ? [{
        title: `Not findable on ${sweep.undiscoverable.join(", ")}`,
        severity: "medium" as const,
        evidence: `A profile was found on ${sweep.found.map((found) => found.platform).join(", ")}, but ${sweep.undiscoverable.join(", ")} could not be reached from the website's published links or a search by name.`,
        source_url: input.targetUrl,
      }] : [])
    ).concat(confirmedBrandDifferences.map((finding) => ({ title: finding.area, severity: "medium" as const, evidence: finding.detail, source_url: finding.evidence[0] || input.targetUrl }))).concat(input.research.brandSignals.map((signal) => ({ title: "Public brand signal", severity: "medium" as const, evidence: signal, source_url: input.research.sources[0] || input.targetUrl }))).concat([
      { title: "Homepage communication structure", severity: "medium", evidence: `The homepage exposes ${technical.heading_count} headings, ${technical.internal_link_count} internal links, and approximately ${technical.visible_text_characters} visible text characters.`, source_url: input.research.sources[0] || input.targetUrl },
    ]).slice(0, 8),
    recommendations: [
      ...(sweptAndEmpty ? [
        { priority: 1, title: "Confirm what exists, then claim what does not", action: `Check internally whether ${input.brandName} already runs any of ${sweep!.checks.map((check) => check.label).join(", ")}. Register the handles that are genuinely free, and for any account that already exists, link it from the website so it can be found at all.`, expected_outcome: "The brand holds its own name everywhere a buyer might search, and existing channels stop being invisible." },
        { priority: 2, title: "Brand the two channels this audience actually uses", action: `Set up ${sweep!.checks.slice(0, 2).map((check) => check.label).join(" and ")} properly: the website logo, the exact registered name, one line saying what the company does and for whom, and a link back to the site.`, expected_outcome: "A searcher who finds the profile before the website gets the same clear answer either way." },
        { priority: 3, title: "Give each channel a reason to exist", action: "Decide what each channel is for before posting: announcements, proof of work, hiring, or support. A channel with no purpose reads worse than no channel.", expected_outcome: "Presence that supports the brand rather than sitting visibly dormant." },
      ] : []),
      { priority: 1, title: "Clarify the primary promise", action: "Define one customer-facing value statement and make every priority page support it.", expected_outcome: "Visitors understand the offer and relevance faster." },
      { priority: 2, title: "Unify the visual system", action: "Audit and standardise logo use, typography, colour, imagery, and social identifiers.", expected_outcome: "The brand becomes more recognisable across channels." },
      { priority: 3, title: "Simplify priority journeys", action: "Reduce competing messages and guide each audience toward one clear next action.", expected_outcome: "The digital experience becomes easier to navigate and act on." },
    ].map((entry, index) => ({ ...entry, priority: index + 1 })),
    future_state: `A clearer ${input.brandName} system in which the message, identity, website, and campaign assets reinforce the same market position.`,
    metrics: fallbackScores.map((entry) => ({ label: entry.area, value: entry.score, maximum: 100 })),
    // Without AI the touchpoints are still listed, marked unknown rather than
    // guessed, so the report never implies a channel was checked when it was not.
    touchpoints: AUDIT_TOUCHPOINTS.map((entry) => {
      if (entry.key === "social" && sweep) {
        return {
          key: entry.key,
          label: entry.label,
          state: (sweep.found.length === 0 ? "missing" : confirmedBrandDifferences.length ? "weak" : sweep.found.length >= 3 ? "adequate" : "weak") as DealAuditTouchpoint["state"],
          observation: socialObservationFrom(sweep, input.brandName),
          fix: sweep.found.length === 0
            ? `Open and brand the channels this audience actually uses, starting with ${sweep.checks.slice(0, 2).map((check) => check.label).join(" and ")}. Each needs the same logo, name, and one-line description as the website before anything is posted.`
            : `Link or open the channels that could not be found (${sweep.undiscoverable.join(", ")}), and bring every profile onto the same identity as the website.`,
          evidence: [...sweep.found.map((found) => found.url), ...input.research.sources].slice(0, 4),
        };
      }
      return {
        key: entry.key,
        label: entry.label,
        state: (entry.key === "social" && !(input.socials || []).length && !input.socialUrl
          ? "missing"
          : entry.key === "social" && confirmedBrandDifferences.length
            ? "weak"
            : entry.key === "social" && confirmedBrandMatches.length
              ? "adequate"
              : "unknown") as DealAuditTouchpoint["state"],
        observation: entry.key === "social" && !(input.socials || []).length && !input.socialUrl
          ? "No public social channel was found from the website or the research."
          : entry.key === "social" && confirmedBrandDifferences.length
            ? confirmedBrandDifferences.map((finding) => finding.detail).join(" ")
            : entry.key === "social" && confirmedBrandMatches.length
              ? "The reviewed social images and website artwork use the same core brand identity. Differences in crop, lockup, canvas, colourway, or format are valid variants."
              : "Not assessed automatically. Review this touchpoint before sending the audit out.",
        fix: entry.asks,
        evidence: input.research.sources.slice(0, 1),
      };
    }),
  };
  if (!canUseAi()) return fallback;

  // Looked at, not just read: the homepage on a laptop and on a phone, with the
  // measurements that settle questions of fact. Null when no browser is free.
  const visuals = await captureSiteVisuals(input.targetUrl).catch(() => null);

  const system = [
    "You are a senior brand and digital design director auditing a company for CDS Space. Your audit must be true at every level: true to what a real first-time visitor experiences, true to current industry standards, and true to how buyers find and judge companies today.",
    "Start from context. Decide what the company is, who its audiences are, and what its website and channels need to achieve, then judge everything against that. A deliberate choice (for example, a holding company that communicates only through formal reports and has no social media) is described as a deliberate choice and its real trade-offs, not as a failure.",
    "Judge design with your own eyes when screenshots are supplied: the desktop and phone screenshots show exactly what a visitor sees. Assess visual hierarchy, typography, layout, use of space, imagery, colour, and whether it reads as a designed, current interface. Unstyled default HTML (browser default fonts, no layout, plain blue links) is not a designed interface and must score low on design however clear its words are.",
    "Current standards to hold it to: mobile-first responsive layout (most visits are on phones), legible type at phone size, WCAG 2.2 AA accessibility (contrast, focus, text size), clear navigation and calls to action, trust signals for its audience, and being readable by search engines and AI assistants.",
    "Score each area on this scale: 90-100 best in class for its industry today; 75-89 modern and well executed with minor gaps; 60-74 functional but visibly behind current standards; 40-59 dated, with problems most visitors would notice; below 40 broken or absent on the standard most visitors meet it (for example, unreadable on a phone or undesigned).",
    "measured_signals are browser measurements and are facts: if has_viewport_meta is false or the page overflows on a phone, the site does not adapt to mobile. Never contradict a measured signal.",
    `Today is ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. Judge against standards and buyer behaviour as they are today, and never refer to an earlier year as the present.`,
    "If the company states or plainly shows a deliberate policy (for example, it says it does not answer enquiries, or it clearly chooses to communicate only through formal reports), treat the related gap as a deliberate trade-off: say what it costs and what it protects, with low or medium severity, never as an oversight.",
    "This audit is read by the client. Write every observation, finding and explanation in plain language a business owner would use. Never mention internal field or tool names such as measured_signals, social_sweep, brandSignals, research, viewport meta, or stylesheet counts; describe what a visitor experiences instead.",
    "Return strict JSON with context, verdict, visual_review, summary, scores[], findings[], recommendations[], future_state, metrics[], touchpoints[]. context: two sentences on what the company is and what its public presence must do. verdict: one plain sentence a busy executive could act on. visual_review: what the desktop and phone screenshots show, in two or three sentences, or that no screenshots were available.",
    "Scores items: area, score 0-100, explanation. Findings: title, severity high|medium|low, evidence, source_url. Recommendations: priority, title, action, expected_outcome. Metrics: label, value, maximum.",
    `Touchpoints: answer for every one of these keys and no others: ${AUDIT_TOUCHPOINTS.map((entry) => `${entry.key} (${entry.label}: ${entry.asks})`).join("; ")}.`,
    "Each touchpoint: key, label, state strong|adequate|weak|missing|unknown, observation, fix, evidence[] of supplied source urls. Use 'unknown' when the evidence does not cover that touchpoint. Never invent a channel that is not in the evidence.",
    "Use only supplied public evidence. Do not claim to have visually seen anything not present in the evidence.",
    "A symbol-only profile image, wordmark, horizontal or stacked lockup, different crop, padding, aspect ratio, resolution, monochrome treatment, reversed colourway, or light/dark version can be a valid variant of the same identity. Never call these inconsistent merely because the image files or dimensions differ. Report an identity inconsistency only when the supplied brand_consistency evidence has status differs.",
    // A sweep is the difference between "we found nothing" and "there is
    // nothing", and the report has to be able to show which one it means.
    "social_sweep lists every platform searched and the outcome for each. Treat it as the complete record of the social check. Name the platforms in your social observation rather than saying a presence was simply not identified, and state how each absence was established.",
    "When social_sweep found no profile anywhere, set the social touchpoint to missing and score the social area low, because that is a fact. Its severity depends on context: high when this audience expects to find the company on social channels, low and described as a deliberate choice when the company plainly communicates through other channels by design.",
    "social_sweep reports findability, not existence. A search and a page fetch cannot prove an account does not exist, so write about what a customer can and cannot find, never that the company has no accounts. Where nothing was found, say it could not be found from the website's published links or a search, and that it is worth confirming by hand.",
    "When social_sweep found no profile anywhere and social matters for this audience, recommend claiming the name on the listed platforms and standing up the two that suit it, with what each profile needs. When the absence is deliberate, recommend at most protecting the name. Do not recommend improving, auditing or refreshing channels that do not exist.",
    "Never report a platform as present unless social_sweep lists a profile url for it.",
    "Explain current state, the cost of inconsistency, and a credible future state. Avoid invented commercial results.",
    input.refineNote
      ? "You are refining an existing audit. Keep everything that still holds and change only what the refinement note asks for. The note is an instruction from the team, not evidence: never treat it as a new public fact."
      : "",
  ].filter(Boolean).join("\n");
  try {
    const { text } = await chatComplete(
      [
        { role: "system", content: system },
        {
          role: "user",
          content: withScreenshots(JSON.stringify({
            brandName: input.brandName,
            targetUrl: input.targetUrl,
            screenshots_supplied: Boolean(visuals),
            measured_signals: visuals ? {
              has_viewport_meta: visuals.signals.hasViewportMeta,
              overflows_on_phone: visuals.signals.mobileOverflows,
              phone_text_size_px: visuals.signals.mobileTextSizePx,
              body_font: visuals.signals.bodyFont,
              stylesheets: visuals.signals.stylesheets,
              default_browser_font: visuals.signals.usesDefaultBrowserFont,
            } : null,
            socialUrl: input.socialUrl,
            socials: input.socials || [],
            social_sweep: input.socialSweep
              ? {
                platforms_checked: input.socialSweep.checks.map((check) => ({
                  platform: check.label,
                  profile_found: check.found,
                  url: check.url || null,
                  established_by: check.method,
                  why_it_matters: check.matters,
                })),
                total_found: input.socialSweep.found.length,
                none_found_on: input.socialSweep.undiscoverable,
              }
              : null,
            brand_consistency: input.brandConsistency || [],
            refinement_note: input.refineNote || "",
            previous_audit: input.previous || null,
            research: { ...input.research, text: input.research.text.slice(0, 18_000) },
          }).slice(0, 30_000), visuals),
        },
      ],
      { response_format: { type: "json_object" }, model: AUDIT_MODEL, temperature: 0.2, max_tokens: 5000 },
    );
    let data = objectFrom(text);

    // A second reading, as a reviewer: every claim is checked against the
    // evidence and the screenshots, and anything that is not true for this
    // company, its industry and today's standards is corrected before anyone
    // sees the audit.
    try {
      const review = await chatComplete(
        [
          { role: "system", content: [
            system,
            "You are now the reviewing partner. Check the draft audit below against the evidence and screenshots. Correct any score, finding, or sentence that is untrue, overstated, understated, generic, or contradicted by the measured signals or by what the screenshots show. Remove claims the evidence cannot support. Make sure the context and severity reflect what this specific company needs. Return the full corrected audit as the same JSON shape.",
          ].join("\n") },
          { role: "user", content: withScreenshots(JSON.stringify({ draft_audit: data, measured_signals: visuals?.signals || null, research_summary: { title: input.research.title, description: input.research.description, sources: input.research.sources } }).slice(0, 30_000), visuals) },
        ],
        { response_format: { type: "json_object" }, model: AUDIT_MODEL, temperature: 0.1, max_tokens: 5000 },
      );
      const reviewed = objectFrom(review.text);
      if (Array.isArray(reviewed.scores) && reviewed.scores.length) data = reviewed;
    } catch {
      // The first reading stands if the review cannot run.
    }
    data = cleanDeep(data);
    const sourceUrls = new Set([
      input.targetUrl,
      ...input.research.sources,
      ...(input.socials || []).map((entry) => entry.url),
      ...(input.brandConsistency || []).flatMap((entry) => entry.evidence),
    ]);
    const scores = (Array.isArray(data.scores) ? data.scores : []).flatMap((entry) => {
      const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
      const area = String(item.area || "").trim();
      if (!area) return [];
      return [{ area, score: score(item.score), explanation: String(item.explanation || "").trim() }];
    }).slice(0, 8);
    const findings = (Array.isArray(data.findings) ? data.findings : []).flatMap((entry) => {
      const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
      const title = String(item.title || "").trim();
      const sourceUrl = String(item.source_url || "").trim();
      if (!title || !sourceUrls.has(sourceUrl)) return [];
      const severity = ["high", "medium", "low"].includes(String(item.severity)) ? String(item.severity) as "high" | "medium" | "low" : "medium";
      return [{ title, severity, evidence: String(item.evidence || "").trim(), source_url: sourceUrl }];
    }).slice(0, 10);
    const recommendations = (Array.isArray(data.recommendations) ? data.recommendations : []).flatMap((entry, index) => {
      const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
      const title = String(item.title || "").trim();
      if (!title) return [];
      return [{ priority: Math.max(1, Math.round(Number(item.priority) || index + 1)), title, action: String(item.action || "").trim(), expected_outcome: String(item.expected_outcome || "").trim() }];
    }).slice(0, 8);
    // Touchpoints are rebuilt from our own list rather than the model's, so the
    // report always covers the same ground and cannot quietly drop a channel.
    const returned = new Map<string, Record<string, unknown>>();
    for (const entry of Array.isArray(data.touchpoints) ? data.touchpoints : []) {
      if (entry && typeof entry === "object") {
        const item = entry as Record<string, unknown>;
        const key = String(item.key || "").trim();
        if (key) returned.set(key, item);
      }
    }
    const touchpoints = AUDIT_TOUCHPOINTS.map((entry) => {
      const item = returned.get(entry.key) || {};
      const state = String(item.state || "");
      return {
        key: entry.key,
        label: entry.label,
        state: (["strong", "adequate", "weak", "missing", "unknown"].includes(state) ? state : "unknown") as DealAuditTouchpoint["state"],
        observation: String(item.observation || "Not covered by the captured evidence.").trim(),
        fix: String(item.fix || entry.asks).trim(),
        evidence: (Array.isArray(item.evidence) ? item.evidence : [])
          .map((value) => String(value || "").trim())
          .filter((value) => sourceUrls.has(value))
          .slice(0, 4),
      };
    });

    // The sweep is fact, the model's reading of it is not. Where the two
    // disagree about social presence, the sweep wins: a brand that could not be
    // found on a single platform must not come back as a middling score with a
    // reassuring sentence.
    if (sweep) {
      const socialIndex = touchpoints.findIndex((entry) => entry.key === "social");
      if (socialIndex >= 0) {
        const claimsPresence = ["strong", "adequate"].includes(touchpoints[socialIndex].state);
        if (!sweep.found.length) {
          touchpoints[socialIndex] = {
            ...touchpoints[socialIndex],
            state: "missing",
            observation: claimsPresence || touchpoints[socialIndex].state === "unknown"
              ? socialObservationFrom(sweep, input.brandName)
              : touchpoints[socialIndex].observation,
            evidence: input.research.sources.slice(0, 1),
          };
        } else if (touchpoints[socialIndex].state === "unknown") {
          touchpoints[socialIndex] = {
            ...touchpoints[socialIndex],
            state: sweep.found.length >= 3 ? "adequate" : "weak",
            observation: socialObservationFrom(sweep, input.brandName),
            evidence: sweep.found.map((found) => found.url).slice(0, 4),
          };
        }
      }
    }

    const ceiling = sweep ? socialScoreFrom(sweep) : 100;
    const caps = measuredCaps(visuals?.signals);
    const finalScores = (scores.length ? scores : fallback.scores).map((entry) => (
      sweep && /social/i.test(entry.area) && entry.score > ceiling
        ? { ...entry, score: ceiling, explanation: entry.explanation || socialObservationFrom(sweep, input.brandName) }
        : entry
    )).map((entry) => {
      const cap = caps.find((candidate) => candidate.match.test(entry.area) && entry.score > candidate.max);
      return cap ? { ...entry, score: cap.max, explanation: entry.explanation || cap.reason } : entry;
    });
    return {
      summary: String(data.summary || fallback.summary).trim(),
      scores: finalScores,
      findings: findings.length ? findings : fallback.findings,
      recommendations: recommendations.length ? recommendations : fallback.recommendations,
      future_state: String(data.future_state || fallback.future_state).trim(),
      metrics: finalScores.map((entry) => ({ label: entry.area, value: entry.score, maximum: 100 })),
      touchpoints,
      context: String(data.context || "").trim(),
      verdict: String(data.verdict || "").trim(),
      visual_review: {
        checked: Boolean(visuals),
        notes: visuals
          ? String(data.visual_review || "").trim()
          : "No browser was available to look at the site, so the visual design was judged from its code and text only. Confirm it by eye before sending.",
        signals: visuals?.signals || null,
      },
    };
  } catch {
    return fallback;
  }
}

/** The evidence as text, followed by the two screenshots when there are any. */
function withScreenshots(text: string, visuals: SiteVisuals | null) {
  if (!visuals) return text;
  return [
    { type: "text" as const, text },
    { type: "text" as const, text: "Screenshot 1: the homepage on a 1440px desktop." },
    { type: "image_url" as const, image_url: { url: visuals.desktop, detail: "high" as const } },
    { type: "text" as const, text: "Screenshot 2: the homepage on a phone (390px wide)." },
    { type: "image_url" as const, image_url: { url: visuals.mobile, detail: "high" as const } },
  ];
}

// Builds the nine-slide landscape deck used by the public proposal page, the
// admin editor, and the PDF. The five-stage CDS Space delivery process remains
// approved agency material; the surrounding narrative and payoff are specific
// to the project the client is actually considering.
export async function buildProposalDeck(input: {
  brandName: string;
  focusArea: string;
  /** What our team wants to recommend, written by the person raising this proposal. */
  recommendations?: string;
  targetUrl: string;
  socialUrl: string;
  title: string;
  research: SiteResearch | null;
  marketSources: WebSearchResult[];
}): Promise<ProposalDeck> {
  const fallback = emptyDeck(input.brandName, input.focusArea, input.title);
  if (!canUseAi()) return fallback;

  const system = [
    "You are the senior proposal strategist for CDS Space Branding Agency.",
    PROPOSAL_VOICE,
    // The research reaches this prompt as evidence, and evidence of a gap
    // reads as an accusation unless it is turned round. The proposal argues
    // the gain; current_state says where they stand today and stops there.
    "The supplied focus_area and research may describe shortcomings. Do not repeat them as shortcomings. Convert each one into the opportunity it represents and argue the proposal from what the client stands to gain.",
    "current_state is one neutral paragraph on where the brand stands today and what it is positioned to do next. It is not an audit and it never lists faults.",
    "opportunity, expected_impact and the deliverables carry the weight of the proposal: what becomes possible, what it is worth in terms the client already measures, and how soon it is reasonable to expect it.",
    "Write the client-specific narrative for a nine-slide landscape proposal deck.",
    "Return strict JSON with these keys only, in this order: client_essence, cover, who_we_are, big_picture, rewind, opportunities, process, payoff, kickoff, cta.",
    "client_essence comes first: two or three sentences on what this client stands for, who it serves, and what this engagement must protect or advance. Every other section must follow from it. It is never shown to the client.",
    "cover: {title, subtitle, prepared_for}. subtitle is a single line of positioning for this client.",
    "who_we_are: {heading, body[]} - two short paragraphs. Keep CDS Space's identity as a full-service branding agency, but tilt the second paragraph toward the solution this client wants.",
    "big_picture: {heading, intro, outcomes[{title, detail}]} - the client's desired outcome, three outcomes.",
    "rewind: {heading, intro, problems[]} - the problem, stated plainly, three to five points, no blame.",
    "opportunities: {heading, intro, items[{title, detail, value}]} - money and ground currently being left on the table. If the evidence shows no obvious gap, articulate an opportunity the client could create. value is a short qualitative outcome label, never an invented figure.",
    "process: {problems[], payoff[]} - the two client columns of the process table. problems: four to seven labels naming what is actually wrong for THIS company, drawn from the evidence. payoff: six to eight labels naming what THIS company gains. Each label is two to five words, title case off, no full stop.",
    "The process columns must read as this company's situation and no one else's. Name their sector, their market, their channel or their operation where the evidence supports it. Never write generic agency lines such as 'inconsistent brand experience', 'fragmented systems', 'stronger brand recognition' or 'greater customer trust', which could sit in any proposal ever written.",
    "payoff: {heading, intro, items[]} - what the client gets for the investment, up to eight short items.",
    "kickoff: {heading, intro, steps[{title, detail}]} - exactly five steps, concluded in one to two meetings.",
    "cta: {heading, body} - invite them to schedule a meeting.",
    "Treat focus_area as the primary source of truth for the essence of this engagement. Identify the project's real purpose, intended audience, scope, deliverables, adoption needs, and business outcome before writing.",
    "Do not default to a website overhaul, website redesign, SEO, navigation, responsiveness, site performance, security, or digital transformation unless the focus_area or evidence clearly makes that work central to the project.",
    isWebEngagement(input.focusArea || "") ? WEB_ENGAGEMENT_ADDITIONS : "",
    "Use the most accurate project noun supported by the brief, such as programme, campaign, identity system, communications initiative, product, operational system, research engagement, launch, or rollout. Do not call every engagement an overhaul.",
    "Make big_picture, opportunities, payoff, and kickoff describe the same specific engagement. Payoff items must be consequences of completing this project, not a canned list of website or branding benefits.",
    "When public website evidence is only background about the company, use it to understand the organisation; do not turn website observations into the proposal scope.",
    "Use only the supplied public evidence. Never invent market size, growth rates, revenue, customers, results, awards, or relationships. Never state a currency figure.",
    "Frame outcomes as reasonable expectations, not guarantees. No hype, no em dashes.",
    input.recommendations?.trim()
      ? [
          "our_recommendations carries what the CDS Space team wants to recommend to this client, written by the person raising the proposal. They have usually spoken to the client; treat it as evidence of equal standing with the research, not as a suggestion to consider.",
          "Every recommendation must be argued somewhere in the proposal: in the approach, in the deliverables, or in the opportunity it opens.",
          "Where a recommendation says the same thing as something the research found, merge the two into one item that makes the point once, in the clearest language of the two. Never state the same recommendation twice in different words.",
          "Where a recommendation goes beyond the research, include it as ours and keep it modest: describe what it is and what it achieves, and never invent a result, a figure or a timeline for it.",
          "Where a recommendation contradicts the evidence, follow the evidence and leave the recommendation out rather than arguing both.",
        ].join(" ")
      : "",
  ].filter(Boolean).join("\n");

  const evidence = {
    brand_name: input.brandName,
    focus_area: input.focusArea,
    our_recommendations: input.recommendations?.trim() || undefined,
    target_url: input.targetUrl,
    social_url: input.socialUrl,
    website: input.research ? {
      title: input.research.title,
      description: input.research.description,
      text: input.research.text.slice(0, 14_000),
      signals: input.research.brandSignals,
      technical_metrics: input.research.technicalMetrics,
    } : null,
    market_sources: input.marketSources.map((source) => ({ title: source.title, url: source.url, description: source.description })),
  };

  try {
    const { text } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence).slice(0, 28_000) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.35, max_tokens: 3200 },
    );
    return normalizeDeck(cleanDeep(objectFrom(text)), { brandName: input.brandName, focusArea: input.focusArea, title: input.title });
  } catch {
    return fallback;
  }
}

type ProposalRewriteSpec = {
  label: string;
  format: "single_line" | "paragraph" | "line_list";
  maxCharacters: number;
  maxItems?: number;
  purpose: string;
};

const PROPOSAL_REWRITE_FIELDS: Record<string, ProposalRewriteSpec> = {
  "proposal.title": { label: "Proposal title", format: "single_line", maxCharacters: 240, purpose: "Name the engagement accurately and concisely." },
  "proposal.focus_area": { label: "Project focus", format: "paragraph", maxCharacters: 1200, purpose: "State the true project need, intended work, audience, and desired result." },
  "cover.title": { label: "Deck title", format: "single_line", maxCharacters: 220, purpose: "Name the engagement and its central purpose." },
  "cover.subtitle": { label: "Title-slide subtitle", format: "single_line", maxCharacters: 220, purpose: "Express the project-specific promise without making a guarantee." },
  "who_we_are.heading": { label: "Who-we-are heading", format: "single_line", maxCharacters: 90, purpose: "Introduce CDS Space's role in this engagement." },
  "who_we_are.body": { label: "Who-we-are paragraphs", format: "line_list", maxCharacters: 3600, maxItems: 4, purpose: "Explain who CDS Space is and why its capabilities fit this project. Return one paragraph per line." },
  "big_picture.heading": { label: "Big-picture heading", format: "single_line", maxCharacters: 90, purpose: "Frame the desired future state." },
  "big_picture.intro": { label: "Big-picture introduction", format: "paragraph", maxCharacters: 1200, purpose: "Describe what success for this specific engagement looks like." },
  "rewind.heading": { label: "Problem-section heading", format: "single_line", maxCharacters: 90, purpose: "Introduce the present challenge without blaming the client." },
  "rewind.intro": { label: "Problem-section introduction", format: "paragraph", maxCharacters: 1600, purpose: "Explain why this project is needed now, using only supported context." },
  "rewind.problems": { label: "Project problems", format: "line_list", maxCharacters: 3600, maxItems: 6, purpose: "List the specific problems this engagement should solve, one per line." },
  "opportunities.heading": { label: "Opportunities heading", format: "single_line", maxCharacters: 90, purpose: "Introduce the value this project can unlock." },
  "opportunities.intro": { label: "Opportunities introduction", format: "paragraph", maxCharacters: 1200, purpose: "Connect the project to credible business or audience opportunities." },
  "process.heading": { label: "Process heading", format: "single_line", maxCharacters: 90, purpose: "Introduce how CDS Space will deliver this engagement." },
  "process.intro": { label: "Process introduction", format: "single_line", maxCharacters: 600, purpose: "Connect the approved CDS Space process to this project's purpose." },
  "process.duration_note": { label: "Duration note", format: "paragraph", maxCharacters: 600, purpose: "Set an accurate, conditional expectation for timing." },
  "payoff.heading": { label: "Payoff heading", format: "single_line", maxCharacters: 90, purpose: "Introduce the practical value of completing this engagement." },
  "payoff.intro": { label: "Payoff introduction", format: "paragraph", maxCharacters: 900, purpose: "Summarise the project-specific return in credible terms." },
  "payoff.items": { label: "Payoff items", format: "line_list", maxCharacters: 1800, maxItems: 8, purpose: "List the specific capabilities, outcomes, or assets the client gains, one per line." },
  "kickoff.heading": { label: "Kickoff heading", format: "single_line", maxCharacters: 90, purpose: "Introduce the start of the engagement." },
  "kickoff.intro": { label: "Kickoff introduction", format: "paragraph", maxCharacters: 900, purpose: "Explain how the client and CDS Space will align before delivery begins." },
  "cta.heading": { label: "Call-to-action heading", format: "single_line", maxCharacters: 120, purpose: "Invite a confident next step." },
  "cta.body": { label: "Call-to-action body", format: "paragraph", maxCharacters: 900, purpose: "Invite a scope conversation tied to this project." },
  "cta.primary_label": { label: "Call-to-action button", format: "single_line", maxCharacters: 60, purpose: "Use a short action label for the next step." },
};

export function proposalRewriteSpec(path: string): ProposalRewriteSpec | null {
  if (PROPOSAL_REWRITE_FIELDS[path]) return PROPOSAL_REWRITE_FIELDS[path];

  const point = path.match(/^(big_picture\.outcomes|opportunities\.items|kickoff\.steps)\.(\d+)\.(title|detail|value)$/);
  if (!point) return null;
  const [, section, rawIndex, property] = point;
  const index = Number(rawIndex);
  const limit = section === "kickoff.steps" ? 5 : section === "opportunities.items" ? 6 : 4;
  if (!Number.isInteger(index) || index < 0 || index >= limit) return null;
  if (property === "value" && section !== "opportunities.items") return null;

  if (property === "title") {
    return { label: "Item title", format: "single_line", maxCharacters: 160, purpose: "Name this point in language specific to the project." };
  }
  if (property === "value") {
    return { label: "Outcome label", format: "single_line", maxCharacters: 120, purpose: "State a short qualitative outcome without inventing a number or guarantee." };
  }
  return { label: "Item detail", format: "paragraph", maxCharacters: 900, purpose: "Explain this point and its relevance to the project." };
}

/**
 * Rewrites one editable proposal field without regenerating or changing any
 * other part of the deck. The full draft is context only; the response is
 * deliberately constrained to one value so the editor's existing autosave can
 * apply it as a normal field edit.
 */
export async function rewriteProposalField(input: {
  brandName: string;
  focusArea: string;
  /** What our team recommended when this proposal was raised; a rewrite must not lose it. */
  recommendations?: string;
  title: string;
  fieldPath: string;
  currentValue: string;
  deck: ProposalDeck;
}): Promise<string> {
  const spec = proposalRewriteSpec(input.fieldPath);
  if (!spec) throw new Error("That proposal field cannot be rewritten.");
  if (!canUseAi()) throw new Error("OPENAI_API_KEY is not configured.");

  const structure = spec.format === "line_list"
    ? `Return only a newline-separated list with no bullets or numbering and no more than ${spec.maxItems || 8} items.`
    : spec.format === "single_line"
      ? "Return one line with no line breaks."
      : "Return one polished paragraph unless the current field clearly needs two short paragraphs.";
  const system = [
    "You are editing exactly one field in a CDS Space client proposal.",
    PROPOSAL_VOICE,
    "Return strict JSON with one key only: {\"value\": string}.",
    `Field: ${spec.label}. Purpose: ${spec.purpose}`,
    structure,
    `Keep the value under ${spec.maxCharacters} characters.`,
    "Preserve accurate, useful substance from the current value, but improve its specificity, clarity, and commercial relevance.",
    "Treat project_focus as the source of truth for the engagement. Communicate the project's real purpose, audience, scope, deliverables, adoption needs, and intended result.",
    "Do not default to a website overhaul, redesign, SEO, navigation, responsiveness, performance, or digital transformation unless project_focus or the deck clearly makes that work central.",
    isWebEngagement(input.focusArea || "") ? WEB_ENGAGEMENT_ADDITIONS : "",
    "Do not call the work an overhaul unless the brief explicitly calls for an overhaul. Use the accurate project noun supported by the context.",
    "Do not invent facts, figures, deliverables, timelines, relationships, or guaranteed outcomes. Do not use hype or em dashes.",
    "Change this field only. Do not return commentary, alternatives, markdown, or any other proposal field.",
    input.recommendations?.trim()
      ? "our_recommendations is what our team put to this client when the proposal was raised. If this field already carries one of them, keep it: a rewrite may sharpen how it is said but may not drop it or contradict it."
      : "",
  ].filter(Boolean).join("\n");
  const context = {
    brand_name: input.brandName,
    proposal_title: input.title,
    project_focus: input.focusArea,
    our_recommendations: input.recommendations?.trim() || undefined,
    field_path: input.fieldPath,
    current_value: input.currentValue,
    proposal_context: input.deck,
  };
  const { text } = await chatComplete(
    [{ role: "system", content: system }, { role: "user", content: JSON.stringify(context).slice(0, 24_000) }],
    { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.35, max_tokens: 1000 },
  );
  let value = cleanCopy(String(objectFrom(text).value || "")).trim().slice(0, spec.maxCharacters);
  if (spec.format === "single_line") value = value.replace(/\s+/g, " ").trim();
  if (spec.format === "line_list") {
    value = value.split("\n")
      .map((item) => item.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
      .filter(Boolean)
      .slice(0, spec.maxItems || 8)
      .join("\n");
  }
  if (!value) throw new Error("OpenAI returned an empty rewrite. Please try again.");
  return value;
}

/**
 * Writes the opening line for the proposal email, drawn from the deck the
 * client is about to read so the note and the proposal say the same thing.
 * It leads with reverse psychology (a polite takeaway: "this may not be for
 * you") because a senior reader who is told they can ignore something is the
 * one most likely to read on. Every claim still comes from the deck.
 */
/**
 * The opening lines and the subject, written together.
 *
 * They are one piece of work: a subject that promises something the first
 * sentence does not deliver reads as bait, and an inbox learns that fast. One
 * call writes both so they carry the same idea.
 */
export async function buildProposalEmail(input: {
  brandName: string;
  focusArea: string;
  deck: ProposalDeck;
}): Promise<{ message: string; subject: string }> {
  const fallback = {
    message: reverseOpeningFallback(input.brandName, input.focusArea),
    subject: subjectFallback(input.brandName),
  };
  if (!canUseAi()) return fallback;

  const system = [
    "You write the opening lines of an email that delivers a branding proposal to a prospective client.",
    "The reader may be a founder, CEO, director or board member who ignores almost every pitch. Your only job is to make them want to keep reading.",
    PROPOSAL_VOICE,
    "Return strict JSON: {\"message\": string}.",
    PROPOSAL_EMAIL_RULE,
    "Use reverse psychology. Open with a calm takeaway that gives the reader permission to say no, for example suggesting this may not be a priority for them, that most companies in their position leave it alone, or that it is fine to set this email aside.",
    "Then turn it: name one specific, concrete thing from the deck that this company stands to gain, worth enough that leaving it alone is the expensive choice, and leave a curiosity gap that only the proposal closes.",
    "The first sentence is the takeaway and must be short, under 14 words, so it reads as a pattern interrupt in an inbox preview.",
    "Three to four sentences, at most 65 words in all, ending on the one easy next step. Confident and respectful, never needy, never flattering, never insulting, never pushy.",
    "Refer to the proposal as the proposal below, never as attached.",
    "Ground every claim in the supplied deck. Never invent figures, results, timelines, competitors or relationships.",
    "Do not greet the reader, do not sign off, and do not repeat the proposal title. The email template already carries those.",
    "No hype words, no exclamation marks, no em dashes, no questions that can be answered with no.",
    "Vary the wording every time; do not reuse a stock opening.",
    // The subject is the only part most recipients ever read.
    "Also return a subject line. It decides whether any of this is read at all.",
    "The subject names something specific about THIS company that the reader did not expect anyone outside the business to have noticed. Concrete over clever: a detail from the deck, the thing it costs them, or the opening it creates.",
    "Between four and nine words. No colons stacked with a label, no company name alone, no title case, no exclamation marks, no emoji, no all caps, no question that can be answered with no.",
    "Never write a subject that could sit on any other company's email: not \"Proposal for X\", not \"A few observations\", not \"Partnership opportunity\", not \"Unlock your potential\", not \"Quick question\".",
    "It must be true to the proposal. A subject the first sentence does not make good on is bait, and the reader will remember.",
    "Write it as a person who has looked at their business would say it out loud, and make it the kind of line a founder would want said about their brand.",
    'Return strict JSON: {"message": string, "subject": string}.',
  ].join("\n");

  const evidence = {
    brand_name: input.brandName,
    focus_area: input.focusArea,
    cover: input.deck.cover,
    big_picture: input.deck.big_picture,
    rewind: input.deck.rewind,
    opportunities: input.deck.opportunities,
    payoff: input.deck.payoff,
    cta: { heading: input.deck.cta.heading, body: input.deck.cta.body },
  };

  try {
    const { text } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence).slice(0, 12_000) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.8, max_tokens: 400 },
    );
    const parsed = objectFrom(text);
    const message = cleanCopy(String(parsed.message || "")).trim();
    const subject = cleanCopy(String(parsed.subject || ""))
      .replace(/^["'\u201c\u2018]+|["'\u201d\u2019]+$/g, "")
      .replace(/\s+/g, " ")
      .replace(/[.!]+$/, "")
      .trim();
    // A subject that came back as a label, or as the stock phrasing the brief
    // bans, is worth less than the fallback.
    // Sentence case, not the all-lowercase the model drifts to: the line has
    // to read as written by a person at work, not as a chat message.
    const cased = subject ? subject.charAt(0).toUpperCase() + subject.slice(1) : subject;
    const usableSubject = cased.length >= 12 && cased.split(" ").length <= 12 && !/^proposal\b|^a proposal\b/i.test(cased)
      ? cased.slice(0, 120)
      : fallback.subject;
    return {
      message: message.slice(0, 1200) || fallback.message,
      subject: usableSubject,
    };
  } catch {
    return fallback;
  }
}

/**
 * The first email research wrote for a company, made ready to carry a proposal.
 *
 * It was written to stand alone, so it greets, signs off and closes by offering
 * to send something. The proposal email has its own greeting and sign-off, and
 * follows this text with the link, so those parts come out: left in, the
 * reader is greeted twice and asked whether they would like what is directly
 * below the question. Everything in between is kept as written. Null when
 * nothing usable is left.
 */
export function firstEmailAsProposalMessage(text: string | null | undefined): string | null {
  const lines = String(text || "").replace(/\r\n/g, "\n").trim().split("\n");
  // On its own line, any common sign-off. Inside a running line, where older
  // research wrote the whole email as one paragraph, only the unmistakable ones.
  const signOff = lines.findIndex((line) => /^(best( regards| wishes)?|kind regards|warm regards|regards|sincerely|yours( sincerely| faithfully)?|many thanks|thanks|thank you|cheers)\b[^.?!]*[,.!]?\s*$/i.test(line.trim()));
  const kept = (signOff >= 0 ? lines.slice(0, signOff) : lines).join("\n")
    .replace(/\s*\b(best regards|kind regards|warm regards|yours sincerely|yours faithfully)\b[,.]?[^.?!]*$/i, "")
    .replace(/^\s*(hello|hi|hey|dear|good (morning|afternoon|evening))\b[^.?!\n]{0,80}[,:!]\s*/i, "")
    .trim();
  // The closing offer, when the last sentence is a question.
  const withoutOffer = kept.replace(/(^|[.!?\n]\s*)[^.!?\n]*\?\s*$/, "$1").trim();
  const message = (withoutOffer.length >= 40 ? withoutOffer : kept).trim();
  if (!message) return null;
  if (message.length <= 1200) return message;
  // Over the limit: end on a whole sentence rather than mid-thought.
  const cut = message.slice(0, 1200);
  return cut.slice(0, Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n")) + 1) || cut;
}

/**
 * A plain, direct opening for a proposal whose company has no researched first
 * email: what we noticed and what it means for them, with none of the
 * reverse-psychology framing of the unconventional opener.
 */
export async function buildStraightforwardProposalEmail(input: {
  brandName: string;
  focusArea: string;
  deck: ProposalDeck;
}): Promise<{ message: string; subject: string }> {
  const fallback = { message: input.deck.big_picture.intro, subject: subjectFallback(input.brandName) };
  if (!canUseAi()) return fallback;
  const system = [
    "You write the opening of an email that delivers a branding proposal to a prospective client.",
    PROPOSAL_VOICE,
    PROPOSAL_EMAIL_RULE,
    "Four to six sentences, at most 110 words: what stands out about this client, the single largest thing the proposal puts within reach and what it is worth to them, the one observation from the deck that makes it credible, then the next step.",
    "Ground every claim in the supplied deck. Never invent figures, results, timelines, competitors or relationships.",
    "Do not greet the reader, do not sign off, and do not repeat the proposal title. The email template already carries those. Refer to the proposal as the proposal below.",
    "No hype words, no exclamation marks, no em dashes.",
    "Also write a subject line of four to nine words in sentence case. It names what this company stands to gain, in their own terms, and never reads as a pitch or as a notice that something is wrong.",
    'Return strict JSON: {"message": string, "subject": string}.',
  ].join("\n");
  const evidence = {
    brand_name: input.brandName,
    focus_area: input.focusArea,
    cover: input.deck.cover,
    big_picture: input.deck.big_picture,
    rewind: input.deck.rewind,
    opportunities: input.deck.opportunities,
    payoff: input.deck.payoff,
  };
  try {
    const { text } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence).slice(0, 12_000) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.4, max_tokens: 400 },
    );
    const parsed = objectFrom(text);
    return {
      message: cleanCopy(String(parsed.message || "")).trim().slice(0, 1200) || fallback.message,
      subject: cleanCopy(String(parsed.subject || "")).replace(/\s+/g, " ").replace(/[.!]+$/, "").trim().slice(0, 120) || fallback.subject,
    };
  } catch {
    return fallback;
  }
}

/**
 * The same proposal, written for a WhatsApp or DM thread.
 *
 * A message in a chat window is read in a different posture than an email: it
 * is short, it is from a person, and it arrives without a subject line to
 * earn the open. So this is not the email trimmed down. It greets, names one
 * concrete thing we noticed, and leaves the link to do the rest. The link is
 * added by the caller, never written here, so it is always the real one.
 */
export async function buildProposalDirectMessage(input: {
  brandName: string;
  focusArea: string;
  deck: ProposalDeck;
  senderName: string;
}): Promise<string> {
  const brand = String(input.brandName || "").trim() || "your team";
  const fallback = `Hello ${brand} team, this is ${input.senderName} at CDS Space. We looked at your brand${input.focusArea ? ` and your ${String(input.focusArea).toLowerCase()}` : ""} and put together a short proposal on what we would change first. It is here if it is useful.`;
  if (!canUseAi()) return fallback;

  const system = [
    "You write a first message sent to a company on WhatsApp or a social media DM, delivering a branding proposal.",
    "It is read on a phone, in a chat window, from someone they have never met. It must read like a person typing, not like marketing.",
    PROPOSAL_VOICE,
    `Open by greeting the company by name and saying who is writing: ${input.senderName} at CDS Space.`,
    "Then name one specific, concrete thing from the deck about their brand that a stranger would not have bothered to notice, and say in plain words what it is costing them or opening up for them.",
    "Close by pointing at the proposal as something they can look at in their own time. Never ask for a call, never ask them to reply, never create urgency.",
    "Three or four short sentences, at most 65 words in all. No bullet points, no headings, no bold, no emoji, no hashtags, no exclamation marks, no em dashes.",
    "Do not write a link or a URL of any kind, and do not say attached. The link is added after you.",
    "Do not sign off and do not add a name at the end. The greeting already says who is writing.",
    "Ground every claim in the supplied deck. Never invent figures, results, timelines, competitors or relationships.",
    "Vary the wording every time; do not reuse a stock opening.",
    'Return strict JSON: {"message": string}.',
  ].join("\n");

  const evidence = {
    brand_name: input.brandName,
    focus_area: input.focusArea,
    cover: input.deck.cover,
    big_picture: input.deck.big_picture,
    opportunities: input.deck.opportunities,
    payoff: input.deck.payoff,
  };

  try {
    const { text } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence).slice(0, 12_000) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.8, max_tokens: 300 },
    );
    const parsed = objectFrom(text);
    // A model that slipped a link in anyway loses it: the caller owns the link.
    const message = cleanCopy(String(parsed.message || ""))
      .replace(/https?:\/\/\S+/gi, "")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    return message.slice(0, 700) || fallback;
  } catch {
    return fallback;
  }
}

/** Kept for callers that only need the opening. */
export async function buildProposalEmailOpening(input: {
  brandName: string;
  focusArea: string;
  deck: ProposalDeck;
}): Promise<string> {
  return (await buildProposalEmail(input)).message;
}

/**
 * The subject when AI is unavailable.
 *
 * Still about them rather than about us, because "A proposal for X" tells the
 * reader only that someone wants something.
 */
function subjectFallback(brandName: string) {
  const brand = String(brandName || "").trim() || "your brand";
  return `What we noticed about ${brand}`;
}

/** The opening used when AI is unavailable, in the same reverse-psychology shape. */
function reverseOpeningFallback(brandName: string, focusArea: string): string {
  const brand = String(brandName || "").trim() || "your company";
  const area = String(focusArea || "").trim().toLowerCase();
  return `This may not be a priority for ${brand} right now, and if so, feel free to set it aside. We looked closely${area ? ` at your ${area}` : ""} and found a few things most teams only notice once a competitor does. The details are in the proposal below.`;
}

/**
 * Reads a pasted brief into the fields the proposal form needs.
 *
 * The deterministic reader in proposal-brief.ts has already pulled out
 * everything the text states plainly: links, an email, a country, labelled
 * sections. This runs after it, and only for the parts a regular expression
 * cannot judge: which fragment is the company's name when nothing is
 * labelled, what the business actually is, and the opportunity written out as
 * a brief the deck can be generated from rather than a half sentence.
 *
 * It may not contradict the text. A website, social link or email found in
 * the brief is kept as found, because the model's job here is reading, not
 * sourcing, and a URL it improves is a URL it invented.
 */
export async function readProposalBrief(input: {
  text: string;
  parsed: {
    brand_name: string; target_url: string; social_url: string; recipient_email: string;
    location: string; sector: string; opportunity: string; solution: string; focus_area: string;
  };
}): Promise<{ brand_name: string; sector: string; location: string; focus_area: string; title: string }> {
  const fallback = {
    brand_name: input.parsed.brand_name,
    sector: input.parsed.sector,
    location: input.parsed.location,
    focus_area: input.parsed.focus_area,
    title: "",
  };
  const text = String(input.text || "").trim();
  if (!text || !canUseAi()) return fallback;

  const system = [
    "You read a one-line sales brief about a company and return the fields a proposal is written from.",
    "Everything you return must come from the brief. You may rephrase and join what it says; you may not add a fact it does not contain. No figures, no competitors, no history, no claims about their revenue or their customers.",
    "brand_name: the company's own name as it would be written on their sign. Nothing else: no sector, no location, no description.",
    "sector: what the business is, in a few words, as a reader would describe it.",
    "location: the country or city the brief names, or an empty string.",
    "focus_area: one paragraph, 60 to 110 words, describing what this company is, what is open to them, and what CDS Space would do about it. This is read by the writer that produces the proposal, so it must be specific about this company rather than about companies in general. Write it in plain prose, third person, no bullet points and no headings.",
    "title: a short proposal title naming the company and the work, at most 70 characters.",
    "Where the brief is thin, say less rather than inventing more.",
    PROPOSAL_VOICE,
    'Return strict JSON: {"brand_name": string, "sector": string, "location": string, "focus_area": string, "title": string}.',
  ].join("\n");

  const evidence = {
    brief: text.slice(0, 4_000),
    already_read: input.parsed,
  };

  try {
    const { text: answer } = await chatComplete(
      [{ role: "system", content: system }, { role: "user", content: JSON.stringify(evidence) }],
      { response_format: { type: "json_object" }, model: WRITING_MODEL, temperature: 0.4, max_tokens: 600 },
    );
    const parsed = objectFrom(answer);
    const brandName = cleanCopy(String(parsed.brand_name || "")).slice(0, 120).trim();
    const focusArea = cleanCopy(String(parsed.focus_area || "")).slice(0, 1_600).trim();
    return {
      // A name the brief stated wins over one the model preferred.
      brand_name: input.parsed.brand_name || brandName,
      sector: input.parsed.sector || cleanCopy(String(parsed.sector || "")).slice(0, 120).trim(),
      location: input.parsed.location || cleanCopy(String(parsed.location || "")).slice(0, 80).trim(),
      focus_area: focusArea.length > 40 ? focusArea : fallback.focus_area,
      title: cleanCopy(String(parsed.title || "")).slice(0, 90).trim(),
    };
  } catch {
    return fallback;
  }
}
