"use client";

import { useEffect, useMemo, useState } from "react";
import { Clock, X } from "lucide-react";
import { APP_STORES } from "@/components/marketing/AppStoreLinks";

/** A milestone every half hour of a call. */
const MILESTONE_MS = 30 * 60_000;

/** 4:05, 12:40, 1:02:09. */
function formatElapsed(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function milestoneLabel(count: number) {
  const minutes = count * 30;
  if (minutes < 60) return "30 minutes";
  const hours = minutes / 60;
  return Number.isInteger(hours) ? `${hours} hour${hours === 1 ? "" : "s"}` : `${Math.floor(hours)} h 30 min`;
}

/**
 * How long the call has been running, counted from when it went live so every
 * participant sees the same figure, with the device's clock corrected against
 * the server's. Each half hour it marks the milestone with balloons and a
 * short note, which also points people to the CDS Space app (left out inside
 * the app itself). Joining a call that is already past a milestone does not
 * replay it: only milestones crossed while you are here are celebrated.
 */
export function CallTimer({
  startedAt,
  serverOffsetMs = 0,
  isDark = false,
  inApp = false,
}: {
  startedAt: string | null | undefined;
  /** Server clock minus this device's clock, in milliseconds. */
  serverOffsetMs?: number;
  isDark?: boolean;
  inApp?: boolean;
}) {
  // Fallback when the call has no recorded start: the moment this view opened.
  const [openedAt] = useState(() => Date.now());
  const start = useMemo(() => {
    const parsed = Date.parse(String(startedAt || ""));
    return Number.isFinite(parsed) ? parsed : openedAt + serverOffsetMs;
  }, [startedAt, openedAt, serverOffsetMs]);

  const [now, setNow] = useState(() => Date.now() + serverOffsetMs);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now() + serverOffsetMs), 1000);
    return () => window.clearInterval(timer);
  }, [serverOffsetMs]);

  const elapsed = Math.max(0, now - start);
  const reached = Math.floor(elapsed / MILESTONE_MS);

  // The milestones already passed when this person arrived are not replayed.
  const [seen, setSeen] = useState<number | null>(null);
  const [celebrating, setCelebrating] = useState<number | null>(null);
  useEffect(() => {
    if (seen === null) { setSeen(reached); return; }
    if (reached > seen) {
      setSeen(reached);
      setCelebrating(reached);
    }
  }, [reached, seen]);

  // The note stays a while, then goes on its own.
  useEffect(() => {
    if (celebrating === null) return;
    const timer = window.setTimeout(() => setCelebrating(null), 45_000);
    return () => window.clearTimeout(timer);
  }, [celebrating]);

  return (
    <>
      <span
        className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2 text-[11px] font-medium tabular-nums ${isDark ? "border-white/10 bg-white/[0.06] text-white/80" : "border-[#DDE5F2] bg-white text-slate-700"}`}
        title="How long this call has been running"
        aria-label={`Call time ${formatElapsed(elapsed)}`}
        role="timer"
      >
        <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:animate-none" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
        </span>
        <Clock className="h-3.5 w-3.5" aria-hidden="true" />
        {formatElapsed(elapsed)}
      </span>

      {celebrating !== null && (
        <MilestoneCelebration
          key={celebrating}
          label={milestoneLabel(celebrating)}
          inApp={inApp}
          isDark={isDark}
          onClose={() => setCelebrating(null)}
        />
      )}
    </>
  );
}

const BALLOON_COLOURS = ["#0A4FE8", "#3B7BFF", "#7FA8FF", "#F5B841", "#F26B5B", "#22B07D", "#0A4FE8", "#A78BFA"];

function MilestoneCelebration({ label, inApp, isDark, onClose }: { label: string; inApp: boolean; isDark: boolean; onClose: () => void }) {
  // Positions, sizes and timings are fixed per balloon so the scene is stable.
  const balloons = useMemo(() => Array.from({ length: 14 }, (_, index) => ({
    left: 4 + ((index * 37) % 92),
    size: 38 + ((index * 13) % 26),
    delay: (index % 7) * 0.22,
    duration: 5.5 + ((index * 7) % 5) * 0.5,
    sway: index % 2 ? 18 : -18,
    colour: BALLOON_COLOURS[index % BALLOON_COLOURS.length],
  })), []);

  return (
    <>
      <style>{`
        @keyframes cmeet-balloon-rise {
          0% { transform: translate3d(0, 0, 0); opacity: 0; }
          8% { opacity: 1; }
          50% { transform: translate3d(var(--sway), -55vh, 0); }
          100% { transform: translate3d(0, -115vh, 0); opacity: 0.9; }
        }
        @keyframes cmeet-milestone-in {
          from { transform: translate(-50%, 16px); opacity: 0; }
          to { transform: translate(-50%, 0); opacity: 1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .cmeet-balloons { display: none; }
          .cmeet-milestone { animation: none !important; }
        }
      `}</style>

      <div className="cmeet-balloons layer-toast pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
        {balloons.map((balloon, index) => (
          <svg
            key={index}
            viewBox="0 0 40 64"
            width={balloon.size}
            height={balloon.size * 1.6}
            className="absolute -bottom-24"
            style={{
              left: `${balloon.left}%`,
              animation: `cmeet-balloon-rise ${balloon.duration}s cubic-bezier(0.25, 0.6, 0.45, 1) ${balloon.delay}s 1 both`,
              ["--sway" as string]: `${balloon.sway}px`,
            }}
          >
            <ellipse cx="20" cy="20" rx="17" ry="20" fill={balloon.colour} />
            <ellipse cx="13" cy="12" rx="4" ry="6" fill="#ffffff" opacity="0.28" />
            <path d="M17.5 39.5 L22.5 39.5 L20 43 Z" fill={balloon.colour} />
            <path d="M20 43 C 16 50, 24 54, 19 63" stroke={isDark ? "#ffffff66" : "#07133B55"} strokeWidth="1" fill="none" />
          </svg>
        ))}
      </div>

      <div
        role="status"
        aria-live="polite"
        className={`cmeet-milestone layer-toast fixed bottom-24 left-1/2 w-[min(92vw,420px)] rounded-2xl border p-4 shadow-[0_24px_60px_rgba(7,19,59,0.28)] ${isDark ? "border-white/10 bg-[#0F1740] text-white" : "border-[#DDE5F2] bg-white text-[#07133B]"}`}
        style={{ transform: "translateX(-50%)", animation: "cmeet-milestone-in 400ms ease-out both" }}
      >
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#0A4FE8] text-white"><Clock className="h-5 w-5" /></span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{label} on this call</p>
            <p className={`mt-0.5 text-xs ${isDark ? "text-white/65" : "text-slate-500"}`}>
              {inApp
                ? "Thanks for staying with it. Take a moment to stretch if you need one."
                : "Calls like this one go with you on the CDS Space app: join from your phone, answer when you are away from your desk."}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Dismiss" className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${isDark ? "text-white/60 hover:bg-white/10" : "text-slate-400 hover:bg-slate-100"}`}>
            <X className="h-4 w-4" />
          </button>
        </div>
        {!inApp && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            {APP_STORES.map((store) => (
              <a
                key={store.name}
                href={store.href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Download the CDS Space app on ${store.name}`}
                className="flex h-12 items-center gap-2 rounded-xl bg-[#07133B] px-3 text-white transition hover:bg-[#0A4FE8]"
              >
                {store.icon}
                <span className="flex min-w-0 flex-col leading-none">
                  <span className="text-[9px] font-medium text-white/70">{store.caption}</span>
                  <span className="mt-0.5 truncate text-[13px] font-semibold">{store.name}</span>
                </span>
              </a>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
