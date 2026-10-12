import "server-only";

import { chatComplete } from "@/lib/ai/openai";
import { WRITING_MODEL, cleanCopy, cleanDeep } from "@/lib/ai/cds-voice";
import { glashMaybeOne, glashQuery } from "@/lib/glashdb/postgres";

/**
 * How a first approach is made in the country a company is based in.
 *
 * A message that reads as warm and direct in Lagos can read as presumptuous in
 * Tokyo, and a formality that reads as respectful in Paris can read as cold in
 * Sydney. So before the writer says anything, it is told how a stranger
 * properly introduces themselves where this company sits: how people are
 * greeted and addressed, how quickly business is raised, and what comes across
 * as improper there.
 *
 * The research is done once per country and then belongs to the team. Every
 * field can be corrected by hand, a corrected country is never overwritten by
 * a later generation, and lessons added on the training page are passed to the
 * writer alongside the norms. That is the training loop: what we learn from a
 * reply, or from a country we know well, goes in and shapes the next email.
 */

export type CountryNorms = {
  countryKey: string;
  country: string;
  summary: string;
  greeting: string;
  formality: string;
  addressStyle: string;
  pace: string;
  languageNote: string;
  prefer: string[];
  avoid: string[];
  source: "generated" | "manual";
  isApproved: boolean;
  editedBy: string | null;
  generatedAt: string | null;
  updatedAt: string;
};

export type TrainingLesson = {
  id: string;
  countryKey: string | null;
  kind: "do" | "avoid" | "note";
  lesson: string;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
};

type NormRow = {
  country_key: string; country: string; summary: string; greeting: string; formality: string;
  address_style: string; pace: string; language_note: string; prefer: string[] | null; avoid: string[] | null;
  source: string; is_approved: boolean; edited_by: string | null; generated_at: string | null; updated_at: string;
};

/** One country, one row, however the country happens to be spelled or cased. */
export function countryKey(country: string) {
  return String(country || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\b(the|republic of|kingdom of|state of|federal)\b/g, " ")
    .replace(/[^a-z]+/g, " ")
    .trim()
    .replace(/\s+/g, "-");
}

function fromRow(row: NormRow): CountryNorms {
  return {
    countryKey: row.country_key,
    country: row.country,
    summary: row.summary || "",
    greeting: row.greeting || "",
    formality: row.formality || "",
    addressStyle: row.address_style || "",
    pace: row.pace || "",
    languageNote: row.language_note || "",
    prefer: row.prefer || [],
    avoid: row.avoid || [],
    source: row.source === "manual" ? "manual" : "generated",
    isApproved: Boolean(row.is_approved),
    editedBy: row.edited_by,
    generatedAt: row.generated_at,
    updatedAt: row.updated_at,
  };
}

export async function getCountryNorms(country: string): Promise<CountryNorms | null> {
  const key = countryKey(country);
  if (!key) return null;
  const row = await glashMaybeOne<NormRow>(
    `select * from public.prospect_country_norms where country_key = $1`,
    [key],
  ).catch(() => null);
  return row ? fromRow(row) : null;
}

export async function listCountryNorms(): Promise<CountryNorms[]> {
  const rows = await glashQuery<NormRow>(
    `select * from public.prospect_country_norms order by country`,
  ).catch(() => []);
  return rows.map(fromRow);
}

/**
 * What the model is asked to find out. It is asked for business custom, not
 * for culture in general, and it is told to say plainly when a country has no
 * strong convention rather than inventing one.
 */
const RESEARCH_SYSTEM = [
  "You advise a brand and design studio on how to make a first approach to a company in a given country, by email, without an introduction.",
  "Describe the business custom that a local senior professional would recognise: how a stranger opens, how people are addressed, how directly business is raised, how formality is read, and what reads as presumptuous or improper there.",
  "Be concrete and practical. Every line must be something a writer can act on in one email.",
  "Describe prevailing professional custom, never a stereotype about the people. Say nothing about religion, ethnicity, politics or national character.",
  "Where a country has no strong convention, or where custom varies widely by sector or language region, say so plainly instead of inventing a rule.",
  "Use ASCII characters only. Never use em dashes or en dashes.",
  'Return only JSON: {"summary":"","greeting":"","formality":"","address_style":"","pace":"","language_note":"","prefer":[],"avoid":[]}',
  "summary: two sentences on how a first approach lands in this country.",
  "greeting: how to open an email to a company team there.",
  "formality: how formal to be, and what signals respect.",
  "address_style: how to refer to people and the company, including titles and name order where it matters.",
  "pace: how soon to come to the point, and what a reasonable first ask looks like.",
  "language_note: which language to write in and any wording that matters, including when English is normal in business.",
  "prefer: three to six short things that read as respectful there.",
  "avoid: three to six short things that read as improper, pushy or careless there.",
].join("\n");

/** Researches one country and stores it. A hand-edited country is left alone. */
export async function generateCountryNorms(country: string, options: { force?: boolean; actor?: string } = {}) {
  const key = countryKey(country);
  if (!key) return null;

  const existing = await getCountryNorms(country);
  if (existing && existing.source === "manual" && !options.force) return existing;

  const { text } = await chatComplete(
    [
      { role: "system", content: RESEARCH_SYSTEM },
      { role: "user", content: `Country: ${country}` },
    ],
    { model: WRITING_MODEL, temperature: 0.2, max_tokens: 900, response_format: { type: "json_object" } },
  );

  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "")); } catch { parsed = {}; }
  const clean = cleanDeep(parsed) as Record<string, unknown>;
  const line = (value: unknown, max = 600) => cleanCopy(typeof value === "string" ? value : "").slice(0, max);
  const list = (value: unknown) =>
    (Array.isArray(value) ? value : []).map((entry) => cleanCopy(String(entry)).slice(0, 200)).filter(Boolean).slice(0, 8);

  if (!line(clean.summary)) return existing;

  const row = await glashMaybeOne<NormRow>(
    `insert into public.prospect_country_norms
       (country_key, country, summary, greeting, formality, address_style, pace, language_note, prefer, avoid, source, generated_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[],$10::text[],'generated',now(),now())
     on conflict (country_key) do update set
       country = excluded.country,
       summary = excluded.summary,
       greeting = excluded.greeting,
       formality = excluded.formality,
       address_style = excluded.address_style,
       pace = excluded.pace,
       language_note = excluded.language_note,
       prefer = excluded.prefer,
       avoid = excluded.avoid,
       source = 'generated',
       generated_at = now(),
       updated_at = now()
     returning *`,
    [
      key, cleanCopy(country).slice(0, 120), line(clean.summary), line(clean.greeting, 300), line(clean.formality, 400),
      line(clean.address_style, 400), line(clean.pace, 400), line(clean.language_note, 400),
      list(clean.prefer), list(clean.avoid),
    ],
  );
  void options.actor;
  return row ? fromRow(row) : existing;
}

/**
 * The norms for a country, researched now if we have never looked at it.
 * A failure here is never allowed to stop an email being written.
 */
export async function ensureCountryNorms(country: string | null | undefined): Promise<CountryNorms | null> {
  if (!country) return null;
  const existing = await getCountryNorms(country);
  if (existing) return existing;
  try {
    return await generateCountryNorms(country);
  } catch {
    return null;
  }
}

/** Saves a hand-written correction. Editing marks the country as ours. */
export async function saveCountryNorms(input: Partial<CountryNorms> & { country: string }, editedBy: string) {
  const key = countryKey(input.country);
  if (!key) return null;
  const line = (value: unknown, max = 600) => cleanCopy(typeof value === "string" ? value : "").slice(0, max);
  const list = (value: unknown) =>
    (Array.isArray(value) ? value : []).map((entry) => cleanCopy(String(entry)).slice(0, 200)).filter(Boolean).slice(0, 8);

  const row = await glashMaybeOne<NormRow>(
    `insert into public.prospect_country_norms
       (country_key, country, summary, greeting, formality, address_style, pace, language_note, prefer, avoid, source, is_approved, edited_by, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[],$10::text[],'manual',$11,$12,now())
     on conflict (country_key) do update set
       country = excluded.country,
       summary = excluded.summary,
       greeting = excluded.greeting,
       formality = excluded.formality,
       address_style = excluded.address_style,
       pace = excluded.pace,
       language_note = excluded.language_note,
       prefer = excluded.prefer,
       avoid = excluded.avoid,
       source = 'manual',
       is_approved = excluded.is_approved,
       edited_by = excluded.edited_by,
       updated_at = now()
     returning *`,
    [
      key, cleanCopy(input.country).slice(0, 120), line(input.summary), line(input.greeting, 300), line(input.formality, 400),
      line(input.addressStyle, 400), line(input.pace, 400), line(input.languageNote, 400),
      list(input.prefer), list(input.avoid), input.isApproved !== false, editedBy.slice(0, 200),
    ],
  );
  return row ? fromRow(row) : null;
}

export async function deleteCountryNorms(country: string) {
  const key = countryKey(country);
  if (!key) return;
  await glashQuery(`delete from public.prospect_country_norms where country_key = $1`, [key]);
}

/** Lessons that apply everywhere, plus those for this country. */
export async function listTrainingLessons(country?: string | null): Promise<TrainingLesson[]> {
  const key = country ? countryKey(country) : "";
  const rows = await glashQuery<{ id: string; country_key: string | null; kind: string; lesson: string; is_active: boolean; created_by: string | null; created_at: string }>(
    key
      ? `select * from public.prospect_outreach_training
          where is_active and (country_key is null or country_key = $1)
          order by country_key nulls first, created_at`
      : `select * from public.prospect_outreach_training order by country_key nulls first, created_at`,
    key ? [key] : [],
  ).catch(() => []);
  return rows.map((row) => ({
    id: row.id,
    countryKey: row.country_key,
    kind: row.kind === "do" || row.kind === "avoid" ? row.kind : "note",
    lesson: row.lesson,
    isActive: row.is_active,
    createdBy: row.created_by,
    createdAt: row.created_at,
  }));
}

export async function addTrainingLesson(input: { country?: string | null; kind?: string; lesson: string; createdBy: string }) {
  const lesson = cleanCopy(input.lesson).slice(0, 600);
  if (!lesson) return null;
  const kind = input.kind === "do" || input.kind === "avoid" ? input.kind : "note";
  const key = input.country ? countryKey(input.country) : null;
  const row = await glashMaybeOne<{ id: string }>(
    `insert into public.prospect_outreach_training (country_key, kind, lesson, created_by)
     values ($1,$2,$3,$4) returning id`,
    [key || null, kind, lesson, input.createdBy.slice(0, 200)],
  );
  return row?.id || null;
}

export async function setTrainingLessonActive(id: string, isActive: boolean) {
  await glashQuery(`update public.prospect_outreach_training set is_active = $2 where id = $1::uuid`, [id, isActive]);
}

export async function deleteTrainingLesson(id: string) {
  await glashQuery(`delete from public.prospect_outreach_training where id = $1::uuid`, [id]);
}

/**
 * The norms and lessons as one instruction the writer can follow. Returns an
 * empty string when we know nothing about the country, so the writer simply
 * falls back to its own voice rather than being handed empty rules.
 */
export function countryVoiceInstruction(norms: CountryNorms | null, lessons: TrainingLesson[] = []) {
  const parts: string[] = [];
  if (norms) {
    parts.push(
      `This company is based in ${norms.country}. Make the approach the way a first approach is properly made there, so it reads as respectful rather than improper.`,
    );
    if (norms.summary) parts.push(`How a first approach lands there: ${norms.summary}`);
    if (norms.greeting) parts.push(`Opening: ${norms.greeting}`);
    if (norms.formality) parts.push(`Formality: ${norms.formality}`);
    if (norms.addressStyle) parts.push(`Addressing people and the company: ${norms.addressStyle}`);
    if (norms.pace) parts.push(`Pace and the first ask: ${norms.pace}`);
    if (norms.languageNote) parts.push(`Language: ${norms.languageNote}`);
    if (norms.prefer.length) parts.push(`Reads as respectful there: ${norms.prefer.join("; ")}.`);
    if (norms.avoid.length) parts.push(`Reads as improper there, so avoid it: ${norms.avoid.join("; ")}.`);
    parts.push("Follow these customs within the CDS Space voice. Where a custom and the voice disagree, the local custom wins on greeting, formality and pace, and the voice still governs honesty, specificity and the absence of sales language.");
  }
  const dos = lessons.filter((entry) => entry.kind === "do").map((entry) => entry.lesson);
  const donts = lessons.filter((entry) => entry.kind === "avoid").map((entry) => entry.lesson);
  const notes = lessons.filter((entry) => entry.kind === "note").map((entry) => entry.lesson);
  // What the team has taught us outranks the researched custom.
  if (dos.length) parts.push(`Our team has learned to do this, and it takes precedence: ${dos.join("; ")}.`);
  if (donts.length) parts.push(`Our team has learned never to do this: ${donts.join("; ")}.`);
  if (notes.length) parts.push(`Notes from our team: ${notes.join("; ")}.`);
  return parts.join("\n");
}

/** Everything the writer needs for one company, in one call. */
export async function outreachGuidanceFor(country: string | null | undefined) {
  const [norms, lessons] = await Promise.all([
    ensureCountryNorms(country),
    listTrainingLessons(country).catch(() => [] as TrainingLesson[]),
  ]);
  return { norms, lessons, instruction: countryVoiceInstruction(norms, lessons) };
}
