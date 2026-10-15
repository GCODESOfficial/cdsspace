"use client";

import { useEffect, useState } from "react";
import { Copy, ExternalLink } from "lucide-react";

/**
 * Getting out of an in-app browser.
 *
 * A link tapped inside WhatsApp, Instagram or Messenger opens in that app's
 * own webview, not the phone's browser. Those webviews are cut down: downloads
 * often do nothing, bank apps cannot be reached, and a page that needs a
 * payment redirect dead-ends. A client sitting in one has no obvious way out,
 * which reads to them as "the link does not open".
 *
 * An app cannot push the reader out of a webview by itself, so this offers the
 * escape instead: one tap that hands the address to the real browser, with the
 * link to copy as the fallback that always works.
 */

const IN_APP = /\b(FBAN|FBAV|FB_IAB|FBIOS|Instagram|WhatsApp|Line\/|MicroMessenger|Snapchat|TikTok|Pinterest|LinkedInApp)\b/i;

export function isInAppBrowser(userAgent?: string) {
  const agent = userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent);
  if (!agent) return false;
  // An in-app browser identifies itself in the agent string; a real browser
  // on the same phone does not.
  return IN_APP.test(agent);
}

export function OpenInBrowserNotice({ label = "this page" }: { label?: string }) {
  const [show, setShow] = useState(false);
  const [copied, setCopied] = useState(false);

  // Rendered only after mount: the server cannot know which app is asking.
  useEffect(() => { setShow(isInAppBrowser()); }, []);

  if (!show) return null;

  const openOutside = () => {
    const url = window.location.href;
    const isAndroid = /Android/i.test(navigator.userAgent);
    try {
      if (isAndroid) {
        // Android hands an intent: URL to whichever browser the phone uses.
        const withoutScheme = url.replace(/^https?:\/\//, "");
        window.location.href = `intent://${withoutScheme}#Intent;scheme=https;action=android.intent.action.VIEW;end`;
        return;
      }
      // iOS opens Safari for this scheme, which is the only reliable escape
      // from an in-app webview there.
      window.location.href = url.replace(/^https:\/\//, "x-safari-https://");
    } catch {
      window.open(url, "_blank", "noopener");
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="mx-auto mb-4 w-full max-w-3xl rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
      <p className="text-[12.5px] font-semibold text-amber-900">
        You are viewing {label} inside an app&apos;s browser
      </p>
      <p className="mt-1 text-[11.5px] leading-5 text-amber-800">
        Downloads and payments can fail here. Open it in your own browser to continue.
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={openOutside}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-900 px-3 text-[12px] font-semibold text-white hover:bg-amber-800"
        >
          <ExternalLink className="h-3.5 w-3.5" /> Open in my browser
        </button>
        <button
          type="button"
          onClick={() => void copyLink()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-300 bg-white px-3 text-[12px] font-semibold text-amber-900 hover:bg-amber-100"
        >
          <Copy className="h-3.5 w-3.5" /> {copied ? "Link copied" : "Copy the link"}
        </button>
      </div>
    </div>
  );
}
