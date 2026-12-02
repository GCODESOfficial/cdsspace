/**
 * The languages a translated copy of the company profile can be printed in.
 *
 * Not a preference: the PDF font draws Latin scripts and nothing else, so
 * Cyrillic, Arabic and Chinese would come out as broken glyphs. Those
 * languages are read on screen, where the browser has the fonts, and the
 * download stays the English original. Shared by the client button and the
 * server that builds the file, so the two can never disagree.
 */
export const PRINTABLE_LANGUAGE_NAMES: Record<string, string> = {
  fr: "French", es: "Spanish", pt: "Portuguese", de: "German", nl: "Dutch",
};

export const PRINTABLE_LANGUAGE_CODES = Object.keys(PRINTABLE_LANGUAGE_NAMES);
