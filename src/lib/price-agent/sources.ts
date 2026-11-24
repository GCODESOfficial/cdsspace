import "server-only";
/* eslint-disable @typescript-eslint/no-explicit-any */

import { glashQuery } from "@/lib/glashdb/postgres";

/**
 * Every place CDS Space already records a price, read as one list.
 *
 * The prices were never missing. They were scattered across the finance price
 * list, the published pricelists, merch, banners, plans and letterheads, and a
 * salesperson on a call cannot open six screens. So they guess, and a guess on
 * a price is the one mistake that costs money whichever way it goes.
 *
 * Nothing here invents a figure. Every match carries the record it came from
 * and a link back to the screen that owns it, so an answer can always be
 * checked against the thing it was read from. Where no record exists, the
 * right answer is that none exists, which the caller handles by asking
 * somebody who can set one.
 */

export type PriceUnit = "sq_ft" | "sq_m" | "item" | "linear_ft" | "linear_m";

export interface PriceMatch {
  /** Where this came from, named as the person would recognise it. */
  source: string;
  sourceHref: string;
  label: string;
  detail?: string;
  /** Money, keyed by upper-case currency code. Empty when none is recorded. */
  amounts: Record<string, number>;
  unit?: PriceUnit | null;
  unitLabel?: string | null;
  minimumNgn?: number | null;
  /** How long it takes, in the words the source used. */
  timeline?: string | null;
  includes?: string[];
  /** 0 to 1, how well this answers what was asked. */
  score: number;
}

const CURRENCY_KEYS = ["NGN", "USD", "RWF", "GBP", "EUR", "CNY", "AED"];

/** Words that carry no meaning in a price question. */
const NOISE = new Set([
  "what", "whats", "what's", "is", "are", "the", "a", "an", "of", "for", "to",
  "price", "prices", "pricing", "cost", "costs", "much", "how", "do", "we",
  "charge", "our", "and", "or", "in", "on", "per", "me", "give", "tell", "i",
  "need", "want", "please", "can", "you", "it", "that", "this", "with",
  // Words about the question rather than the thing: "size of flex 20by10ft"
  // is a question about flex, and counting "size" against the match is what
  // pushed a real answer below the threshold and returned nothing.
  "size", "sizes", "dimension", "dimensions", "quote", "quotation", "rate",
  "rates", "each", "total", "by",
]);

/**
 * Words the whole catalogue shares.
 *
 * "design", "printing", "banner" appear on dozens of records, so matching one
 * of them says almost nothing. Asking for a brochure design and being handed a
 * banner design is worse than being told we have no price: the number looks
 * right, it is read out, and it is for a different product.
 *
 * A term outside this set is the one that identifies what was actually asked
 * for, and a record that misses every one of those is not an answer.
 */
const GENERIC = new Set([
  "design", "designs", "printing", "print", "prints", "branding", "brand",
  "service", "services", "charge", "charges", "fee", "fees", "job", "work",
  "custom", "standard", "premium", "new", "create", "production",
]);

/** A token that is a measurement rather than a thing: 20by10ft, 200, 3m. */
function isMeasurement(word: string) {
  return /^\d/.test(word) || /^\d+(?:\.\d+)?(?:ft|cm|m|in)?(?:x|by)\d/.test(word);
}

/** The words worth matching on, singular and plural folded together. */
export function queryTerms(query: string): string[] {
  const words = String(query || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    // A measurement is handled by the area parser; as a search term it only
    // dilutes the words that say what the thing is.
    .filter((word) => word.length > 1 && !NOISE.has(word) && !isMeasurement(word));
  const terms = new Set<string>();
  for (const word of words) {
    terms.add(word);
    // "shirts" should find "shirt", and "t-shirt" should find "tshirt".
    if (word.endsWith("s") && word.length > 3) terms.add(word.slice(0, -1));
    if (word.includes("-")) terms.add(word.replace(/-/g, ""));
  }
  return [...terms];
}

/**
 * How well a record answers the question.
 *
 * Deliberately simple and readable rather than clever: a whole term present in
 * the name counts for most, the same term in a description counts for less,
 * and a record matching more of the question ranks above one matching less.
 * A scoring rule nobody can follow is a scoring rule nobody can correct when
 * it puts the wrong price first.
 */
function scoreText(terms: string[], name: string, extra = ""): number {
  if (!terms.length) return 0;
  const title = String(name || "").toLowerCase();
  const body = String(extra || "").toLowerCase();
  let hits = 0;
  for (const term of terms) {
    if (title.includes(term)) hits += 1;
    else if (body.includes(term)) hits += 0.35;
  }
  const coverage = hits / terms.length;
  // An exact title is worth saying so.
  if (title === terms.join(" ")) return 1;

  // The word that says what was asked for has to be there.
  //
  // Without this, "brochure design" matched "Create a new banner design" on
  // the word they share, and a banner price was read out for a brochure. If
  // the question named something specific, a record that contains none of it
  // is not an answer however many generic words it echoes.
  const specific = terms.filter((term) => !GENERIC.has(term));
  if (specific.length) {
    const matchedSpecific = specific.some((term) => title.includes(term) || body.includes(term));
    if (!matchedSpecific) return 0;
  }
  return Math.min(1, coverage);
}

function moneyFrom(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const code = key.toUpperCase();
    if (!CURRENCY_KEYS.includes(code)) continue;
    // Pricelists store "220,000" as text; finance stores numerics.
    const amount = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/[^0-9.]/g, ""));
    if (Number.isFinite(amount) && amount > 0) out[code] = amount;
  }
  return out;
}

const MIN_SCORE = 0.34;

/**
 * Ask every source at once.
 *
 * Each block is independent and failure-tolerant: a source that errors is left
 * out rather than taking the whole answer down with it, because a partial
 * answer with its sources named is still useful and a blank screen is not.
 */
export async function searchPrices(query: string, limit = 8): Promise<PriceMatch[]> {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const matches: PriceMatch[] = [];
  const settle = async (run: () => Promise<void>) => { try { await run(); } catch { /* one source down is not the answer down */ } };

  await Promise.all([
    // The finance price list: unit prices for products and services.
    settle(async () => {
      const rows = await glashQuery<any>(
        `select name, description, category, unit_price, currency from public.finance_price_items`,
      );
      for (const row of rows) {
        const score = scoreText(terms, row.name, `${row.description || ""} ${row.category || ""}`);
        if (score < MIN_SCORE) continue;
        matches.push({
          source: "Price List",
          sourceHref: "/admin/finance/price-list",
          label: row.name,
          detail: [row.category, row.description].filter(Boolean).join(" · ") || undefined,
          amounts: { [String(row.currency || "NGN").toUpperCase()]: Number(row.unit_price) || 0 },
          unit: "item",
          score,
        });
      }
    }),

    // Published pricelists: packages and add-ons, with their timelines.
    settle(async () => {
      const rows = await glashQuery<any>(
        `select slug, title, data from public.pricing_lists where published = true`,
      );
      for (const row of rows) {
        const data = row.data || {};
        const packages: any[] = Array.isArray(data.packages) ? data.packages : [];
        const addOns: any[] = Array.isArray(data.addOns) ? data.addOns : [];
        for (const entry of [...packages.map((p) => ({ ...p, kind: "package" })), ...addOns.map((a) => ({ ...a, kind: "add-on" }))]) {
          const name = String(entry.name || entry.title || "");
          if (!name) continue;
          const score = scoreText(terms, name, `${entry.tagline || ""} ${entry.bestFor || ""} ${row.title || ""}`);
          if (score < MIN_SCORE) continue;
          matches.push({
            source: `Pricelist · ${row.title}`,
            sourceHref: `/admin/finance/pricelists`,
            label: `${name}${entry.kind === "add-on" ? " (add-on)" : ""}`,
            detail: entry.bestFor || entry.tagline || undefined,
            amounts: moneyFrom(entry.price?.amounts ?? entry.amounts ?? entry.price),
            unit: "item",
            timeline: entry.timeline || entry.delivery || data.deliveryProcess?.timeline || null,
            includes: Array.isArray(entry.deliverables) ? entry.deliverables.slice(0, 6).map(String) : undefined,
            score,
          });
        }
      }
    }),

    // Merch, banners, design services and plans.
    settle(async () => {
      const rows = await glashQuery<any>(
        `select name, description, unit_label, prices, design_prices from public.merch_products where active = true`,
      );
      for (const row of rows) {
        const score = scoreText(terms, row.name, row.description || "");
        if (score < MIN_SCORE) continue;
        matches.push({
          source: "Merch Commerce",
          sourceHref: "/admin/clients/merch",
          label: row.name,
          detail: row.description || undefined,
          amounts: moneyFrom(row.prices),
          unit: "item",
          unitLabel: row.unit_label || null,
          score,
        });
      }
    }),

    settle(async () => {
      const rows = await glashQuery<any>(
        `select name, description, width_cm, height_cm, standard_prices, premium_prices from public.banner_products where active = true`,
      );
      for (const row of rows) {
        const score = scoreText(terms, row.name, `${row.description || ""} banner roll-up`);
        if (score < MIN_SCORE) continue;
        const size = row.width_cm && row.height_cm ? `${Number(row.width_cm)}cm x ${Number(row.height_cm)}cm` : "";
        matches.push({
          source: "Banner Commerce",
          sourceHref: "/admin/clients/banners",
          label: `${row.name}${size ? ` · ${size}` : ""}`,
          detail: row.description || undefined,
          amounts: moneyFrom(row.standard_prices),
          unit: "item",
          score,
        });
        const premium = moneyFrom(row.premium_prices);
        if (Object.keys(premium).length) {
          matches.push({
            source: "Banner Commerce",
            sourceHref: "/admin/clients/banners",
            label: `${row.name} (premium)${size ? ` · ${size}` : ""}`,
            amounts: premium,
            unit: "item",
            score: score * 0.95,
          });
        }
      }
    }),

    settle(async () => {
      const rows = await glashQuery<any>(`select name, description, prices from public.banner_design_services where active = true`);
      for (const row of rows) {
        const score = scoreText(terms, row.name, `${row.description || ""} design artwork`);
        if (score < MIN_SCORE) continue;
        matches.push({
          source: "Banner Commerce · design",
          sourceHref: "/admin/clients/banners",
          label: row.name,
          detail: row.description || undefined,
          amounts: moneyFrom(row.prices),
          unit: "item",
          score,
        });
      }
    }),

    settle(async () => {
      const rows = await glashQuery<any>(`select plan, industry, price_ngn, price_usd, price_rwf, price_gbp, price_eur, price_cny, price_aed from public.plan_pricing`);
      for (const row of rows) {
        const label = `${row.plan}${row.industry ? ` · ${row.industry}` : ""}`;
        const score = scoreText(terms, String(row.plan || ""), `${row.industry || ""} plan subscription`);
        if (score < MIN_SCORE) continue;
        matches.push({
          source: "Plan pricing",
          sourceHref: "/admin/finance/plans",
          label,
          amounts: moneyFrom({ NGN: row.price_ngn, USD: row.price_usd, RWF: row.price_rwf, GBP: row.price_gbp, EUR: row.price_eur, CNY: row.price_cny, AED: row.price_aed }),
          unit: "item",
          score,
        });
      }
    }),

    // The rates quoted by area, which nothing else records.
    settle(async () => {
      const rows = await glashQuery<any>(
        `select name, material, unit, price_ngn, minimum_charge_ngn, finishing_note, lead_time_days, notes, kind, deliverables
           from public.price_agent_rate_cards where active = true order by sort_order`,
      );
      for (const row of rows) {
        const score = scoreText(terms, row.name, `${row.material || ""} ${row.notes || ""} ${row.finishing_note || ""} ${row.deliverables || ""}`);
        if (score < MIN_SCORE) continue;
        matches.push({
          source: row.kind === "service" ? "Rate card · service" : "Rate card",
          sourceHref: "/admin/price-agent",
          label: row.name,
          detail: [row.material, row.notes].filter(Boolean).join(" · ") || undefined,
          // What the client receives, so the agent can answer "what do I get"
          // and not only "what does it cost".
          includes: row.deliverables
            ? String(row.deliverables).split(/[\n,]+/).map((part: string) => part.trim()).filter(Boolean).slice(0, 8)
            : undefined,
          amounts: { NGN: Number(row.price_ngn) || 0 },
          unit: (row.unit || "sq_ft") as PriceUnit,
          minimumNgn: row.minimum_charge_ngn === null ? null : Number(row.minimum_charge_ngn),
          timeline: row.lead_time_days === null ? null : `${row.lead_time_days} working ${Number(row.lead_time_days) === 1 ? "day" : "days"}`,
          score: Math.min(1, score + 0.05),
        });
      }
    }),
  ]);

  // A record with no money on it answers nothing, however well the words
  // matched: merch products exist whose prices have never been filled in, and
  // showing one as an answer would read as "it is free".
  return matches
    .filter((match) => Object.keys(match.amounts).length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Records whose words matched but whose price was never filled in. */
export async function unpricedMatches(query: string): Promise<string[]> {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  try {
    const rows = await glashQuery<any>(`select name, description, prices from public.merch_products where active = true`);
    return rows
      .filter((row) => scoreText(terms, row.name, row.description || "") >= MIN_SCORE)
      .filter((row) => Object.keys(moneyFrom(row.prices)).length === 0)
      .map((row) => String(row.name));
  } catch {
    return [];
  }
}
