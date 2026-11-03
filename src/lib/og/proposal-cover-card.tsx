/* eslint-disable @next/next/no-img-element */
/**
 * The proposal's own first page, as the link preview.
 *
 * A proposal sent on WhatsApp or in a social inbox used to unfurl as the
 * site-wide card, so the thing the client was being handed looked like every
 * other link from us. This draws the deck's cover slide instead: the brand's
 * own name, the line written for them, and the date it was prepared, on the
 * same blue plate with the same world map the deck opens with.
 *
 * It is the cover slide redrawn for a 1.91:1 card rather than a screenshot of
 * it: the slide is 16:9, and cropping one to this shape either loses the map
 * or crushes the title. The proportions here are the slide's, re-fitted.
 */
import type { ReactElement } from "react";
import { getCdsLogoDataUri, OG_SIZE } from "./brand-card";

export interface ProposalCoverCardProps {
    /** The deck cover title, normally the brand's name. */
    title: string;
    /** The one line written under it. */
    subtitle: string;
    /** "Prepared for ..." - the contacts, or the brand. */
    preparedFor: string;
    /** Already formatted for reading. */
    dateLabel: string;
    /** The world map artwork as a PNG data URI, when it rendered. */
    mapDataUri?: string | null;
    /**
     * A cover image uploaded for this proposal, as a data URI. When present it
     * is the whole card: the deck shows it full-bleed in place of the drawn
     * cover, so the preview must match what the client opens.
     */
    coverDataUri?: string | null;
}

const BLUE = "#0050DB";
// The map is 1920x532 in the deck; it is placed at that proportion so the
// card never stretches it into a shape the slide does not use.
const MAP_HEIGHT = Math.round((OG_SIZE.width * 532) / 1920);

export function renderProposalCoverCard(p: ProposalCoverCardProps): ReactElement {
    if (p.coverDataUri) {
        return (
            <div style={{ width: OG_SIZE.width, height: OG_SIZE.height, display: "flex", background: BLUE }}>
                <img src={p.coverDataUri} alt="" width={OG_SIZE.width} height={OG_SIZE.height} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            </div>
        );
    }

    const logoDataUri = getCdsLogoDataUri();
    const title = p.title.trim();
    // The brand name is the hero. Long names step down rather than wrap into
    // the map, which is what the slide's own 4.3cqw does at 16:9.
    const titleSize = title.length > 46 ? 56 : title.length > 32 ? 68 : title.length > 22 ? 80 : 92;

    return (
        <div
            style={{
                width: OG_SIZE.width,
                height: OG_SIZE.height,
                position: "relative",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                padding: "58px 70px",
                color: "#FFFFFF",
                background: BLUE,
                fontFamily: "Inter, system-ui, -apple-system, sans-serif",
            }}
        >
            {p.mapDataUri ? (
                <img
                    src={p.mapDataUri}
                    alt=""
                    width={OG_SIZE.width}
                    height={MAP_HEIGHT}
                    style={{ position: "absolute", left: 0, right: 0, bottom: 0, width: OG_SIZE.width, height: MAP_HEIGHT }}
                />
            ) : null}

            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 40 }}>
                <div style={{ display: "flex", flexDirection: "column", maxWidth: 820 }}>
                    <div style={{ display: "flex", fontSize: titleSize, fontWeight: 800, letterSpacing: -1.4, lineHeight: 1.04 }}>{title}</div>
                    {p.subtitle ? (
                        <div style={{ display: "flex", marginTop: 18, maxWidth: 760, fontSize: 28, fontWeight: 400, lineHeight: 1.34, color: "rgba(255,255,255,0.92)" }}>
                            {p.subtitle}
                        </div>
                    ) : null}
                </div>
                {logoDataUri ? (
                    <img src={logoDataUri} alt="CDS Space" width={132} height={44} style={{ width: 132, height: 44, objectFit: "contain" }} />
                ) : (
                    <div style={{ display: "flex" }} />
                )}
            </div>

            <div style={{ display: "flex", flexDirection: "column", fontSize: 21, color: "rgba(255,255,255,0.92)" }}>
                <div style={{ display: "flex", fontWeight: 700 }}>Prepared for {p.preparedFor}</div>
                {p.dateLabel ? <div style={{ display: "flex", marginTop: 6, opacity: 0.8 }}>{p.dateLabel}</div> : null}
            </div>
        </div>
    );
}
