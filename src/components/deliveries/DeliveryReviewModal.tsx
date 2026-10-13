"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Check, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Loader2, X,
} from "lucide-react";

/**
 * Reviewing a delivery where the decision is made.
 *
 * Approval used to mean leaving the queue for the deliveries desk, which in
 * practice meant approving on a file count. The work opens here instead:
 * images and PDFs render in place, everything else is one click from
 * downloading, and the approve button sits beside what it is approving.
 */

type DeliveryFile = {
  id: string;
  name: string;
  path: string;
  size: number;
  kind: string;
  mimeType: string | null;
  url: string;
  previewUrl: string | null;
};

type Loaded = {
  delivery: { id: string; title: string; description: string | null; status: string; version: number; externalUrl: string | null };
  files: DeliveryFile[];
};

function formatBytes(bytes: number) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function isImage(file: DeliveryFile) {
  return file.kind === "image" || (file.mimeType || "").startsWith("image/");
}

function isPdf(file: DeliveryFile) {
  return (file.mimeType || "").includes("pdf") || file.name.toLowerCase().endsWith(".pdf");
}

function isVideo(file: DeliveryFile) {
  return (file.mimeType || "").startsWith("video/") || /\.(mp4|mov|webm)$/i.test(file.name);
}

export function DeliveryReviewModal({
  deliveryId,
  summary,
  onClose,
  onApprove,
  approving,
}: {
  deliveryId: string;
  summary?: string;
  onClose: () => void;
  onApprove?: () => void | Promise<void>;
  approving?: boolean;
}) {
  const [data, setData] = useState<Loaded | null>(null);
  const [active, setActive] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/admin/clients/deliveries/${deliveryId}/files`, { cache: "no-store" });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload.ok) throw new Error(payload.error || "The files could not be opened.");
        if (!cancelled) setData({ delivery: payload.delivery, files: payload.files || [] });
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : "The files could not be opened.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [deliveryId]);

  const files = data?.files || [];
  const step = useCallback((direction: 1 | -1) => {
    setActive((current) => {
      if (!files.length) return 0;
      return (current + direction + files.length) % files.length;
    });
  }, [files.length]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "ArrowRight") step(1);
      if (event.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, step]);

  const current = files[active];

  return (
    <div
      className="layer-modal fixed inset-0 flex items-stretch justify-center bg-[#07133B]/70 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => { if (event.currentTarget === event.target) onClose(); }}
    >
      <div role="dialog" aria-modal="true" aria-label="Review this delivery" className="flex h-full w-full max-w-5xl flex-col overflow-hidden bg-white sm:h-[88vh] sm:rounded-2xl sm:border sm:border-slate-200 sm:shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
          <div className="min-w-0">
            <h2 className="truncate text-[15px] font-semibold text-[#07133B]">{data?.delivery.title || "Delivery"}</h2>
            <p className="mt-0.5 text-[11.5px] text-slate-500">
              {files.length} {files.length === 1 ? "file" : "files"}
              {data?.delivery.version && data.delivery.version > 1 ? ` · version ${data.delivery.version}` : ""}
              {summary ? ` · ${summary}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onApprove && (
              <button
                type="button"
                onClick={() => void onApprove()}
                disabled={approving}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3.5 text-[12px] font-semibold text-white hover:bg-[#083EC0] disabled:opacity-60"
              >
                {approving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Approve
              </button>
            )}
            <button type="button" onClick={onClose} aria-label="Close" className="grid h-9 w-9 place-items-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700">
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {data?.delivery.description && (
          <p className="border-b border-slate-100 bg-slate-50/60 px-5 py-2.5 text-[12px] leading-5 text-slate-600">{data.delivery.description}</p>
        )}

        <div className="relative min-h-0 flex-1 bg-[#F4F6FB]">
          {loading ? (
            <div className="grid h-full place-items-center"><Loader2 className="h-6 w-6 animate-spin text-[#0A4FE8]" /></div>
          ) : error ? (
            <div className="grid h-full place-items-center px-6 text-center text-sm text-rose-700">{error}</div>
          ) : !current ? (
            <div className="grid h-full place-items-center px-6 text-center">
              <div>
                <FileText className="mx-auto h-8 w-8 text-slate-300" />
                <p className="mt-2 text-sm font-semibold text-[#07133B]">No files on this delivery</p>
                {data?.delivery.externalUrl && (
                  <a href={data.delivery.externalUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#0A4FE8] hover:underline">
                    <ExternalLink className="h-3.5 w-3.5" /> Open the shared Drive link
                  </a>
                )}
              </div>
            </div>
          ) : (
            <>
              {isImage(current) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={current.url} alt={current.name} className="h-full w-full object-contain p-4" />
              ) : isPdf(current) ? (
                <iframe title={current.name} src={current.url} className="h-full w-full border-0 bg-white" />
              ) : isVideo(current) ? (
                <video src={current.url} controls className="h-full w-full bg-black object-contain" />
              ) : (
                <div className="grid h-full place-items-center px-6 text-center">
                  <div>
                    <FileText className="mx-auto h-8 w-8 text-slate-300" />
                    <p className="mt-2 text-sm font-semibold text-[#07133B]">{current.name}</p>
                    <p className="mt-1 text-[12px] text-slate-400">{formatBytes(current.size)} · opens outside the browser</p>
                    <a href={`${current.url}?download=1`} className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3.5 py-2 text-[12px] font-semibold text-white hover:bg-[#083EC0]">
                      <Download className="h-4 w-4" /> Download to review
                    </a>
                  </div>
                </div>
              )}

              {files.length > 1 && (
                <>
                  <button type="button" onClick={() => step(-1)} aria-label="Previous file" className="absolute left-3 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-slate-600 shadow-md hover:bg-white">
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button type="button" onClick={() => step(1)} aria-label="Next file" className="absolute right-3 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-white/90 text-slate-600 shadow-md hover:bg-white">
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              )}
            </>
          )}
        </div>

        {files.length > 0 && (
          <div className="border-t border-slate-100 px-4 py-3">
            <div className="flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-[11.5px] text-slate-500" title={current?.path}>
                {current?.path}{current?.size ? ` · ${formatBytes(current.size)}` : ""}
              </p>
              {current && (
                <a href={`${current.url}?download=1`} className="inline-flex shrink-0 items-center gap-1.5 text-[11.5px] font-semibold text-slate-500 hover:text-[#0A4FE8]">
                  <Download className="h-3.5 w-3.5" /> Download
                </a>
              )}
            </div>
            <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
              {files.map((file, index) => (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => setActive(index)}
                  title={file.path}
                  className={`grid h-14 w-20 shrink-0 place-items-center overflow-hidden rounded-lg border transition ${
                    index === active ? "border-[#0A4FE8] ring-2 ring-blue-100" : "border-slate-200 hover:border-blue-200"
                  }`}
                >
                  {file.previewUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={file.previewUrl} alt={file.name} className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <span className="px-1 text-[9px] font-semibold uppercase text-slate-400">
                      {file.name.split(".").pop()?.slice(0, 4) || "file"}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
