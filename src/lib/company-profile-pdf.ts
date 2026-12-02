import "server-only";

import jsPDF from "jspdf";
import { installBrandFont } from "@/lib/pdf/pdf-fonts";
import { LANG_NAMES } from "@/lib/translate-server";

/**
 * The company profile as a plain document in another language.
 *
 * This is not the designed profile translated: that document's words are set
 * into its artwork and cannot be re-typeset by us. It is the same content,
 * page for page, in a CDS-branded reading copy, so a client who reads the
 * profile in Spanish can keep it in Spanish. The designed English original is
 * always still a click away, and this says as much on its cover.
 */

const BLUE: [number, number, number] = [10, 79, 232];
const INK: [number, number, number] = [7, 19, 59];
const BODY: [number, number, number] = [31, 42, 68];
const MUTED: [number, number, number] = [92, 108, 139];

// A4 portrait in points: this is a document to read, not a deck.
const WIDTH = 595;
const HEIGHT = 842;
const MARGIN = 56;

export function translatedProfileFileName(lang: string) {
  return `CDS-Space-company-profile-${lang}.pdf`;
}

export function buildTranslatedProfilePdf(input: {
  pages: string[];
  lang: string;
  sourceName: string;
}): ArrayBuffer {
  const doc = new jsPDF({ unit: "pt", format: [WIDTH, HEIGHT], orientation: "portrait", compress: true });
  installBrandFont(doc, { mixedRuns: true });
  const language = LANG_NAMES[input.lang] || input.lang;
  const usable = WIDTH - MARGIN * 2;

  const setText = (color: [number, number, number], size: number, bold = false) => {
    doc.setFont("NeueCampton", bold ? "bold" : "normal");
    doc.setFontSize(size);
    doc.setTextColor(...color);
  };

  const wrap = (value: string, size: number, bold = false) => {
    doc.setFont("NeueCampton", bold ? "bold" : "normal");
    doc.setFontSize(size);
    return doc.splitTextToSize(value || "", usable) as string[];
  };

  // Cover: what this document is, and what it is not.
  doc.setFillColor(...BLUE);
  doc.rect(0, 0, WIDTH, 220, "F");
  setText([255, 255, 255], 11, true);
  doc.text("CDS SPACE", MARGIN, 96);
  setText([255, 255, 255], 30, true);
  doc.text(wrap("Company profile", 30, true), MARGIN, 140);
  setText([255, 255, 255], 13);
  doc.text(`In ${language}`, MARGIN, 182);

  setText(BODY, 11);
  doc.setLineHeightFactor(1.5);
  doc.text(
    wrap(
      `This is a reading copy of the CDS Space company profile, translated into ${language} page by page. The designed original, "${input.sourceName}", remains the document of record and is available in English from the same link.`,
      11,
    ),
    MARGIN,
    270,
  );
  setText(MUTED, 10);
  doc.text("cdsspace.pro", MARGIN, HEIGHT - MARGIN);

  let printed = 0;
  input.pages.forEach((text, index) => {
    const content = (text || "").trim();
    // A cover or a full-page photograph has no words. Printing an empty page
    // headed "Page 4" would only make the reader wonder what they missed.
    if (content.length < 2) return;
    doc.addPage([WIDTH, HEIGHT], "portrait");
    printed += 1;

    setText(BLUE, 9, true);
    doc.text(`PAGE ${index + 1}`, MARGIN, MARGIN);
    doc.setDrawColor(222, 232, 250);
    doc.setLineWidth(0.8);
    doc.line(MARGIN, MARGIN + 10, WIDTH - MARGIN, MARGIN + 10);

    const lines = wrap(content, 11.5);
    setText(INK, 11.5);
    doc.setLineHeightFactor(1.55);

    // A page of the original can run longer than a page of this one, so the
    // text flows onto as many sheets as it needs rather than being cut off.
    const perSheet = Math.floor((HEIGHT - MARGIN * 2 - 40) / (11.5 * 1.55));
    for (let start = 0; start < lines.length; start += perSheet) {
      if (start > 0) {
        doc.addPage([WIDTH, HEIGHT], "portrait");
        setText(BLUE, 9, true);
        doc.text(`PAGE ${index + 1} CONTINUED`, MARGIN, MARGIN);
        doc.setDrawColor(222, 232, 250);
        doc.line(MARGIN, MARGIN + 10, WIDTH - MARGIN, MARGIN + 10);
        setText(INK, 11.5);
        doc.setLineHeightFactor(1.55);
      }
      doc.text(lines.slice(start, start + perSheet), MARGIN, MARGIN + 38);
    }
  });

  if (!printed) {
    doc.addPage([WIDTH, HEIGHT], "portrait");
    setText(BODY, 12);
    doc.text(wrap("This profile has no readable text to translate: its pages are artwork.", 12), MARGIN, MARGIN + 40);
  }

  return doc.output("arraybuffer") as ArrayBuffer;
}
