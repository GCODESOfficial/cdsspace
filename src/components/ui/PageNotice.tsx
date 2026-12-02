"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, CircleCheck, X } from "lucide-react";

export type PageNoticeValue = { tone: "success" | "ok" | "error"; text: string } | null;

/**
 * A page's success or error message, shown where it can always be seen.
 *
 * These messages used to sit at the top of the page, so the result of an
 * action taken inside an open window (a proposal send, an email) landed under
 * that window and was never read: the send looked like it had done nothing
 * and was tried again. It now floats at the top of the screen on the toast
 * layer, above every window and dialog. A success clears itself after a few
 * seconds; an error stays until it is dismissed.
 */
export function PageNotice({ notice, onDismiss }: { notice: PageNoticeValue; onDismiss: () => void }) {
  const error = notice?.tone === "error";
  useEffect(() => {
    if (!notice || error) return;
    const timer = window.setTimeout(onDismiss, 7000);
    return () => window.clearTimeout(timer);
  }, [notice, error, onDismiss]);

  if (!notice || typeof document === "undefined") return null;
  const Icon = error ? CircleAlert : CircleCheck;
  return createPortal(
    <div className="layer-toast pointer-events-none fixed inset-x-3 top-3 flex justify-center sm:top-5">
      <div
        role={error ? "alert" : "status"}
        aria-live={error ? "assertive" : "polite"}
        className={`pointer-events-auto flex w-full max-w-xl items-start gap-3 rounded-2xl border bg-white p-4 text-sm shadow-[0_18px_48px_rgba(7,19,59,0.22)] ${error ? "border-rose-200" : "border-emerald-200"}`}
      >
        <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full ${error ? "bg-rose-50 text-rose-600" : "bg-emerald-50 text-emerald-600"}`}>
          <Icon className="h-4 w-4" />
        </span>
        <p className={`min-w-0 flex-1 pt-1 leading-relaxed ${error ? "text-rose-700" : "text-emerald-800"}`}>{notice.text}</p>
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600">
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
