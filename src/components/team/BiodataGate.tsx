"use client";

/**
 * Makes the biodata compulsory without locking anybody out of their work by
 * surprise.
 *
 * For the first seven days it is a reminder with the days remaining on it.
 * After that the portal stops at this one task. The deadline is the point: a
 * form that is merely available is a form most people never open.
 *
 * Three things stay reachable even when it bites. Attendance, because being
 * unable to clock in turns an unfinished form into a pay dispute. Chat,
 * because somebody blocked needs to be able to say so. Settings, because that
 * is where an unverified email gets fixed, and this page cannot be completed
 * without one.
 *
 * It renders inside the content region, so the sidebar, header and everything
 * mounted around it stay exactly where they were.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AlertTriangle, ChevronRight, IdCard } from "lucide-react";

type Standing = { status: "submitted" | "due" | "overdue"; daysLeft: number | null };

/** Paths that stay open whatever happens, and why, is explained above. */
const ALWAYS_OPEN = ["/team/biodata", "/team/timebook", "/team/face", "/team/chat", "/team/settings"];

export function BiodataGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "";
  const [standing, setStanding] = useState<Standing | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/team/biodata/standing", { cache: "no-store", credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => { if (!cancelled && json?.ok) setStanding({ status: json.status, daysLeft: json.daysLeft }); })
      // A failed check never blocks anybody. Someone who cannot reach this
      // endpoint has a network problem, not an outstanding form.
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [pathname]);

  if (!standing || standing.status === "submitted") return <>{children}</>;

  const onOpenPath = ALWAYS_OPEN.some((path) => pathname.startsWith(path));
  const blocking = standing.status === "overdue" && !onOpenPath;

  if (blocking) {
    return (
      <div className="grid min-h-[60dvh] place-items-center px-2">
        <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-blue-50 text-[#0A4FE8]">
            <IdCard className="h-6 w-6" />
          </span>
          <h1 className="mt-4 text-lg font-semibold text-[#07133B]">Your biodata is outstanding</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            Everyone was asked to complete this within seven days, and that time has passed. The rest of the portal opens
            again as soon as you have submitted it. Attendance and chat are still available in the meantime.
          </p>
          <Link
            href="/team/biodata"
            className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#0A4FE8] px-5 text-sm font-semibold text-white transition hover:bg-[#0846cf]"
          >
            Complete it now <ChevronRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      {!pathname.startsWith("/team/biodata") && (
        <Link
          href="/team/biodata"
          className={`mb-4 flex items-center gap-3 rounded-xl border px-3 py-3 text-left shadow-sm transition ${
            standing.status === "overdue"
              ? "border-rose-700 bg-rose-600 text-white hover:bg-rose-700"
              : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
          }`}
        >
          <AlertTriangle className="h-5 w-5 shrink-0" />
          <span className="min-w-0 flex-1 text-[12px] leading-5">
            <strong className="font-semibold">Biodata outstanding:</strong>{" "}
            {standing.status === "overdue"
              ? "this is now overdue and the portal is limited until it is submitted."
              : `${standing.daysLeft} ${standing.daysLeft === 1 ? "day" : "days"} left to complete it.`}
          </span>
          <span className="hidden shrink-0 items-center gap-1 text-[11px] font-semibold sm:inline-flex">
            Complete it <ChevronRight className="h-4 w-4" />
          </span>
        </Link>
      )}
      {children}
    </>
  );
}
