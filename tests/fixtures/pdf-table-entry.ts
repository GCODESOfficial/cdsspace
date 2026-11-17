// Test entry point: one bundle holding the PDF table reader and the parser it
// feeds, so the test exercises the same path the import route takes.
export { extractPdfTableText } from "@/lib/pdf-table-text";
export { parseProspectRows, dedupeProspects } from "@/lib/prospect-list-parser";
