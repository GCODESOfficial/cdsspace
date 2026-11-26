"use client";

import { ReadingBeacon } from "@/components/analytics/ReadingBeacon";

/** The proposal page's reading beacon. See {@link ReadingBeacon}. */
export function ProposalViewBeacon({ token, visitId }: { token: string; visitId: string }) {
  return <ReadingBeacon url={`/api/proposal/${encodeURIComponent(token)}/engagement`} visitId={visitId} />;
}
