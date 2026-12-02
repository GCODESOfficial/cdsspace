/**
 * The language a company does business in.
 *
 * A proposal in English to a company that works in Portuguese is read by
 * whoever in the building has the best English rather than by the person it
 * was written for, and it arrives looking like something sent to everyone.
 * The translation machinery already exists and waits for the reader to pick a
 * language, which means it only helps the readers who notice the control.
 *
 * Two signals, in order of how much they prove.
 *
 * What the site declares. A page that says lang="pt-BR" was built for
 * Portuguese readers by the people who know, and that beats any guess from
 * the outside.
 *
 * Where the company is. A country is weaker evidence because plenty of
 * companies in Germany publish in English on purpose, so it is only used
 * where the site said nothing.
 *
 * English is the answer when nothing is known, because a proposal nobody can
 * read is worse than one in the wrong second language.
 */
import "server-only";

import { fetchPublicPage } from "@/lib/sales-growth-research";
import { LANG_NAMES, normalizeLang } from "@/lib/translate-server";

/** The usual working language of a country, where there is one we can write. */
const COUNTRY_LANGUAGE: Record<string, string> = {
  france: "fr", belgium: "fr", "cote d'ivoire": "fr", "ivory coast": "fr", senegal: "fr",
  cameroon: "fr", morocco: "fr", tunisia: "fr", algeria: "fr", monaco: "fr", luxembourg: "fr",
  spain: "es", mexico: "es", argentina: "es", chile: "es", colombia: "es", peru: "es",
  venezuela: "es", ecuador: "es", guatemala: "es", "costa rica": "es", uruguay: "es",
  bolivia: "es", paraguay: "es", panama: "es", "dominican republic": "es", honduras: "es",
  brazil: "pt", portugal: "pt", angola: "pt", mozambique: "pt",
  germany: "de", austria: "de", switzerland: "de",
  netherlands: "nl",
  "saudi arabia": "ar", "united arab emirates": "ar", qatar: "ar", kuwait: "ar",
  bahrain: "ar", oman: "ar", jordan: "ar", egypt: "ar", iraq: "ar", lebanon: "ar",
  china: "zh", taiwan: "zh", "hong kong": "zh", singapore: "en",
  russia: "ru", belarus: "ru", kazakhstan: "ru",
};

export type LanguageFinding = {
  /** A code the translator accepts. "en" when nothing was established. */
  code: string;
  name: string;
  /** How it was decided, so a person can judge and override it. */
  basis: "their website" | "their country" | "nothing known";
  evidence: string | null;
};

const english = (): LanguageFinding => ({ code: "en", name: "English", basis: "nothing known", evidence: null });

/** The language attribute a page declares, if it declares a usable one. */
export function languageFromMarkup(html: string): string | null {
  const match = /<html[^>]*\slang\s*=\s*["']([a-zA-Z-]{2,10})["']/i.exec(html || "");
  if (!match) return null;
  const code = normalizeLang(match[1]);
  // normalizeLang answers "en" for anything it does not know, so a declared
  // language we cannot write in is treated as nothing rather than as English.
  return code === "en" && !/^en\b/i.test(match[1]) ? null : code;
}

/** The language of a country, where we can write in it. */
export function languageFromCountry(country: string | null | undefined): string | null {
  const key = String(country || "").trim().toLowerCase();
  if (!key) return null;
  const code = COUNTRY_LANGUAGE[key];
  return code && LANG_NAMES[code] ? code : null;
}

/**
 * Works out a company's language. Never throws: a site that will not load
 * leaves the country as the only evidence, which is the point of having two.
 */
export async function detectCompanyLanguage(input: {
  website: string | null;
  country: string | null;
}): Promise<LanguageFinding> {
  if (input.website) {
    try {
      const page = await fetchPublicPage(input.website);
      const declared = languageFromMarkup(page.html);
      if (declared) {
        return {
          code: declared,
          name: LANG_NAMES[declared] || declared,
          basis: "their website",
          evidence: `Their site declares lang="${declared}".`,
        };
      }
    } catch {
      // Unreadable. The country is all that is left.
    }
  }

  const fromCountry = languageFromCountry(input.country);
  if (fromCountry) {
    return {
      code: fromCountry,
      name: LANG_NAMES[fromCountry] || fromCountry,
      basis: "their country",
      evidence: `Companies in ${input.country} usually work in ${LANG_NAMES[fromCountry]}.`,
    };
  }

  return english();
}
