"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * Tells the server a page was viewed.
 *
 * Nothing ever called the traffic logger, which is why the dashboard counted
 * zero visits: the table was empty because nobody was writing to it. This
 * reports each page the public site shows, including client-side navigations,
 * which a server-only counter would miss entirely.
 *
 * Signed-in areas are left out: the dashboards are not website traffic, and
 * counting a team member's day of work would drown the real visitors.
 */
const PRIVATE_PREFIXES = ["/admin", "/team", "/dashboard", "/create", "/drive", "/cdocs", "/delivery", "/csign", "/_access"];

export function TrafficBeacon() {
  const pathname = usePathname();
  const lastSent = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname || PRIVATE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return;
    // One report per page, so a re-render or a state change is not a new view.
    if (lastSent.current === pathname) return;
    lastSent.current = pathname;

    const payload = JSON.stringify({ path: pathname, referrer: document.referrer || null });
    try {
      // keepalive, so a view still counts when the reader leaves immediately.
      void fetch("/api/log-traffic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => undefined);
    } catch {
      // Counting a visit must never interfere with the page being read.
    }
  }, [pathname]);

  return null;
}
