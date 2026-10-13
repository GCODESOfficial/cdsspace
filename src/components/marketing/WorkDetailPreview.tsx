"use client";

/* eslint-disable @next/next/no-img-element */

import { useEffect, useState } from "react";
import Image from "next/image";
import { isPdfUrl } from "@/lib/work-asset";
import WorkAsset from "@/components/marketing/WorkAsset";

/**
 * The body of a project page: hero, about, metadata and gallery.
 *
 * This is the one rendering of a project, shared by the public overlay and by
 * the admin editor's live preview. Keeping it in a single component is the
 * point: an admin arranging a project sees the page the client will see, not a
 * second implementation that drifts from it.
 */

export interface WorkPreviewFields {
  title: string | null;
  description: string | null;
  category: string | null;
  industry: string | null;
  project_scope: string | null;
  deliverables: string | null;
  timeline: string | null;
}

export interface WorkPreviewImage {
  /** Stable key. Any unique string: a row id, a position, an object URL. */
  id: string;
  url: string;
}

/**
 * Normalize a possibly-null text field into an array of non-empty, trimmed
 * lines. Accepts newline- or comma-separated input. Returns null when there
 * are no usable values.
 */
export function splitLines(input: string | null | undefined): string[] | null {
  if (!input) return null;
  const parts = input
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : null;
}

/**
 * Measure an image's real pixel dimensions by loading it in a detached
 * `<img>` element. Resolves null on error. Runs client-side only.
 */
export function getImageDims(src: string): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(null);
    const img = new window.Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Picks the hero the public page would pick, by probing real pixel sizes.
 *
 * Escalating match:
 *   1. First image measured to be ~1920x1080 (+/-50 px tolerance).
 *   2. Any 16:9-ish image (aspect 1.7-1.85) with width >= 1200 px.
 *   3. The work's cover image.
 *   4. The first row of project images.
 *
 * Returns null while measuring has not produced an answer yet.
 */
export function useHeroUrl(images: WorkPreviewImage[], coverImage: string | null) {
  const [heroUrl, setHeroUrl] = useState<string | null>(null);
  // Measuring is keyed on the urls themselves, so re-ordering or swapping one
  // image re-runs it while an unrelated field edit does not.
  const key = `${coverImage || ""}|${images.map((img) => img.url).join("|")}`;

  useEffect(() => {
    let cancelled = false;

    (async () => {
      // PDFs are not images: never measure them or pick them as the hero.
      const urls = images.map((img) => img.url).filter((url) => url && !isPdfUrl(url));

      const measured = await Promise.all(
        urls.map(async (url) => {
          const dims = await getImageDims(url);
          return dims ? { url, ...dims } : null;
        }),
      );
      if (cancelled) return;

      const valid = measured.filter(Boolean) as { url: string; w: number; h: number }[];

      const exact = valid.find((m) => Math.abs(m.w - 1920) <= 50 && Math.abs(m.h - 1080) <= 50);
      if (exact) return setHeroUrl(exact.url);

      const widescreen = valid.find((m) => {
        const ratio = m.w / m.h;
        return ratio >= 1.7 && ratio <= 1.85 && m.w >= 1200;
      });
      if (widescreen) return setHeroUrl(widescreen.url);

      setHeroUrl((coverImage && !isPdfUrl(coverImage) ? coverImage : null) ?? urls[0] ?? null);
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return [heroUrl, setHeroUrl] as const;
}

export function WorkDetailPreview({
  work,
  images,
  heroUrl,
  onHeroFailed,
  emptyMessage = "This project has no images uploaded yet.",
}: {
  work: WorkPreviewFields | null;
  /** Every project image, in order. The hero is filtered out of the gallery. */
  images: WorkPreviewImage[];
  heroUrl: string | null;
  onHeroFailed?: () => void;
  emptyMessage?: string;
}) {
  const [failedImages, setFailedImages] = useState<Set<string>>(() => new Set());
  const gallery = heroUrl ? images.filter((img) => img.url !== heroUrl) : images;

  return (
    <>
      {heroUrl && (
        <div data-cds-work-preview className="relative w-full aspect-video bg-gray-100">
          <Image
            src={heroUrl}
            alt={work?.title ?? ""}
            fill
            priority
            unoptimized
            sizes="(min-width: 960px) 960px, 100vw"
            onError={onHeroFailed}
            draggable={false}
            className="object-cover"
          />
        </div>
      )}

      <div className="px-5 md:px-10 py-8 md:py-12">
        {work?.description && (
          <section className="mb-10 md:mb-14">
            <p className="text-[#9CA3AF] text-xs md:text-sm font-medium uppercase tracking-wide mb-2">
              About
            </p>
            <p className="text-[#4B5563] text-[15px] md:text-[17px] leading-[1.7] font-medium max-w-[720px] whitespace-pre-line">
              {work.description}
            </p>
          </section>
        )}

        <section className="grid grid-cols-2 md:grid-cols-4 gap-6 md:gap-8 pb-10 md:pb-14 border-b border-gray-100">
          <Meta label="Industry" lines={splitLines(work?.industry)} />
          <Meta
            label="Project Scope"
            lines={splitLines(work?.project_scope) ?? splitLines(work?.category)}
          />
          <Meta label="Deliverables" lines={splitLines(work?.deliverables)} />
          <Meta label="Timeline" lines={splitLines(work?.timeline)} />
        </section>

        {gallery.length > 0 && (
          <section className="mt-10 md:mt-14">
            <p className="text-[#9CA3AF] text-xs md:text-sm font-medium uppercase tracking-wide mb-4">
              Gallery
            </p>
            <div className="flex flex-col gap-3 md:gap-5">
              {gallery.map((img) => (
                <div
                  key={img.id}
                  data-cds-work-preview
                  className="relative w-full rounded-xl md:rounded-2xl overflow-hidden bg-gray-100"
                >
                  {isPdfUrl(img.url) ? (
                    <WorkAsset url={img.url} alt={work?.title ?? ""} />
                  ) : failedImages.has(img.url) ? (
                    <div className="flex min-h-[220px] items-center justify-center bg-[#050713] px-6 text-center text-sm font-medium text-white/45">
                      Project image unavailable
                    </div>
                  ) : (
                    <img
                      src={img.url}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      onError={() => setFailedImages((prev) => new Set(prev).add(img.url))}
                      className="w-full h-auto block"
                    />
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {gallery.length === 0 && !heroUrl && (
          <p className="mt-10 text-center text-gray-400 text-sm">{emptyMessage}</p>
        )}
      </div>
    </>
  );
}

function Meta({ label, lines }: { label: string; lines: string[] | null }) {
  return (
    <div>
      <p className="text-[#9CA3AF] text-[11px] md:text-xs font-semibold uppercase tracking-wide mb-2">
        {label}
      </p>
      {lines && lines.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {lines.map((item, i) => (
            <li key={i} className="text-[#040B37] text-sm md:text-[15px] font-medium leading-snug">
              {item}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[#9CA3AF] text-sm md:text-[15px] font-medium">-</p>
      )}
    </div>
  );
}
