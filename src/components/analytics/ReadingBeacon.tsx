"use client";

import { useEffect } from "react";

/**
 * Tells a document's owner how the reading went: how long the page was
 * actually in front of the reader (a tab left open in the background does not
 * count), how far down they got, and the time zone, language and screen their
 * browser reports. Sent every 15 seconds and once more as the page closes.
 * Nothing identifying is collected beyond what the visit already recorded.
 *
 * Proposals and invoices both read this way, so the endpoint is the only thing
 * that differs between them.
 */
export function ReadingBeacon({ url, visitId }: { url: string; visitId: string }) {
  useEffect(() => {
    let seconds = 0;
    let depth = 0;
    let lastTick = Date.now();
    let sentSeconds = -1;
    let sentDepth = -1;

    const measureDepth = () => {
      const scrolled = window.scrollY + window.innerHeight;
      const total = Math.max(document.documentElement.scrollHeight, 1);
      depth = Math.max(depth, Math.min(100, Math.round((scrolled / total) * 100)));
    };

    const tick = () => {
      const now = Date.now();
      if (document.visibilityState === "visible") seconds += Math.min(60, (now - lastTick) / 1000);
      lastTick = now;
    };

    const payload = () => {
      let timezone = "";
      try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* unavailable */ }
      return JSON.stringify({
        visitId,
        seconds: Math.round(seconds),
        depth,
        timezone,
        language: navigator.language || "",
        screen: `${window.screen?.width || 0}x${window.screen?.height || 0}`,
      });
    };

    const send = (closing = false) => {
      tick();
      measureDepth();
      if (Math.round(seconds) === sentSeconds && depth === sentDepth && !closing) return;
      sentSeconds = Math.round(seconds);
      sentDepth = depth;
      const body = payload();
      if (closing && navigator.sendBeacon) {
        navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
        return;
      }
      fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => undefined);
    };

    measureDepth();
    send();
    const interval = window.setInterval(() => send(), 15_000);
    const onScroll = () => measureDepth();
    const onVisibility = () => { if (document.visibilityState === "hidden") send(true); else lastTick = Date.now(); };
    const onHide = () => send(true);
    window.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onHide);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
    };
  }, [url, visitId]);

  return null;
}
