"use client";

import { useCallback, useRef, useState } from "react";
import { Upload } from "lucide-react";

/**
 * Dropping files straight onto a conversation.
 *
 * Every chat surface could already take several files at once, but only
 * through the paperclip: a file sitting in a folder had to be found again in
 * a picker, which is the slow half of sending it. The whole thread area is a
 * drop target now, and the same handler the picker uses receives the files, so
 * a drop is validated, capped and uploaded exactly like a choice.
 *
 * Drag events fire again for every child element the pointer crosses, so a
 * naive onDragLeave makes the overlay flicker and vanish mid-drag. The depth
 * counter is what keeps it steady: it closes only when the drag has actually
 * left the region, not merely moved within it.
 */
export function useChatFileDrop(onFiles: (files: File[]) => void, enabled = true) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  const reset = useCallback(() => { depth.current = 0; setDragging(false); }, []);

  // Text selections and dragged links are not uploads; only a real file drag
  // should light the target up.
  const carriesFiles = (event: React.DragEvent) =>
    Array.from(event.dataTransfer?.types || []).includes("Files");

  const onDragEnter = useCallback((event: React.DragEvent) => {
    if (!enabled || !carriesFiles(event)) return;
    event.preventDefault();
    depth.current += 1;
    setDragging(true);
  }, [enabled]);

  const onDragOver = useCallback((event: React.DragEvent) => {
    if (!enabled || !carriesFiles(event)) return;
    // Without this the browser opens the file instead of handing it over.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  }, [enabled]);

  const onDragLeave = useCallback((event: React.DragEvent) => {
    if (!enabled || !carriesFiles(event)) return;
    event.preventDefault();
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setDragging(false);
  }, [enabled]);

  const onDrop = useCallback((event: React.DragEvent) => {
    if (!enabled || !carriesFiles(event)) return;
    event.preventDefault();
    reset();
    // A dropped folder arrives as an entry with no size and no type. Taking it
    // as a file uploads an empty one, so it is left out rather than sent.
    const files = Array.from(event.dataTransfer?.files || []).filter((file) => file.size > 0);
    if (files.length) onFiles(files);
  }, [enabled, onFiles, reset]);

  return {
    dragging: enabled && dragging,
    dropProps: { onDragEnter, onDragOver, onDragLeave, onDrop },
    cancelDrag: reset,
  };
}

/** The target the sender sees while files are over the conversation. */
export function ChatDropOverlay({ dark = false, label = "Drop files to send them here" }: { dark?: boolean; label?: string }) {
  return (
    <div className={`layer-overlay pointer-events-none absolute inset-2 grid place-items-center rounded-2xl border-2 border-dashed border-[#0A4FE8] ${dark ? "bg-[#07133B]/80" : "bg-white/85"}`}>
      <div className="flex flex-col items-center gap-2 px-4 text-center">
        <Upload className="h-7 w-7 text-[#0A4FE8]" />
        <p className={`text-[13px] font-semibold ${dark ? "text-white" : "text-[#07133B]"}`}>{label}</p>
        <p className={`text-[11.5px] ${dark ? "text-slate-300" : "text-slate-500"}`}>Several at once is fine.</p>
      </div>
    </div>
  );
}
