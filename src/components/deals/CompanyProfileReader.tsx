"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useSelectedLanguage } from "@/lib/use-selected-language";

/**
 * The company profile, read a page at a time.
 *
 * Three things make this fast. The document is opened over HTTP range
 * requests, so the reader fetches the few kilobytes behind the page it is
 * drawing instead of ten megabytes before it draws anything. Pages render as
 * they come near the viewport, one after another, so a twenty page profile
 * costs the same as a one page profile to open. And the first two pages are
 * kept in the browser's cache, so coming back to the link paints immediately
 * rather than starting again.
 *
 * The cache is keyed on the file's ETag, so replacing the profile drops the
 * old pages without anyone having to clear anything.
 */

// v2: the first version keyed pages by URL fragment, and Cache Storage
// ignores fragments, so every page shared one key and page one was served
// page two's image.
const CACHE_NAME = "cds-company-profile-pages-v2";
const STALE_CACHES = ["cds-company-profile-pages-v1"];
/** Only the opening pages are worth keeping: they are what a reader sees first. */
const CACHED_PAGES = 2;
/** Enough for a sharp page on a retina screen without rendering a poster. */
const RENDER_SCALE = 1.6;

type Rendered = { page: number; url: string; width: number; height: number };

let runtimePromise: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null = null;

type PdfDocument = Awaited<ReturnType<typeof import("pdfjs-dist/legacy/build/pdf.mjs").getDocument>["promise"]>;
type OpenDocument = { pdf: PdfDocument; etag: string };
const openDocuments = new Map<string, Promise<OpenDocument>>();

function loadPdfRuntime() {
  if (!runtimePromise) {
    runtimePromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      return pdfjs;
    });
  }
  return runtimePromise;
}

async function openCache() {
  if (typeof caches === "undefined") return null;
  try {
    // Drop the version that stored every page under one key.
    for (const stale of STALE_CACHES) await caches.delete(stale).catch(() => undefined);
    return await caches.open(CACHE_NAME);
  } catch {
    // Private windows and blocked site data both land here. The reader still
    // works; it just starts from scratch each visit.
    return null;
  }
}

/**
 * Opens the profile once, however many times the component mounts.
 *
 * pdf.js is handed the bytes rather than the address: given a url it never
 * settles its document promise in this build. The body is read as it arrives
 * so there is a real figure to show while it does.
 */
async function openProfileDocument(fileUrl: string, onProgress: (value: number) => void): Promise<OpenDocument> {
  const existing = openDocuments.get(fileUrl);
  if (existing) {
    onProgress(1);
    return existing;
  }

  const work = (async () => {
    const pdfjs = await loadPdfRuntime();
    const response = await fetch(fileUrl, { cache: "force-cache" });
    if (!response.ok) throw new Error("The profile could not be opened.");

    const total = Number(response.headers.get("content-length") || 0);
    const etag = response.headers.get("etag") || "";
    let data: Uint8Array;
    if (total > 0 && response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        onProgress(Math.min(1, received / total));
      }
      data = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    } else {
      data = new Uint8Array(await response.arrayBuffer());
    }
    onProgress(1);

    const pdf = await pdfjs.getDocument({ data }).promise;
    return { pdf, etag };
  })();

  openDocuments.set(fileUrl, work);
  work.catch(() => openDocuments.delete(fileUrl));
  return work;
}

/**
 * The profile's words in the visitor's language.
 *
 * The pages are artwork and stay exactly as they were designed. This fetches
 * what those pages say, translated, so a reader who does not read English can
 * follow the document rather than look at it. English asks for nothing, and a
 * translation that fails leaves the pages alone instead of putting an error
 * over a document that is working perfectly well.
 */
function useProfileTranslation(textUrl?: string) {
  const lang = useSelectedLanguage();
  const [pages, setPages] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setPages({});
    setFailed(false);
    if (!textUrl || lang === "en") return;
    let cancelled = false;
    setBusy(true);
    fetch(`${textUrl}?lang=${encodeURIComponent(lang)}`, { cache: "no-store" })
      .then(async (response) => {
        const json = await response.json().catch(() => ({}));
        if (cancelled) return;
        if (!response.ok || !json.ok) { setFailed(true); return; }
        const next: Record<number, string> = {};
        for (const entry of json.pages || []) {
          if (entry && typeof entry.text === "string" && entry.text.trim()) next[Number(entry.page)] = entry.text.trim();
        }
        setPages(next);
        setFailed(Object.keys(next).length === 0);
      })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [textUrl, lang]);

  const notice = lang === "en" || !textUrl
    ? ""
    : busy
      ? "Reading the profile in your language"
      : failed
        ? "This profile could not be translated, so it is shown as it was written."
        : "The pages are the designed document in English. Under each one is what it says, in your language.";

  return { lang, pages, busy, notice };
}

export function CompanyProfileReader({
  fileUrl,
  pageCount: storedPageCount = 0,
  pageBaseUrl,
  textUrl,
}: {
  fileUrl: string;
  /** Where this profile's words can be read in the visitor's language. */
  textUrl?: string;
  /** Pages rendered when the profile was uploaded, if there are any. */
  pageCount?: number;
  /**
   * Where the rendered pages live; page n is `${pageBaseUrl}/${n}`.
   *
   * A string rather than a function that builds the address: this component
   * is rendered from a server component on the shared page, and a function
   * prop cannot cross that boundary. React replaced it with an error
   * reference, which is what made the public link return 500.
   */
  pageBaseUrl?: string;
}) {
  const translation = useProfileTranslation(textUrl);
  // The fast path: the pages already exist as images, so there is no document
  // to download and nothing to render. The browser lazy loads them itself.
  if (storedPageCount > 0 && pageBaseUrl) {
    return (
      <div className="mx-auto flex max-w-[820px] flex-col gap-5">
        {translation.notice && (
          <p className="rounded-[14px] border border-blue-100 bg-white px-4 py-3 text-xs text-slate-600 shadow-[0_12px_34px_rgba(15,40,90,0.07)]">
            {translation.busy && <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin text-[#0A4FE8]" />}
            {translation.notice}
          </p>
        )}
        {Array.from({ length: storedPageCount }, (_, index) => index + 1).map((number) => (
          <figure key={number} className="m-0">
            <div className="overflow-hidden rounded-[16px] border border-blue-100 bg-white shadow-[0_12px_34px_rgba(15,40,90,0.07)]">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`${pageBaseUrl}/${number}`}
                alt={`Page ${number}`}
                className="block w-full"
                loading={number <= 2 ? "eager" : "lazy"}
                decoding="async"
                fetchPriority={number === 1 ? "high" : "auto"}
              />
            </div>
            {/* What the designed page says, in the visitor's language. */}
            {translation.pages[number] ? (
              <figcaption className="mt-2 rounded-[14px] border border-blue-100 bg-white px-4 py-3 text-sm leading-6 text-slate-700 shadow-[0_12px_34px_rgba(15,40,90,0.05)]">
                {translation.pages[number]}
              </figcaption>
            ) : null}
          </figure>
        ))}
      </div>
    );
  }

  return <DocumentReader fileUrl={fileUrl} textUrl={textUrl} />;
}

/**
 * The fallback: render the document in the reader's browser.
 *
 * Used for a profile uploaded before the pages were prepared, or one whose
 * page rendering failed. Correct, just slower, because the whole file has to
 * arrive before anything can be drawn.
 */
function DocumentReader({ fileUrl, textUrl }: { fileUrl: string; textUrl?: string }) {
  const translation = useProfileTranslation(textUrl);
  const [pages, setPages] = useState<Rendered[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [shape, setShape] = useState<{ width: number; height: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(true);
  /** How much of the file has arrived, while it is still arriving. */
  const [progress, setProgress] = useState<number | null>(null);

  const documentRef = useRef<PdfDocument | null>(null);
  const requested = useRef(new Set<number>());
  const queue = useRef<number[]>([]);
  const draining = useRef(false);
  const createdUrls = useRef<string[]>([]);
  const etag = useRef<string>("");
  const shapeRef = useRef<{ width: number; height: number } | null>(null);

  /** Remembers the first page's shape so later slots size themselves before drawing. */
  const noteShape = useCallback((width: number, height: number) => {
    if (shapeRef.current || !width || !height) return;
    shapeRef.current = { width, height };
    setShape({ width, height });
  }, []);

  /** Draws one page and files it in order. */
  const renderPage = useCallback(async (number: number) => {
    const pdf = documentRef.current;
    if (!pdf) return;

    const cache = await openCache();
    // A path, not a fragment: Cache Storage keys on the URL without its
    // fragment, so "#p1" and "#p2" were the same entry.
    const cacheKey = `https://company-profile.cache/${encodeURIComponent(etag.current || "v0")}/${encodeURIComponent(fileUrl)}/page-${number}`;
    if (cache && number <= CACHED_PAGES) {
      const hit = await cache.match(cacheKey).catch(() => undefined);
      if (hit) {
        const blob = await hit.blob();
        const url = URL.createObjectURL(blob);
        createdUrls.current.push(url);
        const width = Number(hit.headers.get("x-page-width")) || 0;
        const height = Number(hit.headers.get("x-page-height")) || 0;
        setPages((current) => [...current, { page: number, url, width, height }].sort((a, b) => a.page - b.page));
        noteShape(width, height);
        return;
      }
    }

    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("This browser cannot display the profile.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    page.cleanup();
    canvas.width = 1;
    canvas.height = 1;
    if (!blob) return;

    if (cache && number <= CACHED_PAGES) {
      await cache.put(cacheKey, new Response(blob, {
        headers: {
          "Content-Type": "image/webp",
          "x-page-width": String(viewport.width),
          "x-page-height": String(viewport.height),
        },
      })).catch(() => undefined);
    }

    const url = URL.createObjectURL(blob);
    createdUrls.current.push(url);
    setPages((current) => [...current, { page: number, url, width: viewport.width, height: viewport.height }].sort((a, b) => a.page - b.page));
    noteShape(viewport.width, viewport.height);
  }, [fileUrl, noteShape]);

  /** One page at a time, in the order they were asked for. */
  const drain = useCallback(async () => {
    if (draining.current) return;
    draining.current = true;
    try {
      while (queue.current.length) {
        const next = queue.current.shift()!;
        await renderPage(next).catch(() => undefined);
      }
    } finally {
      draining.current = false;
      setWorking(false);
    }
  }, [renderPage]);

  const request = useCallback((number: number) => {
    if (number < 1 || requested.current.has(number)) return;
    requested.current.add(number);
    queue.current.push(number);
    setWorking(true);
    void drain();
  }, [drain]);

  useEffect(() => {
    let cancelled = false;
    const urls = createdUrls.current;

    void (async () => {
      try {
        const opened = await openProfileDocument(fileUrl, (value) => {
          if (!cancelled) setProgress(value);
        });
        etag.current = opened.etag;
        documentRef.current = opened.pdf;
        if (cancelled) return;
        setPageCount(opened.pdf.numPages);
        // The opening pages at once; the rest when they are scrolled to.
        for (let number = 1; number <= Math.min(CACHED_PAGES, opened.pdf.numPages); number += 1) request(number);
      } catch (openError) {
        if (!cancelled) {
          setError(openError instanceof Error ? openError.message : "The profile could not be opened.");
          setWorking(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      for (const url of urls) URL.revokeObjectURL(url);
      createdUrls.current = [];
    };
  }, [fileUrl, request]);

  if (error) {
    return (
      <div className="mx-auto max-w-[820px] rounded-[16px] border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-700">
        {error} You can still download it with the button above.
      </div>
    );
  }

  // Nothing is laid out until the document says how many pages it has. A
  // placeholder the height of a page, drawn before we know anything, pushes
  // the loading state off the bottom of the screen and reads as a page that
  // failed to appear.
  const slots = pageCount ? Array.from({ length: pageCount }, (_, index) => index + 1) : [];
  const aspect = shape ? `${shape.width} / ${shape.height}` : "1 / 1.414";

  return (
    <div className="mx-auto flex max-w-[820px] flex-col gap-5">
      {translation.notice && (
        <p className="rounded-[14px] border border-blue-100 bg-white px-4 py-3 text-xs text-slate-600 shadow-[0_12px_34px_rgba(15,40,90,0.07)]">
          {translation.busy && <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin text-[#0A4FE8]" />}
          {translation.notice}
        </p>
      )}
      {slots.map((number) => {
        const rendered = pages.find((entry) => entry.page === number);
        return (
          <PageSlot
            key={number}
            number={number}
            rendered={rendered}
            aspect={aspect}
            onNear={() => request(number)}
            translation={translation.pages[number] || ""}
          />
        );
      })}

      {!pageCount && (
        <div className="rounded-[16px] border border-blue-100 bg-white px-5 py-12 shadow-[0_12px_34px_rgba(15,40,90,0.07)]">
          <p className="flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-[#0A4FE8]" />
            {progress !== null && progress < 1 ? `Loading the profile, ${Math.round(progress * 100)}%` : "Opening the profile"}
          </p>
          <div className="mx-auto mt-3 h-1 w-56 overflow-hidden rounded-full bg-blue-100">
            <div
              className="h-full rounded-full bg-[#0A4FE8] transition-all duration-300"
              style={{ width: `${Math.round((progress ?? 0) * 100)}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One page, drawn when it is nearly on screen.
 *
 * The slot keeps the page's shape before there is anything to show, so the
 * document does not jump about as pages arrive, and asks for its page a screen
 * or so ahead of being read.
 */
function PageSlot({
  number,
  rendered,
  aspect,
  onNear,
  translation,
}: {
  number: number;
  rendered?: Rendered;
  aspect: string;
  onNear: () => void;
  /** What this page says in the visitor's language, when it is not English. */
  translation?: string;
}) {
  const holder = useRef<HTMLElement | null>(null);
  const asked = useRef(false);

  useEffect(() => {
    if (rendered || asked.current) return;
    const node = holder.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") { asked.current = true; onNear(); return; }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !asked.current) {
        asked.current = true;
        onNear();
        observer.disconnect();
      }
    }, { rootMargin: "800px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [rendered, onNear]);

  return (
    <figure className="m-0">
      {/* The page keeps its own shape, so the document does not jump about as
          pages arrive. The translation sits under it rather than over it: the
          designed page is still the thing being read. */}
      <div
        ref={holder as React.RefObject<HTMLDivElement>}
        className="overflow-hidden rounded-[16px] border border-blue-100 bg-white shadow-[0_12px_34px_rgba(15,40,90,0.07)]"
        style={{ aspectRatio: rendered ? `${rendered.width} / ${rendered.height}` : aspect }}
      >
        {rendered ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={rendered.url} alt={`Page ${number}`} className="block w-full" decoding="async" />
        ) : (
          <div className="grid h-full place-items-center">
            <span className="text-xs font-semibold text-slate-300">{number}</span>
          </div>
        )}
      </div>
      {translation ? (
        <figcaption className="mt-2 rounded-[14px] border border-blue-100 bg-white px-4 py-3 text-sm leading-6 text-slate-700 shadow-[0_12px_34px_rgba(15,40,90,0.05)]">
          {translation}
        </figcaption>
      ) : null}
    </figure>
  );
}
