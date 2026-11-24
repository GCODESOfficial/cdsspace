import "server-only";

import { searchPrices, unpricedMatches, type PriceMatch } from "@/lib/price-agent/sources";

/**
 * Turning a question into an answer, without inventing anything.
 *
 * The reply is assembled from the records that were found, not generated from
 * them. That is deliberate: a salesperson reads this number to a client, and a
 * number that was phrased rather than looked up is a number nobody can stand
 * behind. Every figure here comes from a row, every row is named, and when no
 * row exists the answer says so instead of estimating.
 */

export interface AreaRequest {
  widthFt: number;
  heightFt: number;
  quantity: number;
  /** How the size was written, echoed back so a misread is visible. */
  spoken: string;
}

export interface AgentAnswer {
  reply: string;
  matches: PriceMatch[];
  /** The item to ask about, when nothing was found. */
  missingLabel: string | null;
  area: AreaRequest | null;
  quantity: number | null;
}

// Quotes are read aloud and typed into invoices, so they are whole naira.
// Kobo on a banner total is noise that makes a number look machine-made.
const NGN = (value: number) =>
  `NGN ${Math.round(value).toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;

const money = (amounts: Record<string, number>) => {
  const order = ["NGN", "USD", "RWF", "GBP", "EUR", "CNY", "AED"];
  return order
    .filter((code) => amounts[code] > 0)
    .map((code) => `${code} ${amounts[code].toLocaleString("en-NG", { maximumFractionDigits: 2 })}`)
    .join(" · ");
};

/** Centimetres and metres per foot, for sizes written either way. */
const FT_PER_CM = 1 / 30.48;
const FT_PER_M = 3.280839895;
const FT_PER_IN = 1 / 12;

/**
 * A size written the way people actually write it.
 *
 * "10ft by 4ft", "3m x 2m", "120cm x 200cm", "10 x 4". A bare pair of numbers
 * is read as feet, because that is how this trade quotes, and the reading is
 * echoed back in the reply so a wrong guess is visible rather than silent.
 */
export function parseArea(text: string): AreaRequest | null {
  const source = String(text || "").toLowerCase().replace(/\s+/g, " ");
  const pattern = /(\d+(?:\.\d+)?)\s*(ft|feet|foot|'|m|metre|meter|cm|in|inch|inches|")?\s*(?:x|by|\*)\s*(\d+(?:\.\d+)?)\s*(ft|feet|foot|'|m|metre|meter|cm|in|inch|inches|")?/;
  const found = pattern.exec(source);
  if (!found) return null;
  const toFeet = (value: number, unit: string | undefined, fallback: string | undefined) => {
    const chosen = (unit || fallback || "ft").toLowerCase();
    if (chosen === "cm") return value * FT_PER_CM;
    if (chosen === "m" || chosen === "metre" || chosen === "meter") return value * FT_PER_M;
    if (chosen === "in" || chosen === "inch" || chosen === "inches" || chosen === '"') return value * FT_PER_IN;
    return value;
  };
  const width = Number(found[1]);
  const height = Number(found[3]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  // "10 x 4ft" means both are feet: a unit given on either side covers both.
  const widthFt = toFeet(width, found[2], found[4]);
  const heightFt = toFeet(height, found[4], found[2]);
  return { widthFt, heightFt, quantity: 1, spoken: found[0].trim() };
}

/**
 * How many. "x12", "qty 3", "50 business cards", "for 200".
 *
 * A fixed list of nouns was tried first and it failed on the obvious case:
 * "50 business cards" counted as one, because "cards" was not on the list.
 * There is no list of things this company sells, so a number followed by a
 * word is read as a count of that word.
 *
 * The size is cut out of the text first. Without that, "10ft by 4ft" offers
 * up a 10 and the quote silently multiplies by ten.
 */
export function parseQuantity(text: string, ignore?: string): number | null {
  let source = String(text || "").toLowerCase();
  if (ignore) source = source.split(ignore.toLowerCase()).join(" ");
  const explicit = /(?:^|\s)(?:x|qty|quantity|for)\s*(\d{1,5})(?:\s|$)/.exec(source)
    // A bare number in front of a word: the word is what is being counted.
    || /(?:^|\s)(\d{1,5})\s+[a-z]/.exec(source);
  if (!explicit) return null;
  const value = Number(explicit[1]);
  return Number.isFinite(value) && value > 0 && value <= 100000 ? value : null;
}

/** A label to put on a price request when nothing was found. */
function labelFor(question: string): string {
  const cleaned = String(question || "")
    .replace(/^(what(?:'s| is)?|how much (?:is|does|for)?|price (?:of|for)?|cost (?:of|for)?)\s+/i, "")
    .replace(/[?.!]+$/, "")
    .trim();
  return (cleaned || question || "this item").slice(0, 160);
}

const UNIT_WORD: Record<string, string> = {
  sq_ft: "square foot", sq_m: "square metre", linear_ft: "linear foot",
  linear_m: "linear metre", item: "item",
};

/**
 * The answer for one question.
 *
 * Area-priced work is worked out in full when a size was given, because the
 * rate alone is not the thing a client asks for; they ask what the banner
 * costs, and the minimum charge is exactly the part a salesperson forgets.
 */
export async function answerPriceQuestion(question: string): Promise<AgentAnswer> {
  const found = await searchPrices(question, 6);
  const area = parseArea(question);
  const quantity = parseQuantity(question, area?.spoken);

  // A size in the question is a request only an area rate can answer.
  //
  // "flex 20by10ft" matched both the per-square-foot rate and a flat-priced
  // rollup banner equally well on the word they share, and the flat one came
  // first, so the reply quoted one fixed price and ignored the size entirely.
  // Whoever asked would have read that number out believing it covered the
  // twenty by ten they had just typed.
  const matches = area
    ? [...found].sort((a, b) => {
      const areaPriced = (match: PriceMatch) => (match.unit && match.unit !== "item" ? 1 : 0);
      return areaPriced(b) - areaPriced(a) || b.score - a.score;
    })
    : found;

  if (!matches.length) {
    const unpriced = await unpricedMatches(question);
    const label = labelFor(question);
    const reply = unpriced.length
      ? `We have ${unpriced.join(", ")} on file, but no price has been set for it yet, so I cannot quote it. Ask for a price to be set and I will have it next time.`
      : `I have no recorded price for that. I looked in the Price List, the published pricelists, Merch Commerce, Banner Commerce, plan pricing and the rate cards. Rather than estimate, ask for a price to be set.`;
    return { reply, matches: [], missingLabel: label, area, quantity };
  }

  const lines: string[] = [];
  const best = matches[0];
  const others = matches.slice(1, 4);

  if (best.unit && best.unit !== "item") {
    const unitWord = UNIT_WORD[best.unit] || best.unit;
    const rate = best.amounts.NGN || 0;
    lines.push(`${best.label} is ${money(best.amounts)} per ${unitWord}.`);
    if (area && rate > 0) {
      const squareFeet = area.widthFt * area.heightFt;
      const count = quantity || 1;
      const raw = rate * squareFeet * count;
      const minimum = best.minimumNgn || 0;
      const charged = Math.max(raw, minimum * count);
      lines.push(
        `At ${area.spoken} that is ${squareFeet.toFixed(2)} square feet${count > 1 ? ` each, ${count} of them` : ""}: ${NGN(raw)}.`,
      );
      if (charged > raw) {
        lines.push(`The minimum charge of ${NGN(minimum)}${count > 1 ? " each" : ""} applies, so it bills at ${NGN(charged)}.`);
      }
    } else if (!area) {
      lines.push("Give me the size, for example 10ft by 4ft, and I will work out the total.");
    }
    if (best.minimumNgn && !area) lines.push(`Minimum charge ${NGN(best.minimumNgn)}.`);
  } else {
    lines.push(`${best.label} is ${money(best.amounts)}${best.unitLabel ? ` per ${best.unitLabel}` : ""}.`);
    if (quantity && best.amounts.NGN) {
      lines.push(`For ${quantity}, that is ${NGN(best.amounts.NGN * quantity)} before any discount.`);
    }
  }

  if (best.timeline) lines.push(`Delivery: ${best.timeline}.`);
  if (best.includes?.length) lines.push(`Includes: ${best.includes.join(", ")}.`);
  lines.push(`From ${best.source}.`);

  if (others.length) {
    lines.push("");
    lines.push("Also on file:");
    for (const match of others) {
      const unitWord = match.unit && match.unit !== "item" ? ` per ${UNIT_WORD[match.unit] || match.unit}` : "";
      lines.push(`- ${match.label}: ${money(match.amounts)}${unitWord} (${match.source})`);
    }
  }

  return { reply: lines.join("\n"), matches, missingLabel: null, area, quantity };
}
