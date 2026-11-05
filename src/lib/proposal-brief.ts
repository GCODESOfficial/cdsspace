/**
 * Reading a one-line brief into the fields a proposal is generated from.
 *
 * A prospect arrives from research as a single line, pipes and all:
 *
 *   Colgate Inn | https://www.innatcolgate.com/ | United States | Hotel,
 *   dining and event venue | Opportunity: ... | CDS Space solution: ...
 *
 * Retyping that into six boxes is work a machine should do, and doing it by
 * hand is where the website ends up in the social field and the opportunity
 * ends up truncated. This reads the line instead.
 *
 * It is deliberately plain arithmetic over the text, with no model involved,
 * for two reasons: it must give the same answer every time for the same line,
 * and it has to work when AI is unavailable. A model refines the result
 * afterwards where one is configured, but it never has to run for the form to
 * fill, and it never replaces a value this found in the text itself.
 */
import { COUNTRIES } from "@/lib/countries";

export type ProposalBrief = {
  brand_name: string;
  target_url: string;
  social_url: string;
  recipient_email: string;
  /** Country or city, when the line names one. */
  location: string;
  /** What the business is: "Hotel, dining and event venue". */
  sector: string;
  /** What is open to them, in their terms. */
  opportunity: string;
  /** What we would do about it. */
  solution: string;
  /** Opportunity and solution as the one paragraph the generator reads. */
  focus_area: string;
  /** Anything the reader could not place, kept rather than dropped. */
  leftovers: string[];
};

const EMPTY: ProposalBrief = {
  brand_name: "", target_url: "", social_url: "", recipient_email: "",
  location: "", sector: "", opportunity: "", solution: "", focus_area: "", leftovers: [],
};

const SOCIAL_HOSTS = /(facebook|instagram|linkedin|twitter|x\.com|tiktok|youtube|threads|pinterest|snapchat|wa\.me|whatsapp)/i;

/** Labels a brief uses for each field, longest first so "social media" wins over "social". */
const LABELS: Array<{ key: keyof ProposalBrief | "sector" | "location"; match: RegExp }> = [
  { key: "opportunity", match: /^(opportunit(?:y|ies)|the opportunity|need|needs|problem|gap|why now)$/i },
  { key: "solution", match: /^(cds space solution|cds solution|our solution|solution|what we (?:can )?do|proposed work|recommendation)$/i },
  { key: "social_url", match: /^(social media link|social media|social link|social|instagram|facebook|linkedin|handle)$/i },
  { key: "target_url", match: /^(website|web site|site|url|web)$/i },
  { key: "recipient_email", match: /^(email|e-mail|contact email|recipient|contact)$/i },
  { key: "brand_name", match: /^(brand|brand name|company|company name|client|name|business)$/i },
  { key: "location", match: /^(country|location|based in|city|region|market)$/i },
  { key: "sector", match: /^(sector|industry|category|type|what they do|business)$/i },
];

// Dashes are built from their code points rather than typed: the house style
// gate forbids an em dash in source, including inside a pattern that only
// exists to strip one out of someone else's text.
const DASHES = String.fromCodePoint(0x2013, 0x2014);
const EDGE_PUNCTUATION = new RegExp(`^[-${DASHES}:,.\\s]+|[,;\\s]+$`, "g");
const LABEL_SEPARATOR = new RegExp(`^\\s*([A-Za-z][A-Za-z .'/-]{1,28}?)\\s*[:${DASHES}-]\\s+([\\s\\S]+)$`);

function tidy(value: string) {
  return String(value || "").replace(/\s+/g, " ").trim().replace(EDGE_PUNCTUATION, "").trim();
}

/** The first http(s) link in a piece of text, with any trailing punctuation shed. */
function firstUrl(text: string): string {
  const match = text.match(/https?:\/\/[^\s|,)<>"']+/i);
  if (!match) return "";
  return match[0].replace(/[.,;:)\]]+$/, "");
}

function isSocial(url: string) {
  try {
    return SOCIAL_HOSTS.test(new URL(url).hostname);
  } catch {
    return SOCIAL_HOSTS.test(url);
  }
}

/**
 * A bare domain written without a scheme ("innatcolgate.com"), exactly as the
 * text had it. Returned unchanged so the caller can take it back out of the
 * fragment it came from.
 */
function domainMatch(text: string): string {
  const value = tidy(text);
  const match = value.match(/^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i);
  // A sentence that happens to end in two words is not a domain: it must be
  // the whole fragment and end in a letters-only suffix.
  if (!match || !/\.[a-z]{2,}(\/.*)?$/i.test(value)) return "";
  return match[0];
}

/** The same, normalised into a URL. */
function domainAsUrl(text: string): string {
  const bare = domainMatch(text);
  return bare ? `https://${bare}` : "";
}

const COUNTRY_NAMES = new Map(COUNTRIES.map((country) => [country.name.toLowerCase(), country.name]));

/** Countries that read wrong without an article: "in United States". */
const NEEDS_ARTICLE = /^(united states|united kingdom|united arab emirates|netherlands|philippines|bahamas|gambia|czech republic|dominican republic|ivory coast|maldives|seychelles|comoros)$/i;

function placePhrase(location: string) {
  return NEEDS_ARTICLE.test(location) ? `the ${location}` : location;
}

/** True when a fragment is just a place: "United States", "Nigeria". */
function asCountry(text: string): string {
  const value = tidy(text).toLowerCase();
  if (!value || value.split(" ").length > 4) return "";
  return COUNTRY_NAMES.get(value)
    || (value === "usa" || value === "us" || value === "u.s." ? "United States" : "")
    || (value === "uk" ? "United Kingdom" : "")
    || (value === "uae" ? "United Arab Emirates" : "")
    || "";
}

/** "Opportunity: something" split into its label and its text, when it has one. */
function labelled(fragment: string): { key: string; value: string } | null {
  const match = fragment.match(/^\s*([A-Za-z][A-Za-z .'/-]{1,28}?)\s*[:–-]\s+([\s\S]+)$/);
  if (!match) return null;
  const label = tidy(match[1]).toLowerCase();
  for (const entry of LABELS) {
    if (entry.match.test(label)) return { key: String(entry.key), value: tidy(match[2]) };
  }
  return null;
}

/**
 * Reads a brief into proposal fields.
 *
 * Pipe-separated, newline-separated and ordinary prose all go through the same
 * path: the text is cut into fragments, each fragment is asked what it is, and
 * what nothing claims is kept as leftovers rather than silently dropped.
 */
export function parseProposalBrief(input: string): ProposalBrief {
  const text = String(input || "").trim();
  if (!text) return { ...EMPTY };

  const result: ProposalBrief = { ...EMPTY, leftovers: [] };

  // An email anywhere in the brief belongs to the recipient field.
  const email = text.match(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  if (email) result.recipient_email = email[0].toLowerCase().replace(/[.,;]+$/, "");

  const fragments = text
    .split(/\s*\|\s*|\n+|\s*•\s*/)
    .map((fragment) => tidy(fragment))
    .filter(Boolean);

  // A brief written as one unbroken sentence still has sentences in it.
  const parts = fragments.length > 1
    ? fragments
    : text.split(/(?<=\.)\s+(?=[A-Z])/).map((fragment) => tidy(fragment)).filter(Boolean);

  const unplaced: string[] = [];

  for (const part of parts) {
    const tag = labelled(part);
    if (tag) {
      const value = tag.key === "target_url" || tag.key === "social_url" ? (firstUrl(tag.value) || domainAsUrl(tag.value)) : tag.value;
      if (value && !result[tag.key as keyof ProposalBrief]) {
        (result as unknown as Record<string, string>)[tag.key] = value;
        continue;
      }
      if (value) continue;
    }

    const bare = firstUrl(part) ? "" : domainMatch(part);
    const url = firstUrl(part) || (bare ? `https://${bare.replace(/^https?:\/\//i, "")}` : "");
    // A fragment that is only a link is that link. One that mentions a link in
    // passing keeps its text too.
    if (url) {
      const target = isSocial(url) ? "social_url" : "target_url";
      if (!result[target]) result[target] = url;
      // Remove the link as it was written, not as it was normalised: a bare
      // domain gained a scheme on the way in and would not match itself.
      const rest = tidy(part.replace(bare || url, "").replace(/^https?:\/\/\S+/i, ""));
      if (rest.length > 12) unplaced.push(rest);
      continue;
    }

    const country = asCountry(part);
    if (country && !result.location) {
      result.location = country;
      continue;
    }

    unplaced.push(part);
  }

  // The first unlabelled fragment that is short and has no verb in it is the
  // brand's name; the next such fragment is what the business does.
  for (const part of [...unplaced]) {
    if (result.brand_name) break;
    if (part.length <= 60 && !/[.!?]$/.test(part) && part.split(" ").length <= 8) {
      result.brand_name = part;
      unplaced.splice(unplaced.indexOf(part), 1);
    } else break;
  }
  for (const part of [...unplaced]) {
    if (result.sector) break;
    if (part.length <= 90 && !/[.!?]$/.test(part)) {
      result.sector = part;
      unplaced.splice(unplaced.indexOf(part), 1);
    } else break;
  }

  // Prose names the company in its first sentence rather than in a field of
  // its own: "Vistra Corp is an energy company...". Only the leading
  // capitalised run is taken, and only before a linking verb, so a sentence
  // that opens with anything else leaves the name blank for a person to fill.
  if (!result.brand_name) {
    const lead = unplaced[0]?.match(/^((?:[A-Z][\w&.'-]*)(?:\s+(?:[A-Z][\w&.'-]*|of|and|the|for))*)\s+(?:is|are|was|were|runs|operates|offers|provides|makes|sells|'s)\b/);
    if (lead && tidy(lead[1]).split(" ").length <= 6) result.brand_name = tidy(lead[1]);
  }

  result.leftovers = unplaced;
  result.focus_area = composeFocusArea(result);
  return result;
}

/**
 * The paragraph the generator reads.
 *
 * It is built from what the brief actually said, in the order a reader needs
 * it: what the business is, what is open to them, and what we would do. The
 * generator treats this as the aspect of the business being proposed on, so
 * nothing from the brief may be lost on the way in.
 */
export function composeFocusArea(brief: ProposalBrief): string {
  const sentences: string[] = [];
  const subject = brief.brand_name || "The company";
  if (brief.sector) {
    sentences.push(`${subject} is ${/^(a|an|the)\b/i.test(brief.sector) ? "" : indefinite(brief.sector)}${brief.sector.toLowerCase()}${brief.location ? ` in ${placePhrase(brief.location)}` : ""}.`);
  } else if (brief.location) {
    sentences.push(`${subject} is based in ${placePhrase(brief.location)}.`);
  }
  if (brief.opportunity) sentences.push(`Opportunity: ${ensureStop(brief.opportunity)}`);
  if (brief.solution) sentences.push(`What CDS Space would do: ${ensureStop(brief.solution)}`);
  for (const leftover of brief.leftovers) sentences.push(ensureStop(leftover));
  return sentences.join(" ").trim();
}

function indefinite(value: string) {
  return /^[aeiou]/i.test(value.trim()) ? "an " : "a ";
}

function ensureStop(value: string) {
  const text = tidy(value);
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Enough to generate from: a name, somewhere public to look, and a direction. */
export function briefIsUsable(brief: ProposalBrief): boolean {
  return Boolean(brief.brand_name && (brief.target_url || brief.social_url) && brief.focus_area);
}
