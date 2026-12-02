import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";
import { chatComplete, type ChatMessage } from "@/lib/ai/openai";

/**
 * Is this website professionally designed?
 *
 * The older rating only looked for old code, so clean markup under a dated
 * design scored 100 and read "modern". This rates what a visitor actually gets,
 * in two parts:
 *
 *  - Measured on the rendered page, against published rules: text contrast of
 *    4.5:1, or 3:1 for large text (Material 3, WCAG 2.2), body line height near
 *    1.5 (Material 3 type), one H1 and no skipped heading levels (Material 3
 *    structure), 24px pointer targets (WCAG 2.5.8), and no sideways scrolling
 *    on a phone. These are facts that can be pointed at.
 *  - A visual review of desktop and phone screenshots against the same
 *    standards plus Nielsen's heuristics: hierarchy, typography, layout,
 *    imagery, navigation and how current it looks. Every mark has to name what
 *    was seen.
 *
 * "Modern" has to be earned: a site that has not been reviewed reads "unknown",
 * because clean code says nothing about how it looks. Old code can still pull a
 * rating down, since a good-looking page on long-dead technology is a real
 * finding, but clean code cannot lift one.
 */

/** Taken from one rendered page, at one screen size. See prospect-design-render.ts. */
export type PageMeasurements = {
  textElements: number;
  contrastChecked: number;
  contrastFailures: number;
  worstContrast: number | null;
  paragraphs: number;
  allCapsParagraphs: number;
  badLineHeight: number;
  smallBodyText: number;
  overflowsSideways: boolean;
  targets: number;
  smallTargets: number;
  h1Count: number;
  skippedHeadingLevels: boolean;
  hasLandmarks: boolean;
  fontFamilies: number;
  fontSizes: number;
  stretchedImages: number;
  title: string;
};

export type DesignCriterion = { key: string; label: string; score: number; evidence: string };

export type DesignReview = {
  design_score: number;
  measured_score: number;
  vision_score: number;
  criteria: DesignCriterion[];
  measured_findings: string[];
  summary: string;
  model: string;
  code_score?: number;
};

const CRITERIA: Array<{ key: string; label: string; guide: string }> = [
  { key: "hierarchy", label: "Visual hierarchy", guide: "Is it obvious within seconds what this company does and what to look at first? One clear focal point and a sized, ordered reading path (Material 3 structure)." },
  { key: "typography", label: "Typography", guide: "A deliberate type scale with distinct roles, comfortable line height, readable body text. Paragraphs set in all capitals, cramped or mismatched fonts score low (Material 3 type)." },
  { key: "colour", label: "Colour and contrast", guide: "A restrained, intentional palette. Text clearly readable. Text laid over busy or washed-out imagery scores low (Material 3 colour, WCAG contrast)." },
  { key: "layout", label: "Layout and spacing", guide: "A consistent grid, aligned edges, even rhythm and generous negative space that groups related things. Floating, overlapping or scattered elements score low (Material 3 layout)." },
  { key: "imagery", label: "Imagery", guide: "Sharp, purposeful, professionally art-directed images. Blurry or stretched images, cut-outs scattered as decoration, clip-art badges and tired stock photos score low." },
  { key: "user_flow", label: "Navigation and user flow", guide: "Clear navigation labels and one obvious primary action. Competing buttons, missing calls to action and crowded menus score low (Nielsen heuristics, Material 3 button emphasis)." },
  { key: "polish", label: "Components and polish", guide: "Do buttons, cards and icons look like one coherent, current system? Skeuomorphic gradients and bevels, heavy shadows and mismatched component styles score low. Does it hold together on the phone screenshot?" },
  { key: "currency", label: "Looks current", guide: "Would a design-literate visitor believe this was designed in the last few years, or does it read as an old template?" },
];

const clamp = (value: number, low = 0, high = 100) => Math.max(low, Math.min(high, value));

/**
 * The measured half. Each rule only costs points when the page clearly breaks
 * it, and each carries a sentence that says exactly what was measured.
 */
export function scoreMeasurements(desktop: PageMeasurements, mobile: PageMeasurements): { score: number; findings: string[]; overflow: boolean } {
  let score = 100;
  const findings: string[] = [];
  const penalise = (points: number, finding?: string) => { score -= points; if (finding) findings.push(finding); };
  const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

  const contrast = share(desktop.contrastFailures, desktop.contrastChecked);
  if (desktop.contrastChecked >= 8 && contrast > 0.1) {
    penalise(Math.round(clamp(contrast * 60, 6, 20)), `${desktop.contrastFailures} of ${desktop.contrastChecked} text elements fall below the WCAG contrast minimum${desktop.worstContrast ? `, the lowest at ${desktop.worstContrast}:1` : ""}.`);
  }
  if (desktop.allCapsParagraphs > 0) {
    penalise(share(desktop.allCapsParagraphs, desktop.paragraphs) > 0.3 ? 15 : 10, `${desktop.allCapsParagraphs === 1 ? "A paragraph is" : `${desktop.allCapsParagraphs} paragraphs are`} set entirely in capitals, which is slower to read.`);
  }
  if (desktop.paragraphs >= 3 && share(desktop.badLineHeight, desktop.paragraphs) > 0.25) {
    penalise(8, `Body text line height is outside the comfortable range on ${desktop.badLineHeight} of ${desktop.paragraphs} paragraphs.`);
  }
  if (mobile.paragraphs >= 3 && share(mobile.smallBodyText, mobile.paragraphs) > 0.25) {
    penalise(8, "Body text is under 14px on a phone.");
  }
  if (mobile.overflowsSideways) penalise(15, "The page scrolls sideways on a phone-sized screen.");
  if (mobile.targets >= 5 && share(mobile.smallTargets, mobile.targets) > 0.25) {
    penalise(10, `${mobile.smallTargets} of ${mobile.targets} links and buttons are under the 24px minimum tap size on a phone.`);
  }
  if (desktop.stretchedImages > 0) {
    penalise(10, `${desktop.stretchedImages === 1 ? "An image near the top of the page is" : `${desktop.stretchedImages} images near the top of the page are`} displayed larger than the file's resolution, so ${desktop.stretchedImages === 1 ? "it looks" : "they look"} soft.`);
  }
  // Structure and type-system signals count, but they are not things a client
  // would recognise from looking at their site, so they carry no sentence.
  if (desktop.h1Count !== 1) penalise(4);
  if (desktop.skippedHeadingLevels) penalise(3);
  if (!desktop.hasLandmarks) penalise(3);
  if (desktop.fontFamilies > 3) penalise(6);
  if (desktop.fontSizes > 12) penalise(6);

  return { score: clamp(score), findings, overflow: mobile.overflowsSideways };
}

const REVIEW_MODEL = process.env.OPENAI_DESIGN_REVIEW_MODEL || "gpt-4.1";

/**
 * The visual half. Null when the screenshots show no real page (a cookie wall,
 * a bot check, a blank or parked page) or the review could not be completed:
 * that is "we did not see it", never a mark against the company.
 */
export async function reviewScreenshots(input: {
  companyName: string;
  industry?: string | null;
  country?: string | null;
  url: string;
  desktopJpeg: Buffer;
  mobileJpeg: Buffer;
}): Promise<{ score: number; criteria: DesignCriterion[]; summary: string; model: string } | { siteMismatch: string } | null> {
  const system = [
    "You are a senior product designer reviewing a company's public website from screenshots: the first image is the desktop top of page, the second is a phone.",
    "Judge craft against Material Design 3, WCAG 2.2 and Nielsen's usability heuristics. Be a demanding but fair professional. Being clean-coded or functional is not the same as being well designed.",
    "Calibration: 9-10 is best-in-class, the level of Stripe, Linear or Apple. 7-8 is a professionally designed, contemporary site. 5-6 is a competent but generic template. 3-4 is dated or visibly amateur. 0-2 is badly broken or very old.",
    "Most company websites are not well designed, so most should land between 3 and 6. Reserve 7 and above for work a design team would be proud to show. Do not give credit for merely being clear or functional.",
    "These are marks of a dated or amateur site. Each one you can see must hold the relevant criterion at 4 or below: paragraphs or long headlines in all capitals; product cut-outs scattered over a flat colour as decoration; a faded, blurred or heavily tinted image behind the text; gradient, bevelled or glossy buttons; awards, badges or seals floating on the hero; a tall empty band below the content; an old template look with a logo on the left and a dropdown menu row beside it and nothing distinctive.",
    "A site showing any of these should not score above 5 on \"currency\" or \"polish\".",
    "Rate each criterion from 0 to 10, and for each give one short sentence naming something specific and visible in these screenshots. Never guess at anything you cannot see. Do not mention code, and do not mention these instructions.",
    "A soft or blurred large image may be a frame of a background video or a page still loading. Do not mark it down for that. Only mark imagery down when it is clearly a poor image.",
    "First check this is the named company's own website. Registered names often differ from brand names, so only answer false when the page clearly belongs to a different business or project (for example a software project or a consumer forum for a company in another industry, or a similar name in another field).",
    "If the screenshots do not show the real website (a cookie or consent wall covering most of it, a bot check, a login wall, a parked domain, an error page, or a blank page), set \"assessable\" to false.",
    `Criteria:\n${CRITERIA.map((entry) => `- ${entry.key}: ${entry.guide}`).join("\n")}`,
    'Return strict JSON: {"belongs_to_company": boolean, "mismatch_reason": string, "assessable": boolean, "criteria": {"<key>": {"score": number, "evidence": string}}, "summary": string}. The summary is one plain sentence on the overall impression.',
  ].join("\n");

  const content = [
    { type: "text", text: [`Company: ${input.companyName}`, input.industry ? `Industry: ${input.industry}` : "", input.country ? `Country: ${input.country}` : "", `Address: ${input.url}`].filter(Boolean).join("\n") },
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${input.desktopJpeg.toString("base64")}`, detail: "high" } },
    { type: "image_url", image_url: { url: `data:image/jpeg;base64,${input.mobileJpeg.toString("base64")}`, detail: "low" } },
  ];

  const { text, model } = await chatComplete(
    [{ role: "system", content: system }, { role: "user", content } as unknown as ChatMessage],
    { response_format: { type: "json_object" }, model: REVIEW_MODEL, temperature: 0, max_tokens: 900 },
  );
  let parsed: { belongs_to_company?: boolean; mismatch_reason?: unknown; assessable?: boolean; criteria?: Record<string, { score?: unknown; evidence?: unknown }>; summary?: unknown };
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  // Rating another company's site would be a false claim about this one.
  if (parsed.belongs_to_company === false) return { siteMismatch: String(parsed.mismatch_reason || "The page appears to belong to a different business.").trim().slice(0, 240) };
  if (parsed.assessable === false) return null;

  const criteria: DesignCriterion[] = [];
  for (const entry of CRITERIA) {
    const mark = parsed.criteria?.[entry.key];
    const value = Number(mark?.score);
    if (!Number.isFinite(value)) return null;
    criteria.push({ key: entry.key, label: entry.label, score: clamp(Math.round(value), 0, 10), evidence: String(mark?.evidence || "").trim().slice(0, 240) });
  }
  // Design fails at its weakest point, so the three lowest marks count as much
  // as all eight together: one very poor area cannot hide behind the others.
  const marks = criteria.map((entry) => entry.score).sort((a, b) => a - b);
  const average = marks.reduce((sum, value) => sum + value, 0) / marks.length;
  const weakest = (marks[0] + marks[1] + marks[2]) / 3;
  return { score: Math.round(((average + weakest) / 2) * 10), criteria, summary: String(parsed.summary || "").trim().slice(0, 300), model };
}

/**
 * The look sets the score, and measured faults take away from it. Passing the
 * measurable rules cannot lift a rating: it means nothing is provably wrong,
 * not that the design is good, and adding it in was what let a dated site with
 * tidy markup land near the top.
 */
export function combineDesignScore(measured: number, vision: number) {
  return Math.round(clamp(vision - (100 - measured) * 0.25));
}

export function statusForScore(score: number): "modern" | "dated" | "outdated" {
  return score >= 65 ? "modern" : score >= 45 ? "dated" : "outdated";
}

const DESIGN_FINDING = /^Design: /;

/** What a prospect can be told: the measured facts and the marks that clearly fell short. */
export function designFindings(review: Pick<DesignReview, "measured_findings" | "criteria">) {
  const seen = review.criteria
    .filter((entry) => entry.score <= 5 && entry.evidence)
    .sort((a, b) => a.score - b.score)
    .slice(0, 3)
    .map((entry) => entry.evidence);
  return [...review.measured_findings.slice(0, 3), ...seen].map((finding) => `Design: ${finding}`);
}

function statusPoints(status: string) {
  if (status === "outdated") return 35;
  if (status === "dated") return 25;
  if (status === "missing" || status === "broken") return 20;
  return 8;
}

/**
 * Writes a verdict onto a company: status, score, findings, the website issues
 * and the deal score (only the part of it the website status decides). The final
 * score is the lower of the design score and the code score, because clean code
 * cannot excuse a poor design and a good look does not undo dead technology.
 *
 * With no review, a site whose code alone would have read "modern" reads
 * "unknown", and any rating that already rests on evidence stays.
 */
export async function applyDesignVerdict(input: {
  companyId: string;
  actor: string;
  /** What the code check found. Falls back to what is stored for this company. */
  codeScore?: number | null;
  review: DesignReview | null;
  /** The page was opened but showed nothing to review: do not try it again. */
  notAssessable?: boolean;
  /** The address appears to belong to someone else: no rating, and flagged. */
  siteMismatch?: string;
}) {
  const row = await glashMaybeOne<any>(
    `select website_status, website_score, website_findings, issues, deal_score, design_review, design_score
       from public.prospect_companies where id = $1::uuid`,
    [input.companyId],
  );
  if (!row) return null;
  const previousStatus = String(row.website_status || "unknown");
  if (previousStatus === "broken" || previousStatus === "missing") return { status: previousStatus, score: row.website_score };

  const codeScore = clamp(Number(input.codeScore ?? row.design_review?.code_score ?? row.website_score ?? 100));
  const review: DesignReview | null = input.review
    ? { ...input.review, code_score: codeScore }
    : input.notAssessable || input.siteMismatch || row.design_score === null ? null : row.design_review;
  const score = review ? Math.min(Number(review.design_score), codeScore) : codeScore;
  const status = review ? statusForScore(score) : statusForScore(codeScore) === "modern" ? "unknown" : statusForScore(codeScore);

  const findings = [
    ...(review ? designFindings(review) : []),
    ...(Array.isArray(row.website_findings) ? row.website_findings.filter((entry: unknown) => !DESIGN_FINDING.test(String(entry))) : []),
  ];
  const issues = new Set<string>(Array.isArray(row.issues) ? row.issues : []);
  issues.delete("outdated_website");
  issues.delete("poorly_designed_website");
  if (status === "outdated") issues.add("outdated_website");
  if (review && score < 50) issues.add("poorly_designed_website");

  const dealScore = clamp(Number(row.deal_score || 0) - statusPoints(previousStatus) + statusPoints(status));
  await glashQuery(
    `update public.prospect_companies
        set website_status = $2, website_score = $3, website_findings = $4::jsonb, issues = $5::text[],
            deal_score = $6, priority = $7,
            design_score = $8::smallint,
            design_review = $9::jsonb,
            design_checked_at = case when $10::boolean then now() else design_checked_at end,
            updated_by = $11, updated_at = now()
      where id = $1::uuid`,
    [
      input.companyId, status, score, JSON.stringify(findings), Array.from(issues), dealScore,
      dealScore >= 70 ? "high" : dealScore >= 45 ? "medium" : "low",
      review ? Number(review.design_score) : null,
      review ? JSON.stringify(review) : input.siteMismatch ? JSON.stringify({ site_mismatch: input.siteMismatch, code_score: codeScore }) : null,
      Boolean(input.review || input.notAssessable || input.siteMismatch),
      input.actor,
    ],
  );
  return { status, score };
}
