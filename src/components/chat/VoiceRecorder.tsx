"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Mic, Send, Square, Trash2 } from "lucide-react";

/**
 * Recording a voice note in the browser.
 *
 * The mobile app has sent voice notes for a while and the web chats could only
 * play them back. This records one the same way: the caption carries the
 * length, so both apps show the length before the audio has loaded, and the
 * file is whatever container the browser records natively (webm in Chrome and
 * Firefox, mp4 in Safari), which the upload gate verifies by signature.
 *
 * Nothing is sent until the recording is reviewed: stopping leaves it on
 * screen to play back, send or discard, because an accidental voice note is a
 * message you cannot take back.
 */

/** The best container this browser records, in order of preference. */
function pickMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4", "audio/aac"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function extensionFor(mimeType: string) {
  if (mimeType.includes("webm")) return "webm";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("mp4") || mimeType.includes("aac")) return "m4a";
  return "webm";
}

export const voiceNoteCaption = (seconds: number) =>
  `🎤 Voice note (${Math.floor(seconds / 60)}:${String(Math.max(0, Math.round(seconds)) % 60).padStart(2, "0")})`;

/** Longest single note, so a forgotten recorder cannot fill the room's storage. */
const MAX_SECONDS = 300;

export function VoiceRecorder({
  disabled,
  onSend,
  onError,
}: {
  disabled?: boolean;
  /** Sends the finished recording. The caption matches the mobile app's. */
  onSend: (file: File, seconds: number) => Promise<void> | void;
  onError?: (message: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [preview, setPreview] = useState<{ url: string; file: File; seconds: number } | null>(null);
  const [sending, setSending] = useState(false);

  const recorder = useRef<MediaRecorder | null>(null);
  const chunks = useRef<BlobPart[]>([]);
  const stream = useRef<MediaStream | null>(null);
  const ticker = useRef<number | null>(null);
  const startedAt = useRef(0);

  const stopTracks = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (ticker.current !== null) {
      window.clearInterval(ticker.current);
      ticker.current = null;
    }
  }, []);

  // A recorder left running when the chat closes would hold the microphone
  // open, so everything is released on the way out.
  useEffect(() => () => {
    stopTracks();
    if (preview?.url) URL.revokeObjectURL(preview.url);
  }, [preview?.url, stopTracks]);

  async function start() {
    if (disabled || recording) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onError?.("This browser cannot record audio. Try Chrome, Edge, Firefox or Safari.");
      return;
    }
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.current = media;
      const mimeType = pickMimeType();
      const instance = new MediaRecorder(media, mimeType ? { mimeType } : undefined);
      chunks.current = [];
      instance.ondataavailable = (event) => { if (event.data.size) chunks.current.push(event.data); };
      instance.onstop = () => {
        const type = instance.mimeType || mimeType || "audio/webm";
        const blob = new Blob(chunks.current, { type });
        stopTracks();
        const length = Math.max(1, Math.round((Date.now() - startedAt.current) / 1000));
        if (blob.size > 0) {
          const file = new File([blob], `voice-note.${extensionFor(type)}`, { type: type.split(";")[0] });
          setPreview({ url: URL.createObjectURL(blob), file, seconds: length });
        }
        setRecording(false);
      };
      startedAt.current = Date.now();
      instance.start();
      recorder.current = instance;
      setRecording(true);
      setSeconds(0);
      ticker.current = window.setInterval(() => {
        const elapsed = Math.round((Date.now() - startedAt.current) / 1000);
        setSeconds(elapsed);
        if (elapsed >= MAX_SECONDS) stop();
      }, 250);
    } catch {
      stopTracks();
      onError?.("The microphone is not available. Check the browser's microphone permission for this site.");
    }
  }

  function stop() {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
    else { stopTracks(); setRecording(false); }
  }

  function discard() {
    if (preview?.url) URL.revokeObjectURL(preview.url);
    setPreview(null);
    setSeconds(0);
  }

  async function send() {
    if (!preview || sending) return;
    setSending(true);
    try {
      await onSend(preview.file, preview.seconds);
      discard();
    } catch (error) {
      onError?.(error instanceof Error ? error.message : "The voice note could not be sent.");
    } finally {
      setSending(false);
    }
  }

  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  if (preview) {
    return (
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 rounded-xl bg-white/5 px-2 py-1">
        <audio src={preview.url} controls className="h-8 max-w-[160px]" />
        <button
          type="button"
          onClick={discard}
          disabled={sending}
          title="Discard this voice note"
          aria-label="Discard this voice note"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-white/5 hover:text-rose-400 disabled:opacity-40"
        >
          <Trash2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending}
          title="Send this voice note"
          aria-label="Send this voice note"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-[#0A4FE8] text-white transition hover:bg-[#083EC0] disabled:opacity-60"
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
    );
  }

  if (recording) {
    return (
      <div className="flex shrink-0 items-center gap-1.5 rounded-xl bg-rose-500/10 px-2 py-1">
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-rose-500" aria-hidden />
        <span className="font-mono text-[11px] tabular-nums text-rose-300">{clock}</span>
        <button
          type="button"
          onClick={stop}
          title="Stop recording"
          aria-label="Stop recording"
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-rose-300 transition hover:bg-white/5"
        >
          <Square className="h-3.5 w-3.5 fill-current" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void start()}
      disabled={disabled}
      title="Record a voice note"
      aria-label="Record a voice note"
      className="grid h-9 w-9 shrink-0 place-items-center rounded-xl text-slate-400 transition hover:bg-white/5 hover:text-blue-300 disabled:opacity-40"
    >
      <Mic className="h-4 w-4" />
    </button>
  );
}
