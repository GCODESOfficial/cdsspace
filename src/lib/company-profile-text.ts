/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";

import { glashQuery } from "@/lib/glashdb/postgres";
import { companyProfileBytes, type CompanyProfile } from "@/lib/deal-company-profile";
import { LANG_NAMES, normalizeLang, translateTexts } from "@/lib/translate-server";
import { PRINTABLE_LANGUAGE_CODES } from "@/lib/company-profile-languages";

/**
 * The company profile, in the reader's language.
 *
 * The profile is a designed document: its words are set into artwork, so the
 * PDF itself cannot be re-typeset into another language and nothing here
 * pretends otherwise. What can be done is read the words out of it, which is
 * enough to show a visitor each page in their own language and to build them a
 * plain CDS-branded edition to keep.
 *
 * Reading the document is the expensive part, so it happens once per uploaded
 * file and is stored. Translating is cheap after the first reader of a
 * language, because every phrase goes through the shared translation memory.
 */

/** Languages whose script the PDF builder can actually draw. */
const PRINTABLE_SCRIPTS = new Set(["en", ...PRINTABLE_LANGUAGE_CODES]);

/**
 * Whether a translated copy can be produced as a document.
 *
 * Cyrillic, Arabic and Chinese come out of the PDF font as broken glyphs, and
 * a download full of rubbish is worse than an honest English one. Those
 * languages are read on screen instead, where the browser has the fonts.
 */
export function canPrintLanguage(lang: string) {
  return PRINTABLE_SCRIPTS.has(normalizeLang(lang));
}

/** Identifies the uploaded file, so replacing the profile drops its old text. */
function sourceKey(profile: CompanyProfile) {
  return `${profile.storage_path}:${Math.round(profile.size_bytes)}`;
}

/**
 * The words of each page, read once and kept.
 *
 * pdf.js only parses the document here: no page is drawn, which is what makes
 * this safe to run on the server when rendering pages is not.
 */
export async function companyProfilePageText(profile: CompanyProfile): Promise<string[]> {
  const key = sourceKey(profile);
  const [cached] = await glashQuery<{ page_text: unknown; page_text_source: string | null }>(
    `select page_text, page_text_source from public.deal_company_profile where id = 'global'`,
  ).catch(() => []);
  if (cached?.page_text_source === key && Array.isArray(cached.page_text)) {
    return (cached.page_text as unknown[]).map((entry) => String(entry || ""));
  }

  const bytes = await companyProfileBytes(profile);
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, isEvalSupported: false }).promise;

  const pages: string[] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const content = await page.getTextContent();
    const text = (content.items as any[])
      .map((item) => String(item?.str || ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    pages.push(text);
  }
  await document.destroy?.();

  await glashQuery(
    `update public.deal_company_profile set page_text = $1::jsonb, page_text_source = $2 where id = 'global'`,
    [JSON.stringify(pages), key],
  ).catch(() => []);

  return pages;
}

/**
 * The same pages in another language.
 *
 * Each page is translated as one piece so the sentences keep their sense,
 * rather than phrase by phrase, which is how a page of prose turns into a list
 * of disconnected fragments. A page that comes back empty is left empty: a
 * cover with nothing but artwork has nothing to translate.
 */
export async function translatedProfilePages(profile: CompanyProfile, language: string) {
  const lang = normalizeLang(language);
  const pages = await companyProfilePageText(profile);
  if (lang === "en") return { lang, pages };

  const filled = pages.map((text, index) => ({ index, text })).filter((entry) => entry.text.length > 1);
  if (!filled.length) return { lang, pages };

  const translated = await translateTexts(filled.map((entry) => entry.text), lang);
  const out = [...pages];
  filled.forEach((entry, position) => {
    const value = translated[position];
    if (typeof value === "string" && value.trim()) out[entry.index] = value.trim();
  });
  return { lang, pages: out };
}
