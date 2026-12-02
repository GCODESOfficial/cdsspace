// Shared landscape proposal deck model. Used by the generator, the editor,
// the public proposal page, and the PDF renderer so every surface renders the
// same eight slides in the same order.
//
// The deck still carries a `rewind` section, which is no longer a slide. It
// was page four, and readers were stopping on it. Its problems are kept
// because they are what the process table's Problem column is written from,
// so this client's own difficulty is still named, beside the step that
// answers it rather than three pages ahead of it.

/**
 * Which proposal this is.
 *
 * Both kinds render the same eight slides in the same order, through the same
 * components. A Christmas offer differs in two ways only: the words it starts
 * with, and the artwork beside them. Keeping it to that is deliberate, because
 * the standard deck is the one that has been designed, reviewed and proven in
 * front of clients, and a seasonal variant that drifts into its own layout
 * stops benefitting from any of that work.
 */
export type ProposalKind = "standard" | "xmas";

export const PROPOSAL_KINDS: ProposalKind[] = ["standard", "xmas"];

/** Anything that is not a known kind is a standard proposal. */
export function proposalKind(value: unknown): ProposalKind {
  return value === "xmas" ? "xmas" : "standard";
}

export interface DeckPoint {
  title: string;
  detail: string;
}

/** One stage column of the "Our Process" table. */
export interface ProcessStage {
  step: string;
  caption: string;
  summary: string;
  list_label: string;
  items: string[];
  output: string;
}

export interface ProposalDeck {
  cover: { title: string; subtitle: string; prepared_for: string };
  who_we_are: { heading: string; body: string[] };
  big_picture: { heading: string; intro: string; outcomes: DeckPoint[] };
  rewind: { heading: string; intro: string; problems: string[] };
  opportunities: { heading: string; intro: string; items: Array<DeckPoint & { value: string }> };
  process: {
    heading: string;
    intro: string;
    duration_note: string;
    problems: string[];
    stages: ProcessStage[];
    payoff: string[];
  };
  payoff: { heading: string; intro: string; items: string[] };
  kickoff: { heading: string; intro: string; steps: DeckPoint[] };
  cta: { heading: string; body: string; primary_label: string; secondary_label: string; primary_url: string; email: string };
}

export const PROPOSAL_CTA_URL = "https://cdsspace.pro/consultation";
export const PROPOSAL_CTA_EMAIL = "support@cdsspace.pro";

export const PROCESS_PROBLEMS = [
  "Unclear positioning",
  "Inconsistent brand experience",
  "Fragmented systems",
  "Poor customer experience",
  "Weak digital presence",
  "Difficult expansion",
  "Brand inconsistency",
] as const;

export const PROCESS_STAGES = [
  {
    step: "1. Discover",
    caption: "Understand Before We Build",
    summary: "We investigate your business, market, customers and existing brand ecosystem.",
    listLabel: "We Assess:",
    items: ["Business", "Market", "Customers", "Brand", "Digital", "Operations", "Competition"],
    output: "Transformation Diagnosis",
  },
  {
    step: "2. Define",
    caption: "Give The Brand Direction",
    summary: "We define where the brand should go and how it should compete.",
    listLabel: "We develop:",
    items: ["Positioning", "Strategy", "Architecture", "Messaging", "CX Strategy", "Market Entry", "Governance"],
    output: "Transformation Blueprint",
  },
  {
    step: "3. Build",
    caption: "Turn Strategy Into System",
    summary: "We transform the strategy into tangible brand systems and experiences.",
    listLabel: "We build:",
    items: ["Identity", "Digital Products", "Websites", "UI/UX", "Campaigns", "Design Systems", "Marketing Assets", "Brand Tools"],
    output: "Brand & Experience System",
  },
  {
    step: "4. Deploy",
    caption: "Put The Brand Into Motion",
    summary: "We coordinate implementation across markets, platforms and physical touchpoints.",
    listLabel: "We manage:",
    items: ["Digital Rollout", "Product Launches", "Campaigns", "Physical Rollout", "Production", "Vendors", "Market Implementation"],
    output: "Coordinated Brand Rollout",
  },
  {
    step: "5. Govern",
    caption: "Protect The Brand As It Grows",
    summary: "We create systems that keep the brand consistent, controlled and scalable.",
    listLabel: "We establish:",
    items: ["Brand Governance", "Design Systems", "Asset Management", "Approval Workflows", "Brand Audits", "Multi-Market Standards", "Continuous Optimisation"],
    output: "Brand Governance & Growth System",
  },
] as const;

export const PROCESS_PAYOFF = [
  "Stronger brand recognition",
  "Greater customer trust",
  "Consistent experiences",
  "Faster execution",
  "Better market positioning",
  "Reduced transformation risk",
  "Scalable brand infrastructure",
  "Greater commercial readiness",
] as const;

export const DEFAULT_PROCESS_NOTE =
  "The entire process takes about 4-6 weeks, except in cases where a different timeline is explicitly stated.";

export const DEFAULT_KICKOFF_STEPS: DeckPoint[] = [
  { title: "Opening discussions", detail: "You share the business, the challenges, and the ambitions behind this brief." },
  { title: "We build the big picture", detail: "Our team reviews the project, the people it must serve, and the result it needs to produce." },
  { title: "We define the scope", detail: "We recommend the right engagement and the roadmap that fits it." },
  { title: "We assemble the team", detail: "Strategy, creative, digital, and implementation specialists are aligned." },
  { title: "We begin delivery", detail: "Discover, Define, Build, Deploy, Govern - with you reviewing at each output." },
];

function text(value: unknown, max: number, fallback = "") {
  const cleaned = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
  return cleaned || fallback;
}

function paragraph(value: unknown, max: number, fallback = "") {
  const cleaned = typeof value === "string" ? value.trim().slice(0, max) : "";
  return cleaned || fallback;
}

// Lists are edited in place, so a list the editor emptied stays empty: the
// defaults only fill in when the list is missing altogether.
function stringList(value: unknown, max: number, itemMax: number, fallback: string[] = []) {
  if (!Array.isArray(value)) return fallback;
  return value.map((item) => text(item, itemMax)).filter(Boolean).slice(0, max);
}

function pointList(value: unknown, max: number, fallback: DeckPoint[] = []) {
  if (!Array.isArray(value)) return fallback;
  return value.flatMap((entry) => {
    const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const title = text(item.title, 160);
    if (!title) return [];
    return [{ title, detail: paragraph(item.detail, 900) }];
  }).slice(0, max);
}

/**
 * How many entries each editable list may hold, so a slide never runs out of
 * room. The editor hides "Add" once a list is full.
 */
export const DECK_LIST_LIMITS: Record<string, number> = {
  "who_we_are.body": 4,
  "big_picture.outcomes": 4,
  "rewind.problems": 6,
  "opportunities.items": 4,
  "process.problems": 10,
  "process.stages.items": 10,
  "process.payoff": 10,
  "payoff.items": 10,
  "kickoff.steps": 5,
};

/** The limit for a list path; stage item lists share one limit. */
export function deckListLimit(path: string) {
  return DECK_LIST_LIMITS[path.replace(/^process\.stages\.\d+\.items$/, "process.stages.items")] ?? 10;
}

function defaultProcessStages(): ProcessStage[] {
  return PROCESS_STAGES.map((stage) => ({
    step: stage.step,
    caption: stage.caption,
    summary: stage.summary,
    list_label: stage.listLabel,
    items: [...stage.items],
    output: stage.output,
  }));
}

function processStages(value: unknown, fallback: ProcessStage[]): ProcessStage[] {
  if (!Array.isArray(value) || value.length !== fallback.length) return fallback;
  return value.map((entry, index) => {
    const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
    const base = fallback[index];
    return {
      step: text(item.step, 60, base.step),
      caption: text(item.caption, 80, base.caption),
      summary: paragraph(item.summary, 300, base.summary),
      list_label: text(item.list_label, 60, base.list_label),
      items: stringList(item.items, DECK_LIST_LIMITS["process.stages.items"], 80, base.items),
      output: text(item.output, 120, base.output),
    };
  });
}

/**
 * The Christmas corporate gifting offer.
 *
 * Written out in full rather than generated, because the numbers in it are a
 * commercial commitment. The discount tiers are the approved ones and a model
 * must never be in a position to round 26% to 25% or invent a tier that does
 * not exist, so nothing here is left to one. The brand name is the only thing
 * that varies, and the person raising the proposal can edit any of it before
 * it goes out.
 */
export const XMAS_DISCOUNT_TIERS = [
  { quantity: "100 pieces", discount: "25% off" },
  { quantity: "200 pieces", discount: "26% off" },
  { quantity: "500 pieces", discount: "27% off" },
  { quantity: "1,000 pieces", discount: "28% off" },
  { quantity: "5,000 pieces", discount: "29% off" },
  { quantity: "10,000 pieces", discount: "30% off" },
] as const;

export const XMAS_ITEMS = [
  "Table calendars",
  "Branded journals",
  "Water flasks",
  "T-shirts and caps",
  "Tote bags",
  "Mugs",
  "Notepads",
  "Corporate gift boxes",
  "Greeting cards",
  "Pens and keyholders",
] as const;

/**
 * The five steps of a gifting order.
 *
 * The standard deck's stages describe a brand transformation, which is the
 * wrong thing to tell somebody ordering five hundred calendars: the table
 * would promise them market entry research and brand governance. Same table,
 * same five columns, the work that is actually done.
 */
const XMAS_STAGES: ProcessStage[] = [
  {
    step: "1. Choose",
    caption: "Pick The Right Items",
    summary: "We work out who the gifts are for and which items those people will actually keep and use.",
    list_label: "We agree:",
    items: ["Recipients", "Quantities", "Items", "Budget", "Timeline"],
    output: "Agreed Gift List",
  },
  {
    step: "2. Design",
    caption: "Put Your Brand On It",
    summary: "Your identity is applied to each item, along with the greeting or offer that travels with it.",
    list_label: "We design:",
    items: ["Item Branding", "Greeting Card", "Packaging", "Campaign Message", "QR Or Offer"],
    output: "Approved Artwork",
  },
  {
    step: "3. Produce",
    caption: "Make It Properly",
    summary: "Printing, embroidery and finishing, run at the quantity and quality agreed.",
    list_label: "We produce:",
    items: ["Printing", "Embroidery", "Branding", "Finishing", "Bulk Production"],
    output: "Finished Merchandise",
  },
  {
    step: "4. Check",
    caption: "Before Anything Ships",
    summary: "Every batch is inspected against the approved artwork and the agreed specification.",
    list_label: "We check:",
    items: ["Colour Accuracy", "Print Quality", "Item Condition", "Counts", "Packing"],
    output: "Quality Checked Order",
  },
  {
    step: "5. Deliver",
    caption: "Into The Right Hands",
    summary: "Packed, coordinated and delivered to the addresses you give us, in time for the season.",
    list_label: "We manage:",
    items: ["Packaging", "Labelling", "Delivery", "Scheduling", "Handover"],
    output: "Delivered Christmas Package",
  },
];

export function christmasDeck(brandName: string, title: string): ProposalDeck {
  const company = brandName.trim() || "your business";
  return {
    cover: {
      title: title || "Christmas corporate branding and gifting",
      subtitle: "Give your customers something that keeps working long after the season ends",
      prepared_for: company,
    },
    who_we_are: {
      heading: "Who We Are",
      body: [
        "CDS Space is a full-service branding agency. We design and produce brand systems, printed work and branded merchandise, and we manage the whole run from the first sketch to the delivery of the finished order.",
        `For ${company}, that means one team accountable for the Christmas package end to end: what to give, how it should look, how it is produced, and what message travels with it.`,
      ],
    },
    big_picture: {
      heading: "The Big Picture",
      intro: "Most Christmas spending disappears the moment the season does. A useful branded item does not.",
      outcomes: [
        { title: "It stays in the room", detail: "A calendar can sit on a desk for a year. A journal goes into meetings. A flask travels every day. Your name goes with them." },
        { title: "It reaches where your team cannot", detail: "Branded items carry your identity into offices, homes and workspaces no sales visit was ever going to reach." },
        { title: "It is remembered as a gift, not an advert", detail: "Something useful is kept and used. That is a different kind of attention from anything bought by the impression." },
      ],
    },
    rewind: {
      heading: "Rewind",
      intro: "First, the problem with most seasonal spending.",
      problems: [
        "Adverts, flyers, promotions and campaigns stop working the day the campaign ends.",
        "A generic gift is appreciated, then forgotten, and carries nothing back to the business that sent it.",
        "Gifts chosen late are chosen on what is available rather than on what the customer will actually keep.",
      ],
    },
    opportunities: {
      heading: "Give With Intention",
      intro: "The item gets you into the room. The message that travels with it gives the customer a reason to act.",
      items: [
        { title: "Appreciation and a reason to return", detail: "A greeting that thanks the customer for the year, carrying a New Year offer they can use.", value: "Retention" },
        { title: "A route to a larger order", detail: "Introduce the next service up, or a more accessible option for customers not ready for the premium one.", value: "Upsell and downsell" },
        { title: "An introduction you did not have to buy", detail: "A referral offer turns a satisfied customer into the person who makes the introduction.", value: "Referrals" },
        { title: "A measurable next step", detail: "A QR code, a catalogue or a named contact, so the gift ends somewhere you can count.", value: "Call to action" },
      ],
    },
    process: {
      heading: "Our Process",
      intro: `From choosing the right items to delivering the finished order for ${company}.`,
      duration_note: "Christmas production runs to a fixed calendar. Bulk orders need to be confirmed early enough for production, branding and delivery before the season.",
      problems: [...XMAS_ITEMS],
      stages: XMAS_STAGES.map((stage) => ({ ...stage, items: [...stage.items] })),
      payoff: [
        "Visibility after Christmas",
        "Stronger brand recall",
        "Closer client relationships",
        "Repeat business",
        "Customer retention",
        "Referral opportunities",
        "Goodwill with staff and partners",
        "A reason to make contact again",
      ],
    },
    payoff: {
      heading: "The Christmas Offer",
      intro: "Up to 30% off qualifying bulk orders on selected Christmas gifts and branded merchandise.",
      items: XMAS_DISCOUNT_TIERS.map((tier) => `${tier.quantity}: ${tier.discount}`),
    },
    kickoff: {
      heading: "Kickoff",
      intro: "Five steps, usually settled in one or two conversations.",
      steps: [
        { title: "Tell us who it is for", detail: "Customers, staff, partners or all three, and roughly how many of each." },
        { title: "We recommend the items", detail: "What suits those recipients, what carries your branding well, and what the quantity makes sensible." },
        { title: "We design the branding", detail: "Your identity applied to each item, plus the greeting, offer or card that travels with it." },
        { title: "We produce and check", detail: "Printing, embroidery, finishing and quality control before anything is packed." },
        { title: "We pack and deliver", detail: "Packaged, coordinated and delivered to the addresses you give us." },
      ],
    },
    cta: {
      heading: "Let us build your Christmas package",
      body: "Tell us the quantity and who it is for, and we will come back with the items, the branding and the price. We respond within one business day.",
      primary_label: "Schedule a meeting",
      secondary_label: "Respond by email",
      primary_url: PROPOSAL_CTA_URL,
      email: PROPOSAL_CTA_EMAIL,
    },
  };
}

export function emptyDeck(brandName: string, focusArea: string, title: string, kind: ProposalKind = "standard"): ProposalDeck {
  if (kind === "xmas") return christmasDeck(brandName, title);
  const cleanedFocus = focusArea.replace(/\s+/g, " ").trim();
  const focusSentence = cleanedFocus.match(/^[^.!?]+[.!?]?/)?.[0]?.slice(0, 180) || "the agreed project";
  const projectFocus = focusSentence.replace(/[.!?]+$/, "");
  return {
    cover: {
      title: title || `${brandName} project proposal`,
      subtitle: `A focused plan for ${projectFocus}`,
      prepared_for: brandName,
    },
    who_we_are: {
      heading: "Who We Are",
      body: [
        "CDS Space is a full-service branding agency. We design and build brand systems, digital products, and physical brand experiences for founders and teams whose brand needs to keep up with how fast they are scaling.",
        `For ${brandName}, that means one team accountable for ${projectFocus} end to end, from defining the right outcome to delivering and embedding the work.`,
      ],
    },
    big_picture: {
      heading: "The Big Picture",
      intro: `What ${brandName} should be able to achieve through ${projectFocus}.`,
      outcomes: [
        { title: "A clear definition of success", detail: "The team shares one practical view of what this project must accomplish and for whom." },
        { title: "A fit-for-purpose result", detail: `The work is shaped around ${brandName}'s actual priorities rather than a generic solution.` },
        { title: "Value that lasts beyond delivery", detail: "The outputs are usable, adoptable, and supported by clear ownership and next steps." },
      ],
    },
    rewind: {
      heading: "Rewind",
      intro: "First, let us talk about the problem.",
      problems: [
        "The purpose, audience, and success criteria need to be aligned before delivery begins.",
        "The scope must translate the project ambition into clear, usable outputs.",
        "Ownership, adoption, and the next stage of the work need to be designed into the engagement.",
      ],
    },
    opportunities: {
      heading: "The Opportunities",
      intro: "What is currently being left on the table, and what becomes available once this is fixed.",
      items: [
        { title: "Sharper project decisions", detail: "A shared objective makes it easier to prioritise effort and avoid work that does not serve the outcome.", value: "Clearer scope" },
        { title: "Stronger adoption", detail: "Outputs designed around the people who will use them are more likely to become part of everyday work.", value: "Practical uptake" },
        { title: "A credible next stage", detail: "Clear handover and success criteria give the team a sound basis for measuring and extending the work.", value: "Sustainable value" },
      ],
    },
    process: {
      heading: "Our Process",
      intro: `A structured path from ${projectFocus} to implementation and adoption.`,
      duration_note: DEFAULT_PROCESS_NOTE,
      problems: [...PROCESS_PROBLEMS],
      stages: defaultProcessStages(),
      payoff: [...PROCESS_PAYOFF],
    },
    payoff: {
      heading: "The Payoff",
      intro: `Practical value from delivering ${projectFocus} well.`,
      items: [
        "A shared definition of the project's purpose and success",
        "A scope shaped around the real organisational need",
        "Outputs designed for the people who will use them",
        "Clearer ownership and faster project decisions",
        "A practical route from strategy into implementation",
        "Consistent delivery across the agreed touchpoints",
        "Guidance that supports adoption after handover",
        "A credible foundation for the project's next stage",
      ],
    },
    kickoff: {
      heading: "Kickoff",
      intro: "Five simple steps, concluded in one to two meetings.",
      steps: DEFAULT_KICKOFF_STEPS.map((step) => ({ ...step })),
    },
    cta: {
      heading: "Let us get started",
      body: "Pick a time that works and we will walk through the scope together. We respond within one business day.",
      primary_label: "Schedule a meeting",
      // The reader who wants to ask something before booking a time. Held on
      // the deck rather than in the markup so it is translated with the rest
      // of the proposal and can be reworded per proposal.
      secondary_label: "Respond by email",
      primary_url: PROPOSAL_CTA_URL,
      email: PROPOSAL_CTA_EMAIL,
    },
  };
}

// Accepts partial or untrusted deck input (AI output or an editor payload) and
// returns a complete deck, falling back to the defaults section by section.

/**
 * The two columns of the process table that belong to the client.
 *
 * Steps 1 to 5 are how CDS Space works and are the same on every proposal.
 * "The Problem" and "The Payoff" are not: they are this company's problem and
 * this company's payoff, and a reader who recognises the same seven bullets
 * they saw in someone else's proposal stops reading the rest. So whenever the
 * canned list would be shown, it is replaced by chips drawn from the slides
 * that were written about this client.
 */
const CANNED_PROCESS_PROBLEMS = new Set(PROCESS_PROBLEMS.map((entry) => entry.toLowerCase()));
const CANNED_PROCESS_PAYOFF = new Set(PROCESS_PAYOFF.map((entry) => entry.toLowerCase()));

/**
 * The first idea in a sentence, short enough to sit in a table cell.
 *
 * A table cell cannot hold a sentence, and a sentence chopped at a word count
 * reads worse than no chip at all: "Site does not declare a modern" is not
 * something to put in front of a client. So the cut is made at a clause
 * boundary where there is one, and otherwise at the last word that can end a
 * phrase. A fragment that still dangles is dropped rather than shown.
 */
const DANGLING_WORD = /^(?:a|an|the|and|or|but|of|to|in|on|for|with|that|which|due|by|from|is|are|was|were|does|do|not|no|more|less|real|your|their|its|our|this|these|those|as|at|into|over|across|through|than|very|most|some|any|all)$/i;

function chipFrom(sentence: string, maxWords = 6) {
  const clause = String(sentence || "")
    .split(/[.;:]|,\s(?:which|so|and|resulting|leading|making|causing)\b|\s(?:which|so that|because|resulting in|leading to)\s/i)[0]
    .replace(/^(?:a|an|the|their|its|this|there is|there are|no)\s+/i, "")
    .replace(/\s+/g, " ")
    .replace(/[,\-\u2013]+$/, "")
    .trim();
  if (!clause) return "";

  const words = clause.split(" ");
  // Nothing is truncated. Cutting a sentence to a word count is what produces
  // "Site does not declare a modern", and a fragment in a table cell is worse
  // than one chip fewer. A clause that does not already fit is passed over,
  // and the writer is asked for proper labels instead.
  if (words.length > maxWords || words.length < 2) return "";
  while (words.length > 2 && DANGLING_WORD.test(words[words.length - 1])) words.pop();
  if (words.length < 2) return "";

  const chip = words.join(" ").replace(/[,\-]$/, "");
  return chip.charAt(0).toUpperCase() + chip.slice(1);
}

function isCanned(list: string[], canned: Set<string>) {
  if (!list.length) return true;
  const matches = list.filter((entry) => canned.has(entry.trim().toLowerCase())).length;
  // A majority drawn from the stock list means the stock list is what a reader
  // sees, whether or not a line or two was edited.
  return matches >= Math.ceil(list.length / 2);
}

/**
 * Chips for one of the two client columns, preferring what was written about
 * this client and falling back to the stock list only when there is nothing
 * client-specific to draw on at all.
 */
function clientProcessColumn(written: string[], source: string[], canned: readonly string[], cannedSet: Set<string>, limit: number) {
  if (written.length && !isCanned(written, cannedSet)) return written;
  const derived: string[] = [];
  for (const entry of source) {
    const chip = chipFrom(entry);
    if (!chip || chip.length < 4) continue;
    if (derived.some((existing) => existing.toLowerCase() === chip.toLowerCase())) continue;
    derived.push(chip);
    if (derived.length >= limit) break;
  }
  return derived.length >= 3 ? derived : [...canned];
}

export function normalizeDeck(
  value: unknown,
  context: { brandName: string; focusArea: string; title: string; kind?: ProposalKind },
): ProposalDeck {
  // The fallbacks a half-filled deck lands on have to match the kind, or a
  // Christmas proposal missing one section would quietly grow a slide of
  // standard agency copy.
  const base = emptyDeck(context.brandName, context.focusArea, context.title, proposalKind(context.kind));
  const input = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
  const section = (key: string) => (input[key] && typeof input[key] === "object" && !Array.isArray(input[key]) ? input[key] as Record<string, unknown> : {});

  const cover = section("cover");
  const who = section("who_we_are");
  const big = section("big_picture");
  const rewind = section("rewind");
  const opportunities = section("opportunities");
  const process = section("process");
  const payoff = section("payoff");
  const kickoff = section("kickoff");
  const cta = section("cta");

  // The two client-written sections are normalised first, because the process
  // table's own columns are drawn from them when nothing better was supplied.
  const normalizedRewindProblems = stringList(rewind.problems, DECK_LIST_LIMITS["rewind.problems"], 600, base.rewind.problems);
  const storedPayoffItems = stringList(payoff.items, DECK_LIST_LIMITS["payoff.items"], 200, base.payoff.items);

  const processPayoffColumn = clientProcessColumn(
    stringList(process.payoff, DECK_LIST_LIMITS["process.payoff"], 80, []),
    storedPayoffItems,
    PROCESS_PAYOFF,
    CANNED_PROCESS_PAYOFF,
    DECK_LIST_LIMITS["process.payoff"],
  );

  // The payoff slide is the client's payoff too. Where a deck carries the
  // stock seven there instead, the client-specific labels stand in: terser
  // than a written slide, but about this company rather than about nobody.
  const normalizedPayoffItems = isCanned(storedPayoffItems, CANNED_PROCESS_PAYOFF)
      && !isCanned(processPayoffColumn, CANNED_PROCESS_PAYOFF)
    ? processPayoffColumn
    : storedPayoffItems;

  const opportunityItems = Array.isArray(opportunities.items)
    ? (opportunities.items as unknown[]).flatMap((entry) => {
      const item = entry && typeof entry === "object" ? entry as Record<string, unknown> : {};
      const title = text(item.title, 160);
      if (!title) return [];
      return [{ title, detail: paragraph(item.detail, 900), value: text(item.value, 120) }];
    }).slice(0, DECK_LIST_LIMITS["opportunities.items"])
    : [];

  return {
    cover: {
      title: text(cover.title, 220, base.cover.title),
      subtitle: text(cover.subtitle, 220, base.cover.subtitle),
      prepared_for: text(cover.prepared_for, 180, base.cover.prepared_for),
    },
    who_we_are: {
      heading: text(who.heading, 90, base.who_we_are.heading),
      body: stringList(who.body, DECK_LIST_LIMITS["who_we_are.body"], 1200, base.who_we_are.body),
    },
    big_picture: {
      heading: text(big.heading, 90, base.big_picture.heading),
      intro: paragraph(big.intro, 1200, base.big_picture.intro),
      outcomes: pointList(big.outcomes, DECK_LIST_LIMITS["big_picture.outcomes"], base.big_picture.outcomes),
    },
    rewind: {
      heading: text(rewind.heading, 90, base.rewind.heading),
      intro: paragraph(rewind.intro, 1600, base.rewind.intro),
      problems: normalizedRewindProblems,
    },
    opportunities: {
      heading: text(opportunities.heading, 90, base.opportunities.heading),
      intro: paragraph(opportunities.intro, 1200, base.opportunities.intro),
      items: Array.isArray(opportunities.items) ? opportunityItems : base.opportunities.items,
    },
    process: {
      heading: text(process.heading, 90, base.process.heading),
      intro: paragraph(process.intro, 600, base.process.intro),
      duration_note: paragraph(process.duration_note, 600, base.process.duration_note),
      // The client's own problem and payoff, never the stock seven.
      problems: clientProcessColumn(
        stringList(process.problems, DECK_LIST_LIMITS["process.problems"], 80, []),
        normalizedRewindProblems,
        PROCESS_PROBLEMS,
        CANNED_PROCESS_PROBLEMS,
        DECK_LIST_LIMITS["process.problems"],
      ),
      // The five steps are the method and do not vary by client, so they are
      // taken from the definition rather than from whatever a stored deck or a
      // model happens to carry.
      stages: defaultProcessStages(),
      payoff: processPayoffColumn,
    },
    payoff: {
      heading: text(payoff.heading, 90, base.payoff.heading),
      intro: paragraph(payoff.intro, 900, base.payoff.intro),
      items: normalizedPayoffItems,
    },
    kickoff: {
      heading: text(kickoff.heading, 90, base.kickoff.heading),
      intro: paragraph(kickoff.intro, 900, base.kickoff.intro),
      steps: pointList(kickoff.steps, DECK_LIST_LIMITS["kickoff.steps"], base.kickoff.steps),
    },
    cta: {
      heading: text(cta.heading, 120, base.cta.heading),
      body: paragraph(cta.body, 900, base.cta.body),
      primary_label: text(cta.primary_label, 60, base.cta.primary_label),
      secondary_label: text(cta.secondary_label, 60, base.cta.secondary_label),
      primary_url: PROPOSAL_CTA_URL,
      email: PROPOSAL_CTA_EMAIL,
    },
  };
}

export const PROPOSAL_STAGES = [
  { key: "draft", label: "Draft", hint: "Being written" },
  { key: "ready", label: "Ready", hint: "Approved to send" },
  { key: "sent", label: "Sent", hint: "With the client" },
  { key: "viewed", label: "Viewed", hint: "Client opened it" },
  { key: "negotiation", label: "Negotiation", hint: "Scope and terms" },
  { key: "won", label: "Won", hint: "Signed" },
  { key: "lost", label: "Lost", hint: "Closed out" },
] as const;

export type ProposalStage = typeof PROPOSAL_STAGES[number]["key"];

/* ------------------------------------------------------------------ */
/*  Deck artwork                                                      */
/* ------------------------------------------------------------------ */

/**
 * Deck artwork, shared by the web deck and the PDF export so both surfaces show
 * the same illustration in the same place.
 *
 * Two kinds of source:
 *
 *  - Standalone illustrations in /public/proposal-svg. These are the artwork on
 *    its own, with no slide chrome, so they are drawn whole and letterboxed into
 *    their box. `w`/`h` are the file's natural viewBox size and are what keeps
 *    the aspect ratio honest on both surfaces.
 *  - A `crop` window into one of the full 1920x1080 slide exports in
 *    /public/proposal, for artwork we do not have standalone. Those exports
 *    carry their own "partner with us" bar and page-number badge across the
 *    bottom, so a window that reaches into that band renders a second footer
 *    and a second page number on top of ours. ART_SAFE_BOTTOM is where that
 *    band begins; keep `y + h` at or above it.
 */
export const ART_SAFE_BOTTOM = 862;

export const SLIDE_SOURCE_WIDTH = 1920;
export const SLIDE_SOURCE_HEIGHT = 1080;

export interface ProposalArtSource {
  /** Path under /public, including the directory. */
  src: string;
  /** Natural width of the drawn artwork. */
  w: number;
  /** Natural height of the drawn artwork. */
  h: number;
  /** Set only for artwork cropped out of a full slide export. */
  crop?: { x: number; y: number };
}

export const PROPOSAL_ART = {
  // Cropped from a full slide export; the window stops at ART_SAFE_BOTTOM.
  worldMap: { src: "proposal/Proposal-01.svg", w: 1920, h: 532, crop: { x: 0, y: 330 } },
  // Standalone artwork, drawn whole - no slide chrome, so no stray page number.
  people: { src: "proposal-svg/Assets 01.svg", w: 1052, h: 926 },
  puzzle: { src: "proposal-svg/Assets 02.svg", w: 1134, h: 1173 },
  flag: { src: "proposal-svg/Assets 03.svg", w: 1049, h: 1059 },
  keyhole: { src: "proposal-svg/Assets 04.svg", w: 602, h: 915 },

  // The Christmas set. Same blue as the standard deck, so the two kinds sit
  // beside each other without the seasonal one looking like a different
  // company. Dimensions are each file's own viewBox: the art is letterboxed
  // into its box and never stretched, so these have to be right.
  xmasGiftCouple: { src: "proposal-xmas/gift-couple.svg", w: 860, h: 1171 },
  xmasGrowthCurve: { src: "proposal-xmas/growth-curve.svg", w: 716, h: 587 },
  xmasPackingGifts: { src: "proposal-xmas/packing-gifts.svg", w: 672, h: 687 },
  xmasThankYouStar: { src: "proposal-xmas/thank-you-star.svg", w: 561, h: 561 },
  xmasCarryingGift: { src: "proposal-xmas/carrying-gift.svg", w: 681, h: 619 },
  xmasStarReach: { src: "proposal-xmas/star-reach.svg", w: 442, h: 697 },
  xmasNewYearClock: { src: "proposal-xmas/new-year-clock.svg", w: 550, h: 673 },
  xmasGiftHandover: { src: "proposal-xmas/gift-handover.svg", w: 938, h: 732 },
} as const satisfies Record<string, ProposalArtSource>;

/**
 * Where artwork goes, rather than which file goes there.
 *
 * The slides ask for a slot and the kind decides the file, so a seasonal deck
 * needs no changes in the renderer and the PDF cannot drift from the web. The
 * cover slot is the one exception worth noting: the standard cover is a
 * cropped world map that spans the full width, and the Christmas cover is a
 * standalone figure, so the cover slide sizes its box per kind.
 */
export type ArtSlot = "cover" | "whoWeAre" | "bigPicture" | "opportunities" | "payoff";

export const ART_SLOTS: Record<ProposalKind, Record<ArtSlot, ProposalArtKey | null>> = {
  standard: {
    cover: "worldMap",
    whoWeAre: "flag",
    bigPicture: "people",
    opportunities: "puzzle",
    payoff: "keyhole",
  },
  xmas: {
    cover: "xmasGiftHandover",
    whoWeAre: "xmasGiftCouple",
    // No side art. The Christmas big-picture slide is the one page where the
    // figure crowded the copy instead of supporting it, so it runs plain.
    bigPicture: null,
    opportunities: "xmasPackingGifts",
    payoff: "xmasCarryingGift",
  },
};

export function artFor(kind: ProposalKind, slot: ArtSlot): ProposalArtKey | null {
  return ART_SLOTS[kind][slot];
}

/**
 * The first and last columns of the process table.
 *
 * The five middle steps are how CDS Space works and never change. The outer
 * two are the client's situation, and a Christmas order is not a transformation
 * problem, so naming them "The Problem" there would be wrong.
 */
export const PROCESS_COLUMN_LABELS: Record<ProposalKind, { first: string; last: string }> = {
  standard: { first: "The Problem", last: "The Payoff" },
  xmas: { first: "What We Produce", last: "What You Gain" },
};

/**
 * Colours of the "Our Process" table, from the approved design
 * (public/transform.svg): one header and body fill per column, The Problem
 * first and The Payoff last. The table is set as live text rather than the
 * artwork itself, because the artwork's outlined type is too small to read
 * once the table is fitted to a slide.
 */
export const PROCESS_TABLE_COLORS = {
  headers: ["#0050DB", "#B3CAFF", "#FFFFFF", "#E6EEFB", "#CCDCF8", "#B3CAFF", "#0050DB"],
  bodies: ["#E6EEFB", "#FFFFFF", "#E6EEFB", "#FFFFFF", "#E6EEFB", "#FFFFFF", "#E6EEFB"],
  text: "#1E1E1E",
  accent: "#407BFF",
} as const;

export type ProposalArtKey = keyof typeof PROPOSAL_ART;

/**
 * Sets one text field inside a deck by dotted path ("big_picture.outcomes.1.title").
 *
 * The presentation view edits the deck in place, so it needs to write a single
 * value without knowing the shape around it. Every level is copied rather than
 * mutated, so React sees a new object and the autosave notices the change.
 */
export function setDeckValue(deck: ProposalDeck, path: string, value: unknown): ProposalDeck {
  const keys = path.split(".").filter(Boolean);
  if (!keys.length) return deck;

  const write = (node: unknown, index: number): unknown => {
    const key = keys[index];
    const last = index === keys.length - 1;
    if (Array.isArray(node)) {
      const position = Number(key);
      if (!Number.isInteger(position) || position < 0 || position >= node.length) return node;
      const copy = node.slice();
      copy[position] = last ? value : write(copy[position], index + 1);
      return copy;
    }
    if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (!(key in record)) return node;
      return { ...record, [key]: last ? value : write(record[key], index + 1) };
    }
    return node;
  };

  return write(deck, 0) as ProposalDeck;
}

/** The value at a dotted path, or undefined. */
export function getDeckValue(deck: ProposalDeck, path: string): unknown {
  return path.split(".").filter(Boolean).reduce<unknown>((node, key) => {
    if (Array.isArray(node)) return node[Number(key)];
    return node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined;
  }, deck);
}

/** Inserts `item` into the list at `path` at `index`, within the list's limit. */
export function insertDeckItem(deck: ProposalDeck, path: string, index: number, item: unknown): ProposalDeck {
  const list = getDeckValue(deck, path);
  if (!Array.isArray(list) || list.length >= deckListLimit(path)) return deck;
  const position = Math.max(0, Math.min(index, list.length));
  return setDeckValue(deck, path, [...list.slice(0, position), item, ...list.slice(position)]);
}

/** Removes the entry at `index` from the list at `path`. */
export function removeDeckItem(deck: ProposalDeck, path: string, index: number): ProposalDeck {
  const list = getDeckValue(deck, path);
  if (!Array.isArray(list) || index < 0 || index >= list.length) return deck;
  return setDeckValue(deck, path, list.filter((_, position) => position !== index));
}
