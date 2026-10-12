import "server-only";

import type { ProposalDeck } from "@/lib/proposal-deck";
import { normalizeLang, translateTexts } from "@/lib/translate-server";

/**
 * A proposal in the reader's language.
 *
 * The deck is translated as a document rather than phrase by phrase in the
 * browser, so the page a client reads and the PDF they download say the same
 * thing in the same language. Anything that is not prose is left exactly as it
 * is: links, email addresses, and the brand name the proposal is written for.
 */

/** Values that must survive translation untouched, wherever they appear. */
const KEEP_KEYS = new Set(["primary_url", "email", "prepared_for"]);
const LOOKS_LIKE_ADDRESS = /^(https?:\/\/|mailto:|tel:|www\.)|^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

function collect(value: unknown, key: string, out: Set<string>) {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text || KEEP_KEYS.has(key) || LOOKS_LIKE_ADDRESS.test(text)) return;
    out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collect(entry, key, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value as Record<string, unknown>)) collect(child, childKey, out);
  }
}

function apply<T>(value: T, key: string, map: Map<string, string>): T {
  if (typeof value === "string") {
    const replacement = map.get(value);
    return (replacement === undefined ? value : replacement) as unknown as T;
  }
  if (Array.isArray(value)) return value.map((entry) => apply(entry, key, map)) as unknown as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([childKey, child]) => [childKey, apply(child, childKey, map)]),
    ) as T;
  }
  return value;
}

/**
 * The deck in one language. English, an unknown language, or a translation
 * that could not be produced all return the deck unchanged, so a proposal is
 * never served half-empty.
 */
export async function translateDeck(deck: ProposalDeck, language: string): Promise<ProposalDeck> {
  const lang = normalizeLang(language);
  if (lang === "en") return deck;

  const sources = new Set<string>();
  collect(deck, "", sources);
  const texts = Array.from(sources);
  if (!texts.length) return deck;

  const translated = await translateTexts(texts, lang).catch(() => texts);
  const map = new Map<string, string>();
  texts.forEach((text, index) => {
    const result = translated[index];
    if (typeof result === "string" && result.trim() && result !== text) map.set(text, result);
  });
  if (!map.size) return deck;

  return apply(deck, "", map);
}

/** The title and focus line that sit outside the deck, in the same language. */
export async function translateProposalHeading(
  input: { title: string; focus_area: string },
  language: string,
) {
  const lang = normalizeLang(language);
  if (lang === "en") return input;
  const [title, focus] = await translateTexts([input.title || "", input.focus_area || ""], lang).catch(() => [input.title, input.focus_area]);
  return { title: title || input.title, focus_area: focus || input.focus_area };
}
