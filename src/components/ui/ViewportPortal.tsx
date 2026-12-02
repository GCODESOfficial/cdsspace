"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Renders viewport UI outside clipped or transformed application shells.
 *
 * Fixed dialogs placed inside scrolling toolbars inherit their stacking and
 * clipping contexts. Portalling them to document.body keeps them centred on
 * the visible viewport and above persistent controls on every screen size.
 *
 * The wrapper exists to take clicks back.
 *
 * While a Radix dialog is open it sets pointer-events:none on document.body
 * and restores them only inside its own content, which is how it stops the
 * page behind it being used. Anything portalled to the body is behind it by
 * that definition, so a share sheet opened from inside a dialog rendered
 * perfectly and ignored every click: copy link, WhatsApp, LinkedIn and the
 * rest were all unreachable on the consultation screen.
 *
 * Declaring pointer-events here rather than at each dialog means a portalled
 * surface is clickable wherever it is opened from, and the page behind stays
 * inert because this element covers nothing on its own.
 */
export function ViewportPortal({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);

  if (!mounted) return null;
  return createPortal(
    <div style={{ pointerEvents: "auto" }}>{children}</div>,
    document.body,
  );
}
