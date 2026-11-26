"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Loader2, MessageSquare, Users, X } from "lucide-react";

// The two panels are large. The button sits on every public page, so they are
// fetched only when an admin actually opens the chat.
const spinner = () => (
  <div className="grid h-full place-items-center"><Loader2 className="h-5 w-5 animate-spin text-[#0A4FE8]" /></div>
);
const AdminChatPanel = dynamic(
  () => import("@/components/chat/admin-chat-panel").then((module) => module.AdminChatPanel),
  { ssr: false, loading: spinner },
);
const TeamChatPanel = dynamic(
  () => import("@/components/chat/team-chat-panel").then((module) => module.TeamChatPanel),
  { ssr: false, loading: spinner },
);

const LAUNCHER_SIZE = 48;
const LAUNCHER_MARGIN = 16;
const LAUNCHER_POS_KEY = "cds.adminchat.pos";

/** Kept on screen; stored as a viewport fraction so it survives resize and rotation. */
function clampLauncher(x: number, y: number) {
  const maxX = Math.max(LAUNCHER_MARGIN, window.innerWidth - LAUNCHER_SIZE - LAUNCHER_MARGIN);
  const maxY = Math.max(LAUNCHER_MARGIN, window.innerHeight - LAUNCHER_SIZE - LAUNCHER_MARGIN);
  return {
    x: Math.min(Math.max(x, LAUNCHER_MARGIN), maxX),
    y: Math.min(Math.max(y, LAUNCHER_MARGIN), maxY),
  };
}

/**
 * Chat, one tap away, anywhere on the web app - for admins only.
 *
 * An admin reading the public site or a client-facing page should not have to
 * walk back into the admin portal to answer someone, so both inboxes open here
 * over the current page: client conversations and the team room.
 *
 * It is pinned on every surface, in the same stacking band as the
 * accessibility and guide launchers so page content cannot cover it, and the
 * heavy panels are only fetched once the button is actually opened.
 */
export function AdminChatFab() {
  const [isAdmin, setIsAdmin] = useState(false);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"clients" | "team">("clients");
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; offsetX: number; offsetY: number; moved: boolean } | null>(null);

  // Restore where this admin last parked it.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LAUNCHER_POS_KEY);
      if (raw) {
        const { fx, fy } = JSON.parse(raw) as { fx: number; fy: number };
        if (Number.isFinite(fx) && Number.isFinite(fy)) {
          setPos(clampLauncher(fx * window.innerWidth, fy * window.innerHeight));
        }
      }
    } catch { /* no saved position */ }
  }, []);

  // Default to the bottom right, clear of the other launchers, and stay on
  // screen when the viewport changes.
  useEffect(() => {
    const place = () => setPos((prev) => (prev ? clampLauncher(prev.x, prev.y) : null));
    setPos((prev) => prev ?? clampLauncher(
      window.innerWidth - LAUNCHER_SIZE - LAUNCHER_MARGIN,
      window.innerHeight - LAUNCHER_SIZE - LAUNCHER_MARGIN - 112,
    ));
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, []);

  const savePos = (next: { x: number; y: number }) => {
    try {
      localStorage.setItem(LAUNCHER_POS_KEY, JSON.stringify({ fx: next.x / window.innerWidth, fy: next.y / window.innerHeight }));
    } catch { /* storage can be blocked; the position is a convenience */ }
  };

  const onLauncherDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    dragRef.current = { startX: event.clientX, startY: event.clientY, offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onLauncherMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    // A few pixels of travel separates a drag from a tap, so clicking still opens chat.
    if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 5) {
      drag.moved = true;
      setDragging(true);
    }
    if (drag.moved) setPos(clampLauncher(event.clientX - drag.offsetX, event.clientY - drag.offsetY));
  };

  const onLauncherUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (!drag) return;
    if (!drag.moved) { setOpen(true); return; }
    const next = clampLauncher(event.clientX - drag.offsetX, event.clientY - drag.offsetY);
    setPos(next);
    savePos(next);
  };

  /** Movable without a pointer, the same as the accessibility launcher. */
  const onLauncherKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = event.shiftKey ? 40 : 10;
    const deltas: Record<string, [number, number]> = {
      ArrowUp: [0, -step], ArrowDown: [0, step], ArrowLeft: [-step, 0], ArrowRight: [step, 0],
    };
    const delta = deltas[event.key];
    if (!delta || !pos) return;
    event.preventDefault();
    const next = clampLauncher(pos.x + delta[0], pos.y + delta[1]);
    setPos(next);
    savePos(next);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/admin-check", { cache: "no-store" });
        if (!response.ok) return;
        const payload = await response.json().catch(() => ({}));
        if (!cancelled) setIsAdmin(Boolean(payload?.authenticated));
      } catch {
        // Not an admin, or the check could not run: the button simply stays hidden.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!isAdmin) return null;

  return (
    <>
      <button
        type="button"
        onPointerDown={onLauncherDown}
        onPointerMove={onLauncherMove}
        onPointerUp={onLauncherUp}
        onKeyDown={onLauncherKeyDown}
        aria-label="Client and team chat (drag, or use arrow keys, to move)"
        title="Client and team chat"
        data-floating-widget="admin-chat"
        className={`fixed z-[132] grid h-12 w-12 touch-none place-items-center rounded-full bg-[#0A4FE8] text-white shadow-xl shadow-blue-900/30 hover:bg-[#083EC0] focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-400/40 ${
          dragging ? "cursor-grabbing transition-none" : "cursor-grab transition"
        }`}
        style={{
          left: pos?.x,
          top: pos?.y,
          visibility: pos ? undefined : "hidden",
        }}
      >
        <MessageSquare className="h-5 w-5" />
      </button>

      {open && (
        <div
          className="layer-modal fixed inset-0 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onMouseDown={(event) => { if (event.currentTarget === event.target) setOpen(false); }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Chat"
            className="flex h-[92dvh] w-full max-w-[1200px] flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:h-[88dvh] sm:rounded-2xl"
          >
            <div className="flex items-center gap-2 border-b border-gray-100 px-3 py-2.5 sm:px-4">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setTab("clients")}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-[12px] font-semibold transition ${tab === "clients" ? "bg-[#0A4FE8] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
                >
                  <MessageSquare className="h-3.5 w-3.5" /> Client chat
                </button>
                <button
                  type="button"
                  onClick={() => setTab("team")}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-[12px] font-semibold transition ${tab === "team" ? "bg-[#0A4FE8] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
                >
                  <Users className="h-3.5 w-3.5" /> Team chat
                </button>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close chat"
                className="ms-auto grid h-9 w-9 place-items-center rounded-xl text-gray-400 transition hover:bg-gray-100 hover:text-gray-700"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            {/* Both panels stay mounted once opened so switching tabs keeps the
                open conversation, its scroll position and any unsent draft. */}
            <div className="min-h-0 flex-1">
              <div className={`h-full min-h-0 ${tab === "clients" ? "" : "hidden"}`}>
                <AdminChatPanel />
              </div>
              <div className={`h-full min-h-0 ${tab === "team" ? "" : "hidden"}`}>
                <TeamChatPanel />
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
