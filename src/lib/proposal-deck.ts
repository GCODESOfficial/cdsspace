// Shared landscape proposal deck model. Used by the generator, the editor,
// the public proposal page, and the PDF renderer so every surface renders the
// same nine slides in the same order.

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

export function emptyDeck(brandName: string, focusArea: string, title: string): ProposalDeck {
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

export function normalizeDeck(value: unknown, context: { brandName: string; focusArea: string; title: string }): ProposalDeck {
  const base = emptyDeck(context.brandName, context.focusArea, context.title);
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
} as const satisfies Record<string, ProposalArtSource>;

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
