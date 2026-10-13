"use client";

/* eslint-disable @next/next/no-img-element */

import { useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import Image from "next/image";
import NextLink from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { X, Loader2, Maximize2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { slugifyTitle } from "@/lib/work-slug";
import { UniversalShareButton } from "@/components/share/UniversalShareButton";
import {
    WorkDetailPreview,
    useHeroUrl,
    type WorkPreviewImage,
} from "@/components/marketing/WorkDetailPreview";

interface WorkRow {
    id: string;
    title: string;
    description: string | null;
    category: string | null;
    cover_image: string | null;
    created_at: string;
    industry: string | null;
    project_scope: string | null;
    deliverables: string | null;
    timeline: string | null;
}

interface WorkImageRow {
    id: string;
    work_id: string;
    image_url: string;
    position: number | null;
}

interface WorkDetailOverlayProps {
    workId: string | null;
    onClose: () => void;
}

/**
 * Full-screen overlay shown when a work card is clicked.
 *
 * Hero selection (escalating match):
 *   1. First image measured to be ~1920x1080 (±50 px tolerance).
 *   2. Any 16:9-ish image (aspect 1.7–1.85) with width >= 1200 px.
 *   3. The work's `cover_image`.
 *   4. The first row from `work_images`.
 *
 * Dimensions are read client-side with `new Image()` - no DB column needed.
 */
export function WorkDetailOverlay({ workId, onClose }: WorkDetailOverlayProps) {
    const [work, setWork] = useState<WorkRow | null>(null);
    const [images, setImages] = useState<WorkImageRow[]>([]);
    const [loading, setLoading] = useState(false);

    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();

    // Keep the URL in sync with the open workId so a shareable deep link exists.
    useEffect(() => {
        if (typeof window === "undefined") return;
        const currentId = searchParams.get("id");
        if (workId != null && currentId !== String(workId)) {
            const next = new URLSearchParams(searchParams.toString());
            next.set("id", String(workId));
            router.replace(`${pathname}?${next.toString()}`, { scroll: false });
        } else if (workId == null && currentId) {
            const next = new URLSearchParams(searchParams.toString());
            next.delete("id");
            const qs = next.toString();
            router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
        }
    }, [workId, pathname, router, searchParams]);

    const slug = work?.title ? slugifyTitle(work.title) : null;
    const detailHref = slug ? `/work/${slug}` : null;
    const shareUrl =
        typeof window !== "undefined" && detailHref
            ? `${window.location.origin}${detailHref}`
            : "";

    const shareText = work?.title
        ? `${work.title} - by CDS Space`
        : "Check out this project by CDS Space.";
    // Fetch work + images whenever a new workId is set.
    useEffect(() => {
        if (workId == null) {
            setWork(null);
            setImages([]);
            return;
        }

        let cancelled = false;
        setLoading(true);

        (async () => {
            const [{ data: w }, { data: imgs }] = await Promise.all([
                supabase
                    .from("works")
                    .select("id, title, description, category, cover_image, created_at, industry, project_scope, deliverables, timeline")
                    .eq("id", workId)
                    .maybeSingle(),
                supabase
                    .from("work_images")
                    .select("id, work_id, image_url, position")
                    .eq("work_id", workId)
                    .order("position", { ascending: true, nullsFirst: false }),
            ]);

            if (cancelled) return;
            setWork((w as WorkRow | null) ?? null);
            setImages((imgs as WorkImageRow[] | null) ?? []);
            setLoading(false);
        })();

        return () => {
            cancelled = true;
        };
    }, [workId]);

    // The hero is chosen by the same rule the admin preview uses.
    const previewImages: WorkPreviewImage[] = useMemo(
        () => images.map((img) => ({ id: img.id, url: img.image_url })),
        [images],
    );
    const [heroUrl, setHeroUrl] = useHeroUrl(previewImages, work?.cover_image ?? null);

    // Lock body scroll while open, Escape to close.
    useEffect(() => {
        if (workId == null) return;

        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";

        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") onClose();
        };
        document.addEventListener("keydown", onKey);

        return () => {
            document.body.style.overflow = prevOverflow;
            document.removeEventListener("keydown", onKey);
        };
    }, [workId, onClose]);

    const gallery = heroUrl ? images.filter((img) => img.image_url !== heroUrl) : images;

    return (
        <AnimatePresence>
            {workId != null && (
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    onClick={onClose}
                    className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm overflow-y-auto"
                >
                    <motion.div
                        initial={{ y: 40, opacity: 0 }}
                        animate={{ y: 0, opacity: 1 }}
                        exit={{ y: 40, opacity: 0 }}
                        transition={{ type: "spring", damping: 30, stiffness: 260 }}
                        onClick={(e) => e.stopPropagation()}
                        className="relative min-h-full w-full md:max-w-[960px] mx-auto bg-white md:my-8 md:rounded-3xl overflow-hidden shadow-2xl"
                    >
                        {/* Header */}
                        <header className="sticky top-0 z-20 bg-white/95 backdrop-blur px-5 md:px-10 py-4 flex items-center justify-between gap-3 border-b border-gray-100">
                            <div className="min-w-0 flex items-center gap-3">
                                <h2 className="text-[#040B37] text-[18px] md:text-[22px] font-semibold tracking-tight truncate">
                                    {work?.title ?? (loading ? "Loading…" : "-")}
                                </h2>
                                {work?.category && (
                                    <span className="shrink-0 hidden sm:inline-block px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-semibold uppercase tracking-wide">
                                        Completed
                                    </span>
                                )}
                            </div>
                            <div className="shrink-0 flex items-center gap-2">
                                {detailHref && (
                                    <>
                                        <NextLink
                                            href={detailHref}
                                            aria-label="Open full project view"
                                            title="Open full view"
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 text-gray-600 text-sm font-medium hover:bg-gray-50 hover:text-[#040B37] transition"
                                        >
                                            <Maximize2 className="w-4 h-4" />
                                            <span className="hidden sm:inline">Expand</span>
                                        </NextLink>
                                        <UniversalShareButton
                                            title={work?.title || "CDS Space project"}
                                            text={shareText}
                                            url={shareUrl}
                                            className="min-h-0 rounded-xl border-gray-200 px-3 py-2 text-sm font-medium text-gray-600 shadow-none hover:bg-gray-50 hover:text-[#040B37]"
                                        />
                                    </>
                                )}
                                <button
                                    type="button"
                                    onClick={onClose}
                                    aria-label="Close project"
                                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 text-gray-600 text-sm font-medium hover:bg-gray-50 hover:text-[#040B37] transition"
                                >
                                    <span className="hidden sm:inline">Close</span>
                                    <X className="w-4 h-4" />
                                </button>
                            </div>
                        </header>

                        {loading && !work ? (
                            <div className="py-24 flex items-center justify-center text-gray-400">
                                <Loader2 className="w-5 h-5 animate-spin" />
                            </div>
                        ) : (
                            <>
                                <WorkDetailPreview
                                    work={work}
                                    images={previewImages}
                                    heroUrl={heroUrl}
                                    onHeroFailed={() => setHeroUrl(null)}
                                />
                            </>
                        )}
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>
    );
}
