"use client";

/**
 * Screen capture while checked in.
 *
 * What a browser allows is the shape of this whole feature, so it is worth
 * being straight about it: the page cannot photograph a machine by itself. The
 * member picks what to share, the browser shows that it is being shared, and
 * they can stop whenever they like. So this does not sneak about. It asks
 * once, says exactly what it keeps and for how long, and reports plainly when
 * sharing stops, because an unexplained gap is a thing a lead should see
 * rather than something to hide from either side.
 *
 * Phones and tablets have no screen capture at all, so they are told so rather
 * than shown a button that cannot work.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, MonitorPlay, MonitorStop, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

type CaptureState = {
  enabled: boolean;
  interval_seconds: number;
  policy: string;
  policy_version: string;
  accepted_at: string | null;
  checked_in: boolean;
  session_id: string | null;
  last_capture_at: string | null;
  deleted_at: string | null;
};

/** The longest edge of a stored frame. Readable, and not a film of a screen. */
const MAX_EDGE = 1280;
const QUALITY = 0.72;

function supported() {
  return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getDisplayMedia);
}

export function ScreenCapture() {
  const [state, setState] = useState<CaptureState | null>(null);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showPolicy, setShowPolicy] = useState(false);
  const [lastAt, setLastAt] = useState<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/team/work-tracking/capture", { credentials: "include", cache: "no-store" });
      const json = await response.json().catch(() => ({}));
      if (response.ok && json.ok) {
        setState(json);
        setLastAt(json.last_capture_at || null);
      }
    } catch {
      // Capture is not configured, or the portal is offline. Either way there
      // is nothing to show and nothing to do.
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const stopSharing = useCallback((reason: string) => {
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null; }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    videoRef.current?.remove();
    videoRef.current = null;
    setSharing(false);
    if (reason === "member") toast.message("Screen capture stopped.");
  }, []);

  useEffect(() => () => stopSharing("unmount"), [stopSharing]);

  /** One frame, scaled down, sent as WebP. */
  const captureFrame = useCallback(async () => {
    const video = videoRef.current;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!video || !track || track.readyState !== "live") return;
    if (!video.videoWidth || !video.videoHeight) return;

    const scale = Math.min(1, MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", QUALITY));
    if (!blob) return;

    const form = new FormData();
    form.append("frame", blob, "frame.webp");
    form.append("surface", String(track.getSettings()?.displaySurface || ""));
    form.append("page_title", document.title);
    try {
      const response = await fetch("/api/team/work-tracking/capture", { method: "POST", credentials: "include", body: form });
      const json = await response.json().catch(() => ({}));
      if (response.status === 409) {
        // Checked out, or the work session ended. Sharing has no reason to
        // continue, and leaving it running would keep a sharing badge on a
        // screen nobody is recording.
        stopSharing("ended");
        void load();
        return;
      }
      if (response.ok && json.ok && !json.skipped) setLastAt(json.captured_at || new Date().toISOString());
    } catch {
      // A missed frame is a missed frame; the next one is due shortly.
    }
  }, [load, stopSharing]);

  const startSharing = useCallback(async () => {
    if (!supported()) { toast.error("This device cannot share a screen."); return; }
    setBusy(true);
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        // A whole monitor is what shows the work honestly; the member may still
        // choose a window, and which they chose is stored with the frame.
        video: { displaySurface: "monitor" } as MediaTrackConstraints,
        audio: false,
      });
      streamRef.current = stream;

      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play().catch(() => undefined);
      videoRef.current = video;

      // Stopping from the browser's own bar ends the track, not the page.
      stream.getVideoTracks()[0]?.addEventListener("ended", () => stopSharing("browser"));

      setSharing(true);
      const seconds = Math.max(60, state?.interval_seconds || 600);
      await captureFrame();
      timerRef.current = window.setInterval(() => void captureFrame(), seconds * 1000);
    } catch (error) {
      // Refusing the browser prompt is a normal thing to do, not an error to
      // shout about.
      const name = (error as DOMException)?.name;
      if (name !== "NotAllowedError" && name !== "AbortError") {
        toast.error("Screen sharing could not start.");
      }
    } finally {
      setBusy(false);
    }
  }, [captureFrame, state?.interval_seconds, stopSharing]);

  const accept = useCallback(async () => {
    setBusy(true);
    try {
      const response = await fetch("/api/team/work-tracking/capture", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept" }),
      });
      if (!response.ok) throw new Error();
      setShowPolicy(false);
      await load();
      toast.success("Thanks. You can start capture when you are working.");
    } catch {
      toast.error("That could not be saved.");
    } finally {
      setBusy(false);
    }
  }, [load]);

  if (!state?.enabled) return null;

  const wipe = state.deleted_at
    ? new Date(state.deleted_at).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })
    : "Sunday";

  return (
    <div data-floating-widget="screen-capture" className="layer-chrome fixed bottom-4 left-4 w-[min(92vw,340px)] rounded-2xl border border-blue-100 bg-white p-4 shadow-[0_18px_40px_rgba(15,40,90,0.12)]">
      <p className="flex items-center gap-2 text-sm font-semibold text-[#07133B]">
        <ShieldCheck className="h-4 w-4 text-[#0A4FE8]" /> Work screen capture
      </p>

      {!supported() ? (
        <p className="mt-1.5 text-xs leading-5 text-slate-500">
          This device cannot share a screen. Capture runs on a computer; your phone is not recorded.
        </p>
      ) : !state.accepted_at ? (
        <>
          <p className="mt-1.5 text-xs leading-5 text-slate-600">
            While you are checked in, one picture of the screen you share is kept every{" "}
            {Math.round((state.interval_seconds || 600) / 60)} minutes, and all of them are deleted on {wipe}.
          </p>
          {showPolicy && (
            <div className="mt-2 max-h-48 overflow-y-auto whitespace-pre-line rounded-xl bg-slate-50 p-3 text-xs leading-5 text-slate-600">
              {state.policy}
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => setShowPolicy((open) => !open)}
              className="h-9 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600">
              {showPolicy ? "Hide the policy" : "Read the policy"}
            </button>
            <button type="button" onClick={() => void accept()} disabled={busy}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3 text-xs font-semibold text-white disabled:opacity-60">
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} I have read and accept
            </button>
          </div>
        </>
      ) : !state.checked_in ? (
        <p className="mt-1.5 text-xs leading-5 text-slate-500">
          Capture starts once you check in for the day.
        </p>
      ) : sharing ? (
        <>
          <p className="mt-1.5 text-xs leading-5 text-emerald-700">
            Capturing every {Math.round((state.interval_seconds || 600) / 60)} minutes.
            {lastAt ? ` Last picture ${new Date(lastAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.` : ""}
          </p>
          <p className="mt-1 text-[11px] text-slate-400">Everything from this week is deleted on {wipe}.</p>
          <button type="button" onClick={() => stopSharing("member")}
            className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-600">
            <MonitorStop className="h-3.5 w-3.5" /> Stop capture
          </button>
        </>
      ) : (
        <>
          <p className="mt-1.5 text-xs leading-5 text-slate-600">
            Start capture for your working session. You choose what is shared, and you can stop at any time.
          </p>
          <button type="button" onClick={() => void startSharing()} disabled={busy}
            className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#0A4FE8] px-3 text-xs font-semibold text-white disabled:opacity-60">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MonitorPlay className="h-3.5 w-3.5" />} Start capture
          </button>
        </>
      )}
    </div>
  );
}
