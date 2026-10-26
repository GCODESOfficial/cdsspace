"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, X } from "lucide-react";

/**
 * The page, and the marks on it.
 *
 * Both sides of Sign a Doc show the same thing: the document as it really
 * looks, with signatures and stamps that can be dragged onto it. The owner's
 * studio and the invited signer's page therefore share this file, so a mark
 * cannot land in one place for the sender and another for the signer.
 *
 * Positions are percentages of the page. The page is drawn at whatever width
 * the screen allows, the export measures in PDF points, and neither needs to
 * know the other's units.
 */

export type CanvasMark = {
  id: string;
  kind: "signature" | "stamp" | "initials" | "date" | "text";
  page: number;
  x: number;
  y: number;
  width: number;
  height: number | null;
  rotation: number;
  assetUrl: string | null;
  textValue: string | null;
  isPlaceholder: boolean;
  /** False for a mark the viewer may see but not move. */
  editable?: boolean;
  label?: string | null;
};

export type RenderedPage = { page: number; url: string; width: number; height: number };

let runtimePromise: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null = null;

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

/**
 * Turns the uploaded file into page images.
 *
 * A PDF is rendered page by page at a readable density; an uploaded image is
 * already its own page. Pages are produced as blob URLs and revoked on the way
 * out, so a long contract does not leave fifty bitmaps in memory.
 */
export function useRenderedPages(input: { url: string | null; sourceKind: "pdf" | "image"; scale?: number }) {
  const [pages, setPages] = useState<RenderedPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** How much of the file has arrived, 0 to 1, or null when the size is unknown. */
  const [progress, setProgress] = useState<number | null>(null);

  useEffect(() => {
    if (!input.url) { setPages([]); return; }
    let cancelled = false;
    const created: string[] = [];

    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(input.url!, { cache: "no-store" });
        if (!response.ok) throw new Error("The document could not be opened.");

        // Read the body as it arrives rather than waiting for all of it. A
        // large document otherwise shows nothing at all for as long as it
        // takes to download, which on a share link reads as a broken page.
        const total = Number(response.headers.get("content-length") || 0);
        let blob: Blob;
        if (total > 0 && response.body) {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let received = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            received += value.byteLength;
            if (!cancelled) setProgress(Math.min(1, received / total));
          }
          blob = new Blob(chunks as BlobPart[], { type: response.headers.get("content-type") || "application/pdf" });
        } else {
          blob = await response.blob();
        }
        if (!cancelled) setProgress(1);

        if (input.sourceKind === "image") {
          const url = URL.createObjectURL(blob);
          created.push(url);
          const size = await new Promise<{ width: number; height: number }>((resolve) => {
            const image = new Image();
            image.onload = () => resolve({ width: image.naturalWidth || 1000, height: image.naturalHeight || 1414 });
            image.onerror = () => resolve({ width: 1000, height: 1414 });
            image.src = url;
          });
          if (cancelled) return;
          setPages([{ page: 1, url, ...size }]);
          return;
        }

        const pdfjs = await loadPdfRuntime();
        const task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
        const pdf = await task.promise;
        const rendered: RenderedPage[] = [];
        for (let number = 1; number <= pdf.numPages; number += 1) {
          if (cancelled) break;
          const page = await pdf.getPage(number);
          const viewport = page.getViewport({ scale: input.scale || 1.6 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext("2d", { alpha: false });
          if (!context) throw new Error("This browser cannot display the document.");
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvas, canvasContext: context, viewport }).promise;
          const pageBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.92));
          page.cleanup();
          canvas.width = 1;
          canvas.height = 1;
          if (!pageBlob) continue;
          const url = URL.createObjectURL(pageBlob);
          created.push(url);
          rendered.push({ page: number, url, width: viewport.width, height: viewport.height });
          if (!cancelled) setPages([...rendered]);
        }
        await task.destroy().catch(() => undefined);
      } catch (loadError) {
        if (!cancelled) setError(loadError instanceof Error ? loadError.message : "The document could not be opened.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      for (const url of created) URL.revokeObjectURL(url);
    };
  }, [input.url, input.sourceKind, input.scale]);

  return { pages, loading, error, progress };
}

/**
 * One page with its marks, draggable and resizable.
 *
 * Pointer events rather than mouse events, because a signature is very often
 * placed on a phone, and a resize handle that only answers a mouse is a
 * feature that does not exist for half the people using it.
 */
export function SignPage({
  page,
  marks,
  selectedId,
  onSelect,
  onChange,
  onCommit,
  onPlace,
  onDuplicate,
  onRemove,
  removeLabel,
}: {
  page: RenderedPage;
  marks: CanvasMark[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: (id: string, next: { x: number; y: number; width?: number }) => void;
  onCommit: (id: string) => void;
  /** Clicking an empty part of the page, when the caller is placing something. */
  onPlace?: (page: number, x: number, y: number) => void;
  /** Shown on the selected mark: a copy of it, nudged beside the original. */
  onDuplicate?: (id: string) => void;
  /** Shown on the selected mark when the caller lets it be taken away. */
  onRemove?: (id: string) => void;
  /** Wording for the remove button, where "Delete" is not what happens. */
  removeLabel?: string;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; mode: "move" | "resize"; pointerId: number; offsetX: number; offsetY: number; startWidth: number; startX: number } | null>(null);

  const pageMarks = useMemo(() => marks.filter((mark) => mark.page === page.page), [marks, page.page]);

  const percentFromEvent = useCallback((event: { clientX: number; clientY: number }) => {
    const box = surface.current?.getBoundingClientRect();
    if (!box || !box.width || !box.height) return { x: 0, y: 0 };
    return {
      x: ((event.clientX - box.left) / box.width) * 100,
      y: ((event.clientY - box.top) / box.height) * 100,
    };
  }, []);

  const startMove = (event: React.PointerEvent, mark: CanvasMark, mode: "move" | "resize") => {
    if (mark.editable === false) return;
    event.preventDefault();
    event.stopPropagation();
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    const point = percentFromEvent(event);
    drag.current = {
      id: mark.id,
      mode,
      pointerId: event.pointerId,
      offsetX: point.x - mark.x,
      offsetY: point.y - mark.y,
      startWidth: mark.width,
      startX: point.x,
    };
    onSelect(mark.id);
  };

  const move = (event: React.PointerEvent) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.preventDefault();
    const point = percentFromEvent(event);
    const mark = pageMarks.find((entry) => entry.id === current.id);
    if (!mark) return;
    if (current.mode === "move") {
      onChange(current.id, {
        // Kept on the page, with a little overhang allowed: a signature often
        // runs past a line on purpose.
        x: Math.max(-5, Math.min(100, point.x - current.offsetX)),
        y: Math.max(-5, Math.min(100, point.y - current.offsetY)),
      });
    } else {
      const width = Math.max(4, Math.min(100, current.startWidth + (point.x - current.startX)));
      onChange(current.id, { x: mark.x, y: mark.y, width });
    }
  };

  const end = (event: React.PointerEvent) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    onCommit(current.id);
  };

  return (
    <div
      ref={surface}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onClick={(event) => {
        if (event.target !== surface.current) return;
        if (onPlace) {
          const point = percentFromEvent(event);
          onPlace(page.page, point.x, point.y);
        } else {
          onSelect(null);
        }
      }}
      className="relative mx-auto w-full select-none overflow-visible rounded-xl border border-slate-200 bg-white shadow-sm"
      style={{ aspectRatio: `${page.width} / ${page.height}` }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={page.url} alt={`Page ${page.page}`} className="pointer-events-none absolute inset-0 h-full w-full rounded-xl object-contain" draggable={false} />

      {pageMarks.map((mark) => {
        const selected = mark.id === selectedId;
        const movable = mark.editable !== false;
        return (
          <div
            key={mark.id}
            onPointerDown={(event) => startMove(event, mark, "move")}
            style={{
              left: `${mark.x}%`,
              top: `${mark.y}%`,
              width: `${mark.width}%`,
              transform: mark.rotation ? `rotate(${mark.rotation}deg)` : undefined,
              transformOrigin: "top left",
            }}
            className={`absolute ${movable ? "cursor-move touch-none" : "cursor-default"} ${
              selected ? "outline outline-2 outline-offset-2 outline-[#0A4FE8]" : ""
            } ${mark.isPlaceholder ? "rounded-lg border-2 border-dashed border-[#0A4FE8] bg-blue-50/70" : ""}`}
          >
            {mark.assetUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={mark.assetUrl} alt={mark.kind} className="pointer-events-none block w-full" draggable={false} />
            ) : mark.kind === "text" || mark.kind === "date" ? (
              <span
                className="pointer-events-none block whitespace-pre text-slate-900"
                style={{ fontSize: `${Math.max(8, (mark.height || 2.6) * 10)}px`, lineHeight: 1.2 }}
              >
                {mark.textValue}
              </span>
            ) : (
              <span className="pointer-events-none block px-2 py-3 text-center text-[11px] font-semibold text-[#0A4FE8]">
                {mark.label || "Signature goes here"}
              </span>
            )}

            {selected && movable && onDuplicate && (
              <div
                onPointerDown={(event) => event.stopPropagation()}
                className={`absolute left-0 flex gap-1 ${mark.y < 9 ? "top-full mt-2" : "bottom-full mb-2"}`}
              >
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); onDuplicate(mark.id); }}
                  className="inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-lg bg-[#0A4FE8] px-2 text-[11px] font-semibold text-white shadow"
                >
                  <Copy className="h-3 w-3" /> Duplicate
                </button>
              </div>
            )}

            {selected && movable && onRemove && (
              <button
                type="button"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => { event.stopPropagation(); onRemove(mark.id); }}
                aria-label={`Remove this ${mark.kind}`}
                title="Remove"
                className="absolute -right-2.5 -top-2.5 grid h-6 w-6 place-items-center rounded-full border-2 border-white bg-[#0A4FE8] text-white shadow hover:bg-rose-600"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2.5} />
              </button>
            )}

            {selected && movable && (
              <span
                onPointerDown={(event) => startMove(event, mark, "resize")}
                aria-label="Resize"
                className="absolute -bottom-1.5 -right-1.5 h-4 w-4 cursor-nwse-resize touch-none rounded-full border-2 border-white bg-[#0A4FE8] shadow"
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Draw a signature with a finger or a mouse.
 *
 * Offered because most people do not have a signature saved as a transparent
 * PNG, and asking them to make one is how a signing link gets abandoned. The
 * result is a cut-out PNG so the page shows through around the strokes.
 */
export function SignaturePad({ onReady, height = 180 }: { onReady: (blob: Blob) => void; height?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ratio = window.devicePixelRatio || 1;
    const box = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(box.width * ratio));
    canvas.height = Math.max(1, Math.floor(height * ratio));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.scale(ratio, ratio);
    context.lineWidth = 2.4;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = "#0f172a";
  }, [height]);

  const point = (event: React.PointerEvent) => {
    const box = canvasRef.current!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  return (
    <div>
      <canvas
        ref={canvasRef}
        style={{ height }}
        className="w-full touch-none rounded-xl border border-dashed border-slate-300 bg-white"
        onPointerDown={(event) => {
          event.preventDefault();
          (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
          const context = canvasRef.current?.getContext("2d");
          if (!context) return;
          drawing.current = true;
          const { x, y } = point(event);
          context.beginPath();
          context.moveTo(x, y);
        }}
        onPointerMove={(event) => {
          if (!drawing.current) return;
          const context = canvasRef.current?.getContext("2d");
          if (!context) return;
          const { x, y } = point(event);
          context.lineTo(x, y);
          context.stroke();
          setDirty(true);
        }}
        onPointerUp={() => { drawing.current = false; }}
        onPointerLeave={() => { drawing.current = false; }}
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            const canvas = canvasRef.current;
            const context = canvas?.getContext("2d");
            if (!canvas || !context) return;
            context.clearRect(0, 0, canvas.width, canvas.height);
            setDirty(false);
          }}
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-[12px] font-semibold text-slate-600 hover:border-slate-300"
        >
          Clear
        </button>
        <button
          type="button"
          disabled={!dirty}
          onClick={() => {
            canvasRef.current?.toBlob((blob) => { if (blob) onReady(blob); }, "image/png");
          }}
          className="rounded-lg bg-[#0A4FE8] px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
        >
          Use this signature
        </button>
      </div>
    </div>
  );
}
