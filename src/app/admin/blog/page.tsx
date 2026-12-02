"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Plus, Pencil, Trash2, Loader2, ArrowLeft, Eye, Search, Users2, X,
  FileText, Send, CalendarClock, EyeOff, Archive, Wand2, ImagePlus,
} from "lucide-react";
import { RichTextEditor } from "@/components/admin/RichTextEditor";
import { AssetUrlField } from "@/components/admin/AssetUrlField";
import {
  BlogVisualGeneratorDialog,
  type GeneratedBlogVisual,
} from "@/components/admin/BlogVisualGeneratorDialog";
import { appAlert, appConfirm, appToast } from "@/lib/app-notify";
import { useBulkSelection, BulkActionBar, BulkRowCheckbox, runBulkAction } from "@/components/ui/BulkSelection";
import { BLOG_CATEGORIES, slugify, type BlogStatus } from "@/lib/blog/constants";

interface Author { id: string; name: string; photo_url: string | null; position: string | null; bio: string | null; social_links: Record<string, string>; }
interface Post {
  id: string; slug: string; title: string; subtitle: string | null; excerpt: string | null;
  cover_url: string | null; category: string; tags: string[]; content: string; series: string | null;
  seo_title: string | null; seo_description: string | null; author_id: string | null; author_name: string | null;
  status: BlogStatus; published_at: string | null; reading_time: number; views: number;
  likes_count: number; dislikes_count: number; sharing_enabled: boolean; reactions_enabled: boolean;
}

const STATUS_META: Record<string, { label: string; cls: string; icon: React.ElementType }> = {
  draft: { label: "Draft", cls: "bg-gray-100 text-gray-600", icon: FileText },
  scheduled: { label: "Scheduled", cls: "bg-amber-50 text-amber-700", icon: CalendarClock },
  published: { label: "Published", cls: "bg-emerald-50 text-emerald-700", icon: Send },
  hidden: { label: "Hidden", cls: "bg-purple-50 text-purple-600", icon: EyeOff },
  archived: { label: "Archived", cls: "bg-gray-100 text-gray-500", icon: Archive },
};

function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 16);
}
function fromLocalInput(local: string) {
  return local ? new Date(local).toISOString() : null;
}

const EMPTY = {
  id: "", title: "", slug: "", subtitle: "", excerpt: "", cover_url: "", category: "Branding",
  tags: "", content: "", series: "", seo_title: "", seo_description: "", author_id: "",
  status: "draft" as BlogStatus, published_at: "", sharing_enabled: true, reactions_enabled: true,
};

/** Stable across renders, so the selection hook does not resubscribe each time. */
const postId = (item: Post) => item.id;

export default function IntelligenceManagerPage() {
  const [bulkBusy, setBulkBusy] = useState(false);
  const [posts, setPosts] = useState<Post[]>([]);
  const [authors, setAuthors] = useState<Author[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"list" | "editor">("list");
  const [form, setForm] = useState({ ...EMPTY });
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [authorsOpen, setAuthorsOpen] = useState(false);
  const [visualDialog, setVisualDialog] = useState<"cover" | "inline" | null>(null);
  const [inlineVisual, setInlineVisual] = useState<{ id: string; src: string; alt: string; title: string } | null>(null);

  const loadPosts = useCallback(async () => {
    const res = await fetch("/api/admin/blog", { credentials: "include", cache: "no-store" });
    const json = await res.json();
    if (json.ok) setPosts(json.posts);
    setLoading(false);
  }, []);
  const loadAuthors = useCallback(async () => {
    const res = await fetch("/api/admin/blog/authors", { credentials: "include", cache: "no-store" });
    const json = await res.json();
    if (json.ok) setAuthors(json.authors);
  }, []);

  useEffect(() => { loadPosts(); loadAuthors(); }, [loadPosts, loadAuthors]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return posts.filter((p) => !q || p.title.toLowerCase().includes(q) || p.category.toLowerCase().includes(q) || (p.author_name || "").toLowerCase().includes(q));
  }, [posts, search]);

  function newPost() {
    setForm({ ...EMPTY });
    setInlineVisual(null);
    setVisualDialog(null);
    setView("editor");
  }
  function editPost(p: Post) {
    setForm({
      id: p.id, title: p.title, slug: p.slug, subtitle: p.subtitle || "", excerpt: p.excerpt || "",
      cover_url: p.cover_url || "", category: p.category, tags: (p.tags || []).join(", "), content: p.content || "",
      series: p.series || "", seo_title: p.seo_title || "", seo_description: p.seo_description || "",
      author_id: p.author_id || "", status: p.status, published_at: toLocalInput(p.published_at),
      sharing_enabled: p.sharing_enabled, reactions_enabled: p.reactions_enabled,
    });
    setInlineVisual(null);
    setVisualDialog(null);
    setView("editor");
  }

  function useGeneratedVisual(visual: GeneratedBlogVisual) {
    if (visual.location === "cover") {
      set("cover_url", visual.url);
      appToast("Cover visual generated and added.");
      return;
    }
    setInlineVisual({
      id: `${Date.now()}-${visual.url}`,
      src: visual.url,
      alt: visual.alt_text,
      title: form.title || "Intelligence visual",
    });
    appToast("Visual inserted at the editor cursor.");
  }

  async function save(statusOverride?: BlogStatus) {
    if (!form.title.trim()) { appAlert("Title is required."); return; }
    const status = statusOverride || form.status;
    if (status === "scheduled" && !form.published_at) { appAlert("Pick a publish date & time to schedule."); return; }
    setSaving(true);
    const payload = {
      ...(form.id ? { id: form.id } : {}),
      title: form.title.trim(), slug: form.slug.trim() || undefined, subtitle: form.subtitle || null,
      excerpt: form.excerpt || null, cover_url: form.cover_url || null, category: form.category,
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean), content: form.content,
      series: form.series || null, seo_title: form.seo_title || null, seo_description: form.seo_description || null,
      author_id: form.author_id || null, status, published_at: fromLocalInput(form.published_at),
      sharing_enabled: form.sharing_enabled, reactions_enabled: form.reactions_enabled,
    };
    try {
      const res = await fetch("/api/admin/blog", {
        method: form.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "Could not save");
      appToast(status === "published" ? "Published" : status === "scheduled" ? "Scheduled" : "Saved");
      await loadPosts();
      setView("list");
    } catch (e) {
      appAlert(e instanceof Error ? e.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }


  /**
   * Removing several articles at once.
   *
   * Each goes through the same single delete the row button uses, so nothing
   * about who may delete what changes.
   */
  /** Which articles are ticked. Over the filtered rows, not every post. */
  const selection = useBulkSelection(filtered, postId);

  async function removeSelected() {
    const targets = selection.selectedItems;
    if (!targets.length) return;
    const names = targets.slice(0, 6).map((item) => item.title).join(", ");
    const rest = targets.length > 6 ? ` and ${targets.length - 6} more` : "";
    if (!(await appConfirm(`Delete ${targets.length} ${targets.length === 1 ? "article" : "articles"}? ${names}${rest}.`))) return;
    setBulkBusy(true);
    const { done, failed } = await runBulkAction(targets, async (post) => {
      const res = await fetch(`/api/admin/blog?id=${post.id}`, { method: "DELETE", credentials: "include" });
      const json = await res.json().catch(() => ({}));
      if (!json.ok) throw new Error(json.error || "It could not be deleted.");
    });
    selection.clear();
    setBulkBusy(false);
    // Both numbers, because reporting a partial run as done is something
    // somebody finds out about later.
    if (failed.length) appAlert(`${done.length} deleted, ${failed.length} could not be: ${failed[0].error}`);
    else appToast(`${done.length} deleted`);
    loadPosts();
  }

  async function remove(p: Post) {
    if (!(await appConfirm(`Delete "${p.title}"? This cannot be undone.`))) return;
    const res = await fetch(`/api/admin/blog?id=${p.id}`, { method: "DELETE", credentials: "include" });
    const json = await res.json();
    if (json.ok) { appToast("Deleted"); loadPosts(); }
    else appAlert(json.error || "Could not delete");
  }

  async function aiFill() {
    if (!form.title.trim()) { appAlert("Add an article title first - the AI writes everything else from it."); return; }
    if (form.content.trim() && !(await appConfirm("Replace the current draft with an AI-generated version?"))) return;
    setAiBusy(true);
    try {
      const res = await fetch("/api/admin/blog/ai", {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "include",
        body: JSON.stringify({ title: form.title, category: form.category }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "AI request failed");
      const r = json.result;
      setForm((f) => ({
        ...f,
        slug: f.slug.trim() || r.slug,
        subtitle: r.subtitle || f.subtitle,
        excerpt: r.excerpt || f.excerpt,
        content: r.content || f.content,
        seo_title: r.seo_title || f.seo_title,
        seo_description: r.seo_description || f.seo_description,
        tags: r.tags?.length ? r.tags.join(", ") : f.tags,
      }));
      appToast("AI filled the fields - review and edit before publishing.");
    } catch (e) {
      appAlert(e instanceof Error ? e.message : "AI request failed");
    } finally {
      setAiBusy(false);
    }
  }

  const set = (k: keyof typeof form, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  /* ---------- Editor view ---------- */
  if (view === "editor") {
    const Field = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => (
      <div className="flex flex-col gap-1.5">
        <label className="text-[12px] font-semibold text-gray-500">{label}</label>
        {children}
        {hint && <span className="text-[11px] text-gray-400">{hint}</span>}
      </div>
    );
    const input = "w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-blue-300";

    return (
      <div className="max-w-[1100px] p-4 sm:p-6 md:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <button onClick={() => setView("list")} className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-[#0A4FE8] sm:min-h-0">
            <ArrowLeft className="w-4 h-4" /> Back to posts
          </button>
          <button onClick={aiFill} disabled={aiBusy} title="Generate everything except the title with AI"
            className="inline-flex items-center gap-2 rounded-xl border border-[#0A4FE8]/30 bg-blue-50 px-4 py-2 text-sm font-semibold text-[#0A4FE8] transition hover:bg-blue-100 disabled:opacity-60">
            {aiBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />}
            {aiBusy ? "Writing…" : "AI fill"}
          </button>
        </div>

        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          {/* Main */}
          <div className="space-y-5">
            <input value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="Article title"
              className="w-full rounded-xl border border-gray-200 bg-white px-4 py-3 text-[18px] font-bold text-[#0D1B39] outline-none focus:border-blue-300 sm:text-[22px]" />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Slug" hint="Auto-generated from the title if left blank.">
                <input value={form.slug} onChange={(e) => set("slug", e.target.value)} placeholder={slugify(form.title) || "article-slug"} className={input} />
              </Field>
              <Field label="Subtitle (optional)">
                <input value={form.subtitle} onChange={(e) => set("subtitle", e.target.value)} className={input} />
              </Field>
            </div>
            <Field label="Excerpt" hint="Short summary shown on cards and in social previews.">
              <textarea value={form.excerpt} onChange={(e) => set("excerpt", e.target.value)} rows={2} className={`${input} resize-none`} />
            </Field>
            <Field label="Content">
              <RichTextEditor
                value={form.content}
                onChange={(html) => set("content", html)}
                placeholder="Write your article…"
                onGenerateVisual={() => setVisualDialog("inline")}
                insertImage={inlineVisual}
              />
            </Field>
            <div className="rounded-2xl border border-gray-100 bg-white p-5">
              <p className="mb-3 text-[12px] font-bold uppercase tracking-wider text-gray-400">SEO</p>
              <div className="space-y-4">
                <Field label="SEO title"><input value={form.seo_title} onChange={(e) => set("seo_title", e.target.value)} className={input} /></Field>
                <Field label="SEO description"><textarea value={form.seo_description} onChange={(e) => set("seo_description", e.target.value)} rows={2} className={`${input} resize-none`} /></Field>
              </div>
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-4">
            <div className="rounded-2xl border border-gray-100 bg-white p-5 space-y-4">
              <Field label="Status">
                <select value={form.status} onChange={(e) => set("status", e.target.value as BlogStatus)} className={input}>
                  <option value="draft">Draft</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="published">Published</option>
                  <option value="hidden">Hidden</option>
                  <option value="archived">Archived</option>
                </select>
              </Field>
              {(form.status === "scheduled" || form.status === "published") && (
                <Field label={form.status === "scheduled" ? "Publish at" : "Published at"}>
                  <input type="datetime-local" value={form.published_at} onChange={(e) => set("published_at", e.target.value)} className={input} />
                </Field>
              )}
              <div className="flex flex-col gap-2 pt-1">
                <button onClick={() => save("published")} disabled={saving}
                  className="flex items-center justify-center gap-2 rounded-xl bg-[#0A4FE8] px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-blue-200 disabled:opacity-60">
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Publish now
                </button>
                <button onClick={() => save()} disabled={saving}
                  className="rounded-xl border border-gray-200 px-4 py-2.5 text-sm font-semibold text-gray-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
                  Save {form.status === "scheduled" ? "& schedule" : "as " + form.status}
                </button>
              </div>
            </div>

            <div className="rounded-2xl border border-gray-100 bg-white p-5 space-y-4">
              <Field label="Category">
                <select value={form.category} onChange={(e) => set("category", e.target.value)} className={input}>
                  {BLOG_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="Author">
                <select value={form.author_id} onChange={(e) => set("author_id", e.target.value)} className={input}>
                  <option value="">- No author -</option>
                  {authors.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </Field>
              <Field label="Series (optional)"><input value={form.series} onChange={(e) => set("series", e.target.value)} placeholder="e.g. Brand Audit Series" className={input} /></Field>
              <Field label="Tags" hint="Comma-separated."><input value={form.tags} onChange={(e) => set("tags", e.target.value)} placeholder="branding, startups" className={input} /></Field>
              <Field label="Cover banner" hint="1920×1080 recommended. Upload PNG/JPG or paste a URL.">
                <AssetUrlField value={form.cover_url} onChange={(url) => set("cover_url", url)} placeholder="https://…" accept="image" folder="blog/covers" />
                <button
                  type="button"
                  onClick={() => setVisualDialog("cover")}
                  className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2.5 text-[12px] font-semibold text-[#0A4FE8] transition hover:bg-blue-100"
                >
                  <ImagePlus className="h-4 w-4" /> Generate cover visual
                </button>
              </Field>
              {form.cover_url && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={form.cover_url} alt="cover" className="aspect-[16/9] w-full rounded-xl object-cover" />
              )}
            </div>

            <div className="rounded-2xl border border-gray-100 bg-white p-5 space-y-3">
              <label className="flex items-center justify-between text-sm font-medium text-gray-600">
                Sharing enabled
                <input type="checkbox" checked={form.sharing_enabled} onChange={(e) => set("sharing_enabled", e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-[#0A4FE8]" />
              </label>
              <label className="flex items-center justify-between text-sm font-medium text-gray-600">
                Reactions enabled
                <input type="checkbox" checked={form.reactions_enabled} onChange={(e) => set("reactions_enabled", e.target.checked)} className="h-4 w-4 rounded border-gray-300 text-[#0A4FE8]" />
              </label>
            </div>
          </div>
        </div>

        <BlogVisualGeneratorDialog
          open={visualDialog !== null}
          location={visualDialog || "inline"}
          articleTitle={form.title}
          postId={form.id || undefined}
          onClose={() => setVisualDialog(null)}
          onGenerated={useGeneratedVisual}
        />
      </div>
    );
  }

  /* ---------- List view ---------- */
  return (
    <div className="max-w-[1280px] p-4 sm:p-6 md:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-[#0A4FE8]">Content</p>
          <h1 className="text-[22px] font-bold tracking-tight text-[#0D1B39] sm:text-[28px]">CDS Space Intelligence</h1>
          <p className="mt-1 text-sm text-gray-500">Research, audits, and market insights for businesses building the future.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => setAuthorsOpen(true)} className="inline-flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm font-semibold text-gray-600 hover:border-[#0A4FE8] hover:text-[#0A4FE8]">
            <Users2 className="w-4 h-4" /> Authors
          </button>
          <button onClick={newPost} className="inline-flex items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-blue-200">
            <Plus className="w-4 h-4" /> New article
          </button>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-gray-100 shadow-sm overflow-hidden">
        <div className="border-b border-gray-100 px-4 py-4 sm:px-6">
          <div className="relative max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search posts…"
              className="h-11 w-full rounded-xl border border-gray-200 bg-gray-50 pl-9 pr-4 text-sm focus:outline-none focus:ring-2 focus:ring-blue-100 sm:h-auto sm:py-2" />
          </div>
        </div>

        {loading ? (
          <div className="py-20 flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-[#0A4FE8]" /></div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center text-gray-400 text-sm">No articles yet. Create your first one.</div>
        ) : (
          <>
          <div className="px-4 pb-1">
            <BulkActionBar selection={selection} noun="article">
              <button
                type="button"
                onClick={removeSelected}
                disabled={bulkBusy}
                className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
              >
                {bulkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                {bulkBusy ? "Deleting..." : `Delete ${selection.selectedCount}`}
              </button>
            </BulkActionBar>
          </div>
          <div className="overflow-x-auto">
          <table className="w-full min-w-[900px]">
            <thead>
              <tr className="border-b border-gray-100 text-left text-[11px] font-semibold text-gray-400">
                <th className="w-10 ps-4"><span className="sr-only">Select</span></th>
                <th className="py-2.5 px-6 font-semibold">Title</th>
                <th className="px-3 font-semibold">Category</th>
                <th className="px-3 font-semibold">Author</th>
                <th className="px-3 font-semibold">Status</th>
                <th className="px-3 font-semibold">Views</th>
                <th className="px-6 font-semibold text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const meta = STATUS_META[p.status] || STATUS_META.draft;
                const Icon = meta.icon;
                return (
                  <tr key={p.id} className={`border-b border-gray-50 transition ${selection.isSelected(p.id) ? "bg-blue-50" : "hover:bg-blue-50/30"}`}>
                    <td className="w-10 ps-4">
                      <BulkRowCheckbox checked={selection.isSelected(p.id)} onChange={() => selection.toggle(p.id)} label={p.title} />
                    </td>
                    <td className="py-3 px-6">
                      <p className="break-words text-[13px] font-semibold text-[#0D1B39]">{p.title}</p>
                      <p className="break-all text-[11px] text-gray-400">/intelligence/{p.slug} · {p.reading_time} min</p>
                    </td>
                    <td className="px-3"><span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-[#0A4FE8]">{p.category}</span></td>
                    <td className="px-3 text-[13px] text-gray-500">{p.author_name || "-"}</td>
                    <td className="px-3"><span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${meta.cls}`}><Icon className="w-3 h-3" />{meta.label}</span></td>
                    <td className="px-3 text-[13px] text-gray-500">{p.views}</td>
                    <td className="px-6">
                      <div className="flex items-center justify-end gap-1">
                        {p.status === "published" && (
                          <Link href={`/intelligence/${p.slug}`} target="_blank" rel="noopener noreferrer" className="p-1.5 rounded-md text-gray-400 hover:text-[#0A4FE8] hover:bg-blue-50" title="View live"><Eye className="w-4 h-4" /></Link>
                        )}
                        <button onClick={() => editPost(p)} className="p-1.5 rounded-md text-gray-400 hover:text-[#0A4FE8] hover:bg-blue-50" title="Edit"><Pencil className="w-4 h-4" /></button>
                        <button onClick={() => remove(p)} className="p-1.5 rounded-md text-gray-400 hover:text-rose-500 hover:bg-rose-50" title="Delete"><Trash2 className="w-4 h-4" /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
          </>
        )}
      </div>

      {authorsOpen && <AuthorsModal authors={authors} onClose={() => setAuthorsOpen(false)} onChanged={loadAuthors} />}
    </div>
  );
}

/* ---------- Authors modal ---------- */

function AuthorsModal({ authors, onClose, onChanged }: { authors: Author[]; onClose: () => void; onChanged: () => void }) {
  const [editing, setEditing] = useState<Partial<Author> | null>(null);
  const input = "w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-100";

  async function save() {
    if (!editing?.name?.trim()) { appAlert("Name is required."); return; }
    const method = editing.id ? "PATCH" : "POST";
    const res = await fetch("/api/admin/blog/authors", {
      method, headers: { "Content-Type": "application/json" }, credentials: "include",
      body: JSON.stringify(editing),
    });
    const json = await res.json();
    if (json.ok) { appToast("Saved"); setEditing(null); onChanged(); }
    else appAlert(json.error || "Could not save");
  }
  async function remove(id: string) {
    if (!(await appConfirm("Delete this author?"))) return;
    const res = await fetch(`/api/admin/blog/authors?id=${id}`, { method: "DELETE", credentials: "include" });
    const json = await res.json();
    if (json.ok) { appToast("Deleted"); onChanged(); }
  }

  return (
    <div className="layer-modal fixed inset-0 flex items-end justify-center bg-black/40 p-0 pt-10 sm:items-center sm:p-4" onClick={onClose}>
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:max-h-[85vh] sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-4 sm:px-6">
          <h2 className="text-lg font-semibold text-[#0D1B39]">Authors</h2>
          <button onClick={onClose} aria-label="Close authors" className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg p-1 text-gray-400 hover:bg-gray-100 sm:min-h-0 sm:min-w-0"><X className="w-5 h-5" /></button>
        </div>
        <div className="space-y-4 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-6">
          {editing ? (
            <div className="space-y-3">
              <input placeholder="Name" value={editing.name || ""} onChange={(e) => setEditing({ ...editing, name: e.target.value })} className={input} />
              <input placeholder="Position" value={editing.position || ""} onChange={(e) => setEditing({ ...editing, position: e.target.value })} className={input} />
              <AssetUrlField placeholder="Photo URL" value={editing.photo_url || ""} onChange={(url) => setEditing({ ...editing, photo_url: url })} accept="image" folder="blog/authors" />
              <textarea placeholder="Bio" rows={3} value={editing.bio || ""} onChange={(e) => setEditing({ ...editing, bio: e.target.value })} className={`${input} resize-none`} />
              <div className="flex justify-end gap-2">
                <button onClick={() => setEditing(null)} className="rounded-xl border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-500">Cancel</button>
                <button onClick={save} className="rounded-xl bg-[#0A4FE8] px-4 py-2 text-sm font-semibold text-white">Save</button>
              </div>
            </div>
          ) : (
            <>
              <button onClick={() => setEditing({ name: "" })} className="inline-flex items-center gap-2 rounded-xl bg-blue-50 px-4 py-2 text-sm font-semibold text-[#0A4FE8]">
                <Plus className="w-4 h-4" /> Add author
              </button>
              <div className="space-y-2">
                {authors.length === 0 && <p className="text-sm text-gray-400">No authors yet.</p>}
                {authors.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 rounded-xl border border-gray-100 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[#0D1B39]">{a.name}</p>
                      {a.position && <p className="text-[11px] text-gray-400">{a.position}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button onClick={() => setEditing(a)} className="p-1.5 rounded-md text-gray-400 hover:text-[#0A4FE8] hover:bg-blue-50"><Pencil className="w-4 h-4" /></button>
                      <button onClick={() => remove(a.id)} className="p-1.5 rounded-md text-gray-400 hover:text-rose-500 hover:bg-rose-50"><Trash2 className="w-4 h-4" /></button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
