"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, FileText, Gauge, Loader2, Upload } from "lucide-react";
import { UniversalShareButton } from "@/components/share/UniversalShareButton";
import { CompanyProfileReader } from "@/components/deals/CompanyProfileReader";
import { appAlert } from "@/lib/app-notify";
import { renderAndUploadProfilePages } from "@/lib/render-profile-pages";

/**
 * The company profile, on a page of its own.
 *
 * It used to be a file behind a button: opening it either downloaded a PDF or,
 * when the stored name carried an emoji, failed outright. A profile is the
 * document we put in front of a prospect, so it gets what an invoice gets: an
 * address, a reader, a download, and a link that can be sent.
 */

type Profile = {
  file_name: string;
  size_bytes: number;
  uploaded_by: string | null;
  uploaded_at: string;
  share_token: string | null;
  share_enabled: boolean;
  /** How many pages have been rendered for fast reading. */
  page_count: number;
};

function megabytes(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function CompanyProfilePage() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [rendered, setRendered] = useState<{ page: number; total: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/deals/company-profile", { cache: "no-store" });
      const payload = await response.json().catch(() => ({}));
      if (response.ok) setProfile(payload.profile || null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const replace = async (file: File) => {
    setBusy("upload");
    setRendered(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/admin/deals/company-profile", { method: "POST", body: form });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "The profile could not be uploaded.");
      setProfile(payload.profile || null);

      // The pages are drawn here, once, so nobody reading the profile has to
      // download the document and render it themselves. A failure is reported
      // but does not undo the upload: the reader falls back to the document.
      setBusy("render");
      try {
        await renderAndUploadProfilePages({
          file,
          endpoint: "/api/admin/deals/company-profile/pages",
          onProgress: (progress) => setRendered(progress),
        });
        await load();
      } catch (renderError) {
        await appAlert(`The profile was uploaded, but its pages could not be prepared: ${renderError instanceof Error ? renderError.message : "unknown error"}. It will still open, just more slowly.`);
      }
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The profile could not be uploaded.");
    } finally {
      setBusy(null);
      setRendered(null);
    }
  };

  /**
   * Prepares the pages for a profile that was uploaded before this existed,
   * or whose rendering failed. Downloads the document once, draws each page,
   * and stores them. Nothing about the profile itself changes.
   */
  const preparePages = async () => {
    setBusy("render");
    setRendered(null);
    try {
      const response = await fetch("/api/admin/deals/company-profile?download=1", { cache: "no-store" });
      if (!response.ok) throw new Error("The profile could not be read.");
      await renderAndUploadProfilePages({
        file: await response.blob(),
        endpoint: "/api/admin/deals/company-profile/pages",
        onProgress: (progress) => setRendered(progress),
      });
      await load();
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "The pages could not be prepared.");
    } finally {
      setBusy(null);
      setRendered(null);
    }
  };

  const setSharing = async (enabled: boolean) => {
    setBusy("share");
    try {
      const response = await fetch("/api/admin/deals/company-profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ share_enabled: enabled }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error || "Sharing could not be changed.");
      setProfile(payload.profile || null);
    } catch (error) {
      await appAlert(error instanceof Error ? error.message : "Sharing could not be changed.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[920px] p-4 md:p-6 lg:p-8">
      <Link href="/admin/deals/proposals" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-[#0A4FE8]">
        <ArrowLeft className="h-4 w-4" /> Proposals
      </Link>

      <div className="mt-4 rounded-[24px] border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        {/* Stacked on a phone, one row from the small breakpoint up, so the
            file name and its size keep the full width of the card instead of
            whatever the button group leaves over. */}
        <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-[#07133B]">Company profile</h1>
            {loading ? (
              <p className="mt-1 inline-flex items-center gap-2 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading</p>
            ) : profile ? (
              <p className="mt-1 text-sm text-slate-500">
                {profile.file_name} · {megabytes(profile.size_bytes)} · uploaded{" "}
                {new Date(profile.uploaded_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                {profile.uploaded_by ? ` by ${profile.uploaded_by}` : ""}
              </p>
            ) : (
              <p className="mt-1 text-sm text-slate-500">No profile has been uploaded yet.</p>
            )}
            {profile && (
              <p className="mt-1 text-xs text-slate-400">
                {profile.page_count
                  ? `${profile.page_count} pages prepared, so it opens instantly for readers.`
                  : "Pages are not prepared yet, so readers download the whole document before the first page appears."}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInput}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void replace(file);
              }}
            />
            {profile && (
              // A download endpoint, not a page: a Link would route to it
              // client side and hand back JSON instead of a file.
              // eslint-disable-next-line @next/next/no-html-link-for-pages
              <a
                href="/api/admin/deals/company-profile?download=1&attachment=1"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-4 text-sm font-semibold text-white hover:bg-[#083EC0]"
              >
                <Download className="h-4 w-4" /> Download
              </a>
            )}
            {profile?.share_enabled && profile.share_token ? (
              <UniversalShareButton
                title="CDS Space company profile"
                text="The CDS Space company profile."
                url={`/company-profile/${profile.share_token}`}
                label="Share"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700"
              />
            ) : profile ? (
              <button
                type="button"
                onClick={() => void setSharing(true)}
                disabled={busy === "share"}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8] disabled:opacity-60"
              >
                {busy === "share" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />} Create a share link
              </button>
            ) : null}
            {profile && !profile.page_count && (
              <button
                type="button"
                onClick={() => void preparePages()}
                disabled={busy === "render"}
                title="Draw each page once so the profile opens instantly for everyone who reads it"
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8] disabled:opacity-60"
              >
                {busy === "render" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gauge className="h-4 w-4" />} Prepare pages
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInput.current?.click()}
              disabled={busy === "upload"}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:border-[#0A4FE8] disabled:opacity-60"
            >
              {busy === "upload" || busy === "render" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {profile ? "Replace" : "Upload"}
            </button>
          </div>
        </div>

        {busy === "render" && (
          <p className="mt-3 text-xs text-slate-500">
            Preparing the pages so the profile opens instantly{rendered ? `, page ${rendered.page} of ${rendered.total}` : ""}.
          </p>
        )}

        {profile?.share_enabled && (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500">
            Anyone with the link can read this profile.
            <button type="button" onClick={() => void setSharing(false)} disabled={busy === "share"} className="font-semibold text-slate-600 underline hover:text-rose-600">
              Turn sharing off
            </button>
          </p>
        )}
      </div>

      {/* The document itself, page by page on the same pale background an
          invoice uses, rather than inside the browser's own PDF viewer. */}
      {profile && (
        <div className="mt-6">
          <CompanyProfileReader
            fileUrl="/api/admin/deals/company-profile?download=1"
            pageCount={profile.page_count}
            pageBaseUrl="/api/admin/deals/company-profile/page"
          />
        </div>
      )}
    </div>
  );
}
