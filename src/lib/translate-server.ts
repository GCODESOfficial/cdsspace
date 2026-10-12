import "server-only";

import { createHash } from "crypto";
import { glashQuery } from "@/lib/glashdb/postgres";

/**
 * Server-side translation with the shared memory in front of it.
 *
 * The same engine the on-page translator uses, callable from server code so a
 * document can be produced in the reader's language instead of being
 * translated in the browser after the fact. Every phrase is remembered in
 * `translation_memory`, so the second proposal into a language costs almost
 * nothing, and a phrase translated for the page is reused by the PDF.
 */

const OPENAI_KEY = process.env.OPENAI_API_KEY || "";

export const LANG_NAMES: Record<string, string> = {
  en: "English", fr: "French", es: "Spanish", pt: "Portuguese", de: "German",
  ar: "Arabic", zh: "Chinese", ru: "Russian", nl: "Dutch",
};

/** A language we are prepared to render a document in, or "en". */
export function normalizeLang(value: unknown) {
  const code = String(value || "").trim().toLowerCase().slice(0, 5).split(/[-_]/)[0];
  return code && LANG_NAMES[code] ? code : "en";
}

const hash = (value: string) => createHash("md5").update(value).digest("hex");

async function callOpenAI(texts: string[], targetLanguage: string): Promise<string[] | null> {
  if (!OPENAI_KEY) return null;
  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${OPENAI_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: [
              "You are a precise product UI translator for CDS Space.",
              "Translate every user-facing phrase naturally into the target language.",
              "Preserve brand/product names, URLs, emails, numbers, emoji, variables like {name}, and code identifiers.",
              "Return only valid JSON with a translations array in the same order and length as the input texts.",
            ].join(" "),
          },
          { role: "user", content: JSON.stringify({ targetLanguage, texts }) },
        ],
      }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const parsed = JSON.parse(data?.choices?.[0]?.message?.content || "{}");
    return Array.isArray(parsed?.translations) ? parsed.translations : null;
  } catch {
    return null;
  }
}

/**
 * Translates each text, in order. A text that cannot be translated comes back
 * in English rather than empty, so a failure degrades to the original document
 * instead of a blank one.
 */
export async function translateTexts(texts: string[], target: string, source = "en"): Promise<string[]> {
  const lang = normalizeLang(target);
  if (lang === source || texts.length === 0) return texts;

  const unique = Array.from(new Set(texts.filter((text) => text.trim().length > 0)));
  const result = new Map<string, string>();

  const hashes = unique.map(hash);
  if (hashes.length) {
    const cached = await glashQuery<{ text_hash: string; translated_text: string }>(
      `select text_hash, translated_text from public.translation_memory
        where target_lang = $1 and text_hash = any($2::text[])`,
      [lang, hashes],
    ).catch(() => []);
    const byHash = new Map(cached.map((row) => [row.text_hash, row.translated_text]));
    for (const text of unique) {
      const translated = byHash.get(hash(text));
      if (translated !== undefined) result.set(text, translated);
    }
  }

  const misses = unique.filter((text) => !result.has(text));
  // Long documents are sent in batches so one oversized request cannot fail
  // the whole translation.
  for (let index = 0; index < misses.length; index += 40) {
    const batch = misses.slice(index, index + 40);
    const out = await callOpenAI(batch, LANG_NAMES[lang] || lang);
    if (!out) break;
    for (let position = 0; position < batch.length; position += 1) {
      const translated = out[position];
      if (typeof translated !== "string" || !translated.trim()) continue;
      result.set(batch[position], translated);
      await glashQuery(
        `insert into public.translation_memory (source_lang, target_lang, text_hash, source_text, translated_text)
         values ($1,$2,$3,$4,$5)
         on conflict (target_lang, text_hash) do nothing`,
        [source, lang, hash(batch[position]), batch[position], translated],
      ).catch(() => []);
    }
  }

  return texts.map((text) => result.get(text) ?? text);
}
