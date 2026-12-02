/**
 * Warming the proposal's link preview.
 *
 * The card at /proposal/<token>/opengraph-image is drawn from the proposal's
 * own deck, so it exists as soon as the proposal does. What it does not have
 * until someone asks for it is a rendered PNG: the first request pays for the
 * render. That first request is usually WhatsApp's or LinkedIn's crawler,
 * reached within a second of the link being pasted, and a crawler that times
 * out shows no picture at all and does not always come back.
 *
 * So the render is asked for the moment the proposal is created and again
 * when it is sent, off the critical path. A failure here costs nothing: the
 * next request renders it.
 */
export function siteOrigin(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://cdsspace.pro").replace(/\/$/, "");
}

export function proposalPreviewUrl(token: string): string {
  return `${siteOrigin()}/proposal/${token}/opengraph-image`;
}

/** Ask for the card once. Never throws, never awaited for its result. */
export async function warmProposalPreview(token: string | null | undefined): Promise<void> {
  const value = String(token || "");
  if (!/^[0-9a-f-]{36}$/i.test(value)) return;
  try {
    await fetch(proposalPreviewUrl(value), { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  } catch {
    // The preview renders on demand regardless; this was only a head start.
  }
}
