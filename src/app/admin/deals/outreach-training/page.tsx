"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BookOpenCheck, Check, Globe2, Loader2, Plus, RefreshCw, Save, Trash2 } from "lucide-react";

type Norms = {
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

type Lesson = {
  id: string;
  countryKey: string | null;
  kind: "do" | "avoid" | "note";
  lesson: string;
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
};

const KIND_LABELS: Record<Lesson["kind"], string> = { do: "Always do", avoid: "Never do", note: "Note" };
const API = "/api/admin/deals/outreach-training";

/** A multi-line field, since every one of these is a sentence or two. */
function Field({ label, hint, value, onChange, rows = 2 }: { label: string; hint?: string; value: string; onChange: (value: string) => void; rows?: number }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-[#07133B]">{label}</span>
      {hint && <span className="mt-0.5 block text-[11px] text-slate-400">{hint}</span>}
      <textarea
        rows={rows}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0A4FE8]"
      />
    </label>
  );
}

/** One line per entry, which is how these are written and how they are read. */
function ListField({ label, hint, value, onChange }: { label: string; hint: string; value: string[]; onChange: (value: string[]) => void }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-[#07133B]">{label}</span>
      <span className="mt-0.5 block text-[11px] text-slate-400">{hint}</span>
      <textarea
        rows={4}
        value={value.join("\n")}
        onChange={(event) => onChange(event.target.value.split("\n").map((entry) => entry.trim()).filter(Boolean))}
        className="mt-1.5 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-700 outline-none focus:border-[#0A4FE8]"
      />
    </label>
  );
}

export default function OutreachTrainingPage() {
  const [norms, setNorms] = useState<Norms[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [directory, setDirectory] = useState<Array<{ country: string; companies: number }>>([]);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<Norms | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [newCountry, setNewCountry] = useState("");
  const [lessonText, setLessonText] = useState("");
  const [lessonKind, setLessonKind] = useState<Lesson["kind"]>("do");
  const [lessonScope, setLessonScope] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch(API, { cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The training data could not be loaded.");
      setNorms(json.norms || []);
      setLessons(json.lessons || []);
      setDirectory(json.directory || []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The training data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    const match = norms.find((entry) => entry.countryKey === selected);
    setDraft(match ? { ...match } : null);
  }, [norms, selected]);

  // Countries we write to that nobody has researched yet: the work queue.
  const unresearched = useMemo(() => {
    const known = new Set(norms.map((entry) => entry.country.toLowerCase()));
    return directory.filter((entry) => !known.has(entry.country.toLowerCase()));
  }, [directory, norms]);

  async function research(country: string, force = false) {
    setBusy(`research:${country}`);
    setError("");
    setNotice("");
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "research", country, force }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The research could not be run.");
      await load();
      if (json.norms?.countryKey) setSelected(json.norms.countryKey);
      setNotice(`${country} researched. Read it through and correct anything that does not match your experience.`);
      setNewCountry("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The research could not be run.");
    } finally {
      setBusy("");
    }
  }

  async function saveDraft() {
    if (!draft) return;
    setBusy("save");
    setError("");
    setNotice("");
    try {
      const response = await fetch(API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The correction could not be saved.");
      await load();
      setNotice(`${draft.country} saved. Your wording is used from the next email on, and research will not overwrite it.`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The correction could not be saved.");
    } finally {
      setBusy("");
    }
  }

  async function addLesson() {
    if (!lessonText.trim()) return;
    setBusy("lesson");
    setError("");
    try {
      const response = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "lesson", kind: lessonKind, lesson: lessonText, country: lessonScope || null }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "The lesson could not be saved.");
      setLessonText("");
      await load();
      setNotice("Lesson added. The writer follows it ahead of the researched custom.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The lesson could not be saved.");
    } finally {
      setBusy("");
    }
  }

  async function removeLesson(id: string) {
    setBusy(`lesson:${id}`);
    try {
      await fetch(`${API}?lessonId=${encodeURIComponent(id)}`, { method: "DELETE" });
      await load();
    } finally {
      setBusy("");
    }
  }

  async function toggleLesson(lesson: Lesson) {
    setBusy(`lesson:${lesson.id}`);
    try {
      await fetch(API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lessonId: lesson.id, isActive: !lesson.isActive }),
      });
      await load();
    } finally {
      setBusy("");
    }
  }

  return (
    <main className="mx-auto max-w-[1400px] p-4 sm:p-7 lg:p-9">
      <Link href="/admin/deals" className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-[#0A4FE8]">
        <ArrowLeft className="h-4 w-4" /> Deals
      </Link>

      <header className="mt-4 rounded-[24px] border border-slate-200 bg-white p-6 sm:p-8">
        <div className="flex items-start gap-3">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-blue-50 text-[#0A4FE8]"><Globe2 className="h-5 w-5" /></span>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-[#07133B]">Outreach training</h1>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-500">
              How a first approach is properly made in each country, so an email reads as respectful rather than improper.
              Every country is researched once and then belongs to you: correct any line and your wording is what the writer follows.
              Lessons you add outrank the research.
            </p>
          </div>
        </div>
      </header>

      {error && <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>}
      {notice && <div className="mt-4 inline-flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700"><Check className="h-4 w-4" />{notice}</div>}

      {loading ? (
        <div className="mt-6 grid min-h-64 place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
      ) : (
        <div className="mt-6 grid gap-5 lg:grid-cols-[320px_minmax(0,1fr)]">
          <section className="space-y-4">
            <div className="rounded-[20px] border border-slate-200 bg-white p-4">
              <h2 className="text-sm font-semibold text-[#07133B]">Research a country</h2>
              <div className="mt-2 flex gap-2">
                <input
                  value={newCountry}
                  onChange={(event) => setNewCountry(event.target.value)}
                  placeholder="Japan"
                  className="min-w-0 flex-1 rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0A4FE8]"
                />
                <button
                  type="button"
                  disabled={!newCountry.trim() || busy.startsWith("research")}
                  onClick={() => void research(newCountry.trim())}
                  aria-label="Research this country"
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {busy === `research:${newCountry.trim()}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                </button>
              </div>
              {unresearched.length > 0 && (
                <div className="mt-3">
                  <p className="text-[11px] font-semibold text-slate-400">Companies we hold, no customs yet</p>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {unresearched.slice(0, 12).map((entry) => (
                      <button
                        key={entry.country}
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void research(entry.country)}
                        className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-60"
                      >
                        {busy === `research:${entry.country}` ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                        {entry.country} <span className="text-slate-400">{entry.companies}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-[20px] border border-slate-200 bg-white p-2">
              <p className="px-2 py-1.5 text-[11px] font-semibold text-slate-400">Countries ({norms.length})</p>
              {norms.length === 0 ? (
                <p className="px-2 pb-2 text-[12px] text-slate-400">Nothing researched yet.</p>
              ) : norms.map((entry) => (
                <button
                  key={entry.countryKey}
                  type="button"
                  onClick={() => setSelected(entry.countryKey)}
                  className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm ${selected === entry.countryKey ? "bg-blue-50 font-semibold text-[#0A4FE8]" : "text-slate-600 hover:bg-slate-50"}`}
                >
                  <span className="truncate">{entry.country}</span>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${entry.source === "manual" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
                    {entry.source === "manual" ? "Yours" : "Researched"}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-5">
            {draft ? (
              <div className="rounded-[20px] border border-slate-200 bg-white p-5 sm:p-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="text-lg font-bold text-[#07133B]">{draft.country}</h2>
                    <p className="mt-0.5 text-[11.5px] text-slate-400">
                      {draft.source === "manual" ? `Corrected by ${draft.editedBy || "the team"}` : "As researched"} · updated {new Date(draft.updatedAt).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => void research(draft.country, true)}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-sm font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8] disabled:opacity-60"
                      title="Research this country again. It replaces your corrections."
                    >
                      {busy === `research:${draft.country}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Research again
                    </button>
                    <button
                      type="button"
                      disabled={busy === "save"}
                      onClick={() => void saveDraft()}
                      className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save
                    </button>
                  </div>
                </div>

                <div className="mt-5 grid gap-4 md:grid-cols-2">
                  <div className="md:col-span-2">
                    <Field label="How a first approach lands here" value={draft.summary} rows={3} onChange={(value) => setDraft({ ...draft, summary: value })} />
                  </div>
                  <Field label="Opening" hint="How to greet a company team you have never met." value={draft.greeting} onChange={(value) => setDraft({ ...draft, greeting: value })} />
                  <Field label="Formality" hint="How formal to be, and what signals respect." value={draft.formality} onChange={(value) => setDraft({ ...draft, formality: value })} />
                  <Field label="Addressing people" hint="Titles, name order, how to refer to the company." value={draft.addressStyle} onChange={(value) => setDraft({ ...draft, addressStyle: value })} />
                  <Field label="Pace and first ask" hint="How soon to come to the point." value={draft.pace} onChange={(value) => setDraft({ ...draft, pace: value })} />
                  <div className="md:col-span-2">
                    <Field label="Language" hint="Which language to write in, and wording that matters." value={draft.languageNote} onChange={(value) => setDraft({ ...draft, languageNote: value })} />
                  </div>
                  <ListField label="Reads as respectful" hint="One per line." value={draft.prefer} onChange={(value) => setDraft({ ...draft, prefer: value })} />
                  <ListField label="Reads as improper" hint="One per line." value={draft.avoid} onChange={(value) => setDraft({ ...draft, avoid: value })} />
                </div>
              </div>
            ) : (
              <div className="grid min-h-48 place-items-center rounded-[20px] border border-dashed border-slate-200 bg-white text-center">
                <div>
                  <Globe2 className="mx-auto h-7 w-7 text-slate-300" />
                  <p className="mt-2 text-sm font-semibold text-[#07133B]">Pick a country to read and correct</p>
                  <p className="mt-1 text-[12px] text-slate-400">Or research a new one on the left.</p>
                </div>
              </div>
            )}

            <div className="rounded-[20px] border border-slate-200 bg-white p-5 sm:p-6">
              <div className="flex items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-blue-50 text-[#0A4FE8]"><BookOpenCheck className="h-5 w-5" /></span>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-[#07133B]">Teach the writer</h2>
                  <p className="mt-1 text-[12px] leading-5 text-slate-500">
                    Anything you learn from a reply, or already know from working in a market. A lesson is followed ahead of the researched custom.
                  </p>
                </div>
              </div>

              <div className="mt-4 grid gap-2 sm:grid-cols-[150px_minmax(0,1fr)_200px_auto]">
                <select value={lessonKind} onChange={(event) => setLessonKind(event.target.value as Lesson["kind"])} className="h-11 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]">
                  <option value="do">Always do</option>
                  <option value="avoid">Never do</option>
                  <option value="note">Note</option>
                </select>
                <input
                  value={lessonText}
                  onChange={(event) => setLessonText(event.target.value)}
                  placeholder="Open with the company, not with us, and name the city when we have worked there."
                  className="h-11 min-w-0 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]"
                />
                <select value={lessonScope} onChange={(event) => setLessonScope(event.target.value)} className="h-11 rounded-xl border border-slate-200 px-3 text-sm outline-none focus:border-[#0A4FE8]">
                  <option value="">Every country</option>
                  {norms.map((entry) => <option key={entry.countryKey} value={entry.country}>{entry.country}</option>)}
                </select>
                <button
                  type="button"
                  disabled={!lessonText.trim() || busy === "lesson"}
                  onClick={() => void addLesson()}
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {busy === "lesson" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
                </button>
              </div>

              <div className="mt-4 space-y-2">
                {lessons.length === 0 ? (
                  <p className="text-[12px] text-slate-400">Nothing taught yet.</p>
                ) : lessons.map((lesson) => (
                  // The lesson text is `flex-1`, so it has a zero flex basis
                  // and contributes nothing to the line: wrapping alone never
                  // fires, the chip, the scope and the two buttons take their
                  // full width, and the sentence is left with the few pixels
                  // over. Stacked on a phone, one row from the small
                  // breakpoint up.
                  <div key={lesson.id} className={`flex flex-col gap-2 rounded-xl border p-3 sm:flex-row sm:flex-wrap sm:items-center ${lesson.isActive ? "border-slate-200" : "border-slate-100 bg-slate-50 opacity-70"}`}>
                    <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
                      <span className={`shrink-0 rounded-full px-2.5 py-1 text-[10.5px] font-semibold ${lesson.kind === "avoid" ? "bg-rose-50 text-rose-700" : lesson.kind === "do" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                        {KIND_LABELS[lesson.kind]}
                      </span>
                      <span className="min-w-0 flex-1 text-[12.5px] text-slate-700">{lesson.lesson}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="shrink-0 text-[11px] text-slate-400">{lesson.countryKey ? lesson.countryKey.replace(/-/g, " ") : "every country"}</span>
                      <button type="button" onClick={() => void toggleLesson(lesson)} className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                        {lesson.isActive ? "Pause" : "Resume"}
                      </button>
                      <button type="button" onClick={() => void removeLesson(lesson.id)} aria-label={lesson.isActive ? "Delete this lesson" : "Delete this paused lesson"} className="shrink-0 rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50">
                        {busy === `lesson:${lesson.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
