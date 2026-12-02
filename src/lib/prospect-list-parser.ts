/**
 * Reading a list of prospects out of a pasted table or a PDF.
 *
 * The checklist was one-at-a-time, which is fine for a prospect somebody just
 * spoke to and hopeless for the research lists that arrive as a spreadsheet of
 * a hundred companies. This turns either into rows the team can look at before
 * anything is written.
 *
 * Nothing here saves. It reads, and it says what it understood and what it did
 * not, because the one thing worse than a slow import is a fast one that
 * quietly files a phone number as a company name. The caller shows the result
 * and only writes what the person confirms.
 *
 * Deliberately not an AI step. A table has a shape, and guessing at a shape we
 * can read is how you get a hundred plausible wrong rows instead of ten honest
 * failures.
 */

export type ParsedProspect = {
  display_name: string;
  company_name: string;
  website: string;
  social_url: string;
  email: string;
  phone: string;
  location: string;
  notes: string;
  next_action: string;
};

export type ImportReading = {
  rows: ParsedProspect[];
  /** Lines that carried no company name, with the reason, for showing back. */
  skipped: Array<{ line: string; reason: string }>;
  /** How the text was read, so the person can tell whether it understood them. */
  shape: "table" | "fields" | "empty";
  /** Column headings as understood, when there were any. */
  columns: string[];
};

const EMPTY_ROW: ParsedProspect = {
  display_name: "", company_name: "", website: "", social_url: "", email: "",
  phone: "", location: "", notes: "", next_action: "",
};

/** Values that mean "we do not know yet" and must not be stored as data. */
const PLACEHOLDERS = [
  "tbd", "n/a", "na", "none", "nil", "not confirmed", "unknown", "-", "--",
  "tbd - research needed", "tbd - verify official url", "not applicable",
];

function clean(value: string | undefined | null, max = 500) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (PLACEHOLDERS.includes(text.toLowerCase())) return "";
  // "TBD - Verify Official URL" and friends: anything that opens with TBD is a
  // note to a researcher, not a value.
  if (/^tbd\b/i.test(text) || /^not\s+confirmed\b/i.test(text)) return "";
  return text.slice(0, max);
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const URL_LIKE = /\b((?:https?:\/\/|www\.)[^\s,;]+|[a-z0-9-]+\.(?:com|org|net|ng|io|co|pro|fm|edu|gov)(?:\.[a-z]{2,3})?(?:\/[^\s,;]*)?)/i;
const SOCIAL = /(instagram\.com|facebook\.com|linkedin\.com|twitter\.com|x\.com|tiktok\.com)/i;
// Nigerian mobile and landline shapes, with or without spaces.
const PHONE = /(?:\+?234|0)\d[\d\s-]{7,16}\d/;

const WHOLE_EMAIL = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

/**
 * An address an exporter broke in half.
 *
 * A narrow column wraps a long address mid-word, and the two halves come back
 * with a space between them. No email contains a space, so a space inside one
 * is damage from the export rather than data: closing it up is a repair, not a
 * guess. If closing it up does not produce a single valid address, the cell
 * held more than one and the first is used instead.
 */
function repairEmail(value: string): string {
  if (!value || !value.includes(" ")) return value;
  const joined = value.replace(/\s+/g, "");
  if (WHOLE_EMAIL.test(joined)) return joined;
  return firstMatch(value, EMAIL);
}

function firstMatch(value: string, pattern: RegExp) {
  const found = value.match(pattern);
  return found ? found[0].trim() : "";
}

/** Splits a line on whichever delimiter it actually uses. */
function splitCells(line: string): string[] {
  if (line.includes("\t")) return line.split("\t");
  if (line.includes("|")) return line.split("|");
  // A comma split is only safe when the line is not mostly prose.
  const commas = (line.match(/,/g) || []).length;
  if (commas >= 2) return line.split(",");
  return [line];
}

const HEADER_ALIASES: Record<string, keyof ParsedProspect | "skip"> = {
  "brand name": "display_name",
  "company": "company_name",
  "company name": "company_name",
  "business name": "display_name",
  "name": "display_name",
  "parent / group": "company_name",
  "parent/group": "company_name",
  "website": "website",
  "website / social link": "website",
  "website/social link": "website",
  "url": "website",
  "social": "social_url",
  "social url": "social_url",
  "social link": "social_url",
  "instagram": "social_url",
  "email": "email",
  "primary email": "email",
  "e-mail": "email",
  "phone": "phone",
  "primary phone": "phone",
  "telephone": "phone",
  "mobile": "phone",
  "location": "location",
  "city": "location",
  "city / town": "location",
  "city/town": "location",
  "state": "location",
  "notes": "notes",
  "category": "notes",
  "priority tier": "notes",
  "recommended cds service fit": "next_action",
  "service fit": "next_action",
  "next action": "next_action",
  "what we would do": "next_action",
};

function headerMap(cells: string[]): Array<keyof ParsedProspect | "skip"> | null {
  const mapped = cells.map((cell) => {
    const key = cell.replace(/\s+/g, " ").trim().toLowerCase();
    return HEADER_ALIASES[key] ?? "skip";
  });
  // A header row has to identify the company, or it is just the first data row.
  return mapped.includes("display_name") || mapped.includes("company_name") ? mapped : null;
}

/** Everything a row says that has no column of its own becomes a note. */
function addNote(row: ParsedProspect, text: string) {
  const value = clean(text, 300);
  if (!value) return;
  row.notes = row.notes ? `${row.notes} | ${value}` : value;
}

/**
 * One line of a delimited table, read through the header if there was one.
 */
function readTableLine(cells: string[], map: Array<keyof ParsedProspect | "skip"> | null): ParsedProspect {
  const row: ParsedProspect = { ...EMPTY_ROW };
  const extras: string[] = [];

  cells.forEach((rawCell, index) => {
    const cell = clean(rawCell);
    if (!cell) return;
    const field = map ? map[index] : undefined;
    if (field && field !== "skip") {
      // Location is assembled from however many location columns there were.
      if (field === "location" && row.location) row.location = `${row.location}, ${cell}`;
      else if (field === "notes") addNote(row, cell);
      else if (!row[field]) row[field] = cell;
      return;
    }
    if (map) { extras.push(cell); return; }

    // No header: recognise the cell by what it looks like.
    if (!row.email && EMAIL.test(cell)) { row.email = firstMatch(cell, EMAIL); return; }
    if (!row.social_url && SOCIAL.test(cell)) { row.social_url = firstMatch(cell, URL_LIKE) || cell; return; }
    if (!row.website && URL_LIKE.test(cell)) { row.website = firstMatch(cell, URL_LIKE); return; }
    if (!row.phone && PHONE.test(cell)) { row.phone = firstMatch(cell, PHONE); return; }
    // A leading serial number is not a company. Without this the first
    // column of any numbered list becomes the name of every prospect.
    if (!row.display_name && !/^[\d.]+$/.test(cell)) { row.display_name = cell; return; }
    extras.push(cell);
  });

  // A cell can hold several things at once: a column of "0803 ... info@x.com".
  if (!row.email) row.email = firstMatch(cells.join(" "), EMAIL);
  row.email = repairEmail(row.email);
  if (!row.phone) row.phone = firstMatch(cells.join(" "), PHONE);
  if (row.website && SOCIAL.test(row.website) && !row.social_url) {
    row.social_url = row.website;
    row.website = "";
  }
  for (const extra of extras) addNote(row, extra);
  if (!row.display_name && row.company_name) row.display_name = row.company_name;
  if (/^[\d.]+$/.test(row.display_name)) row.display_name = "";
  return row;
}

/**
 * "Acme Ltd | acme.com | info@acme.com" and "Acme Ltd, Uyo, 0803..." both read
 * the same way, and so does a block of "Name: Acme" lines.
 */
function readFieldBlock(block: string): ParsedProspect {
  const row: ParsedProspect = { ...EMPTY_ROW };
  for (const line of block.split(/\n/)) {
    const pair = line.match(/^\s*([A-Za-z /]+)\s*[:=]\s*(.+)$/);
    if (!pair) {
      if (!row.display_name) row.display_name = clean(line, 200);
      else addNote(row, line);
      continue;
    }
    const key = pair[1].replace(/\s+/g, " ").trim().toLowerCase();
    const value = clean(pair[2]);
    if (!value) continue;
    const field = HEADER_ALIASES[key];
    if (field && field !== "skip") {
      if (field === "notes") addNote(row, value);
      else if (!row[field]) row[field] = value;
    } else {
      addNote(row, `${pair[1].trim()}: ${value}`);
    }
  }
  if (!row.display_name && row.company_name) row.display_name = row.company_name;
  return row;
}

/** A line that is page furniture rather than a company. */
function isNoise(line: string) {
  const text = line.trim();
  if (!text) return true;
  if (text.length < 2) return true;
  if (/^(s\/n|page \d|cds space|arranged by|total|sequential)/i.test(text)) return true;
  // A row of nothing but numbers is a page number or a column of counts.
  if (/^[\d\s.,%-]+$/.test(text)) return true;
  return false;
}

export function parseProspectRows(input: string): ImportReading {
  const text = String(input || "").replace(/\r\n?/g, "\n").trim();
  if (!text) return { rows: [], skipped: [], shape: "empty", columns: [] };

  const rows: ParsedProspect[] = [];
  const skipped: Array<{ line: string; reason: string }> = [];

  // A blank line between blocks of "Key: value" means the person pasted
  // details rather than a table.
  const looksLikeFields = /^\s*[A-Za-z /]+\s*[:=]\s*\S/m.test(text) && !text.includes("\t");
  if (looksLikeFields) {
    for (const block of text.split(/\n{2,}/)) {
      if (!block.trim()) continue;
      const row = readFieldBlock(block);
      if (row.display_name) rows.push(row);
      else skipped.push({ line: block.slice(0, 120), reason: "No company name in this block" });
    }
    return { rows, skipped, shape: "fields", columns: [] };
  }

  const lines = text.split("\n");
  let map: Array<keyof ParsedProspect | "skip"> | null = null;
  let columns: string[] = [];

  for (const line of lines) {
    const cells = splitCells(line);
    // The heading row is looked for BEFORE the noise filter, because a
    // research sheet's headings start with "S/N", which the filter would
    // otherwise throw away. Losing the headings is not a missing line: every
    // row after it is then read by position and the serial number becomes the
    // company name.
    if (!map) {
      const candidate = headerMap(cells);
      if (candidate) {
        map = candidate;
        columns = cells.map((cell) => cell.trim()).filter(Boolean);
        continue;
      }
    }
    if (isNoise(line)) continue;
    const row = readTableLine(cells, map);
    if (!row.display_name) {
      skipped.push({ line: line.trim().slice(0, 120), reason: "No company name on this line" });
      continue;
    }
    rows.push(row);
  }

  return { rows, skipped, shape: "table", columns };
}

/**
 * Two rows for the same company, or the same email, are one company.
 *
 * Research lists repeat: a group's brands often share a switchboard and an
 * inbox. The name is what distinguishes them, so only an exact name match
 * collapses a row; a shared email is kept as a separate prospect.
 */
export function dedupeProspects(rows: ParsedProspect[]): ParsedProspect[] {
  const seen = new Map<string, ParsedProspect>();
  for (const row of rows) {
    const key = row.display_name.trim().toLowerCase();
    if (!key) continue;
    const existing = seen.get(key);
    if (!existing) { seen.set(key, row); continue; }
    // Keep whichever copy knows more.
    for (const field of Object.keys(row) as Array<keyof ParsedProspect>) {
      if (!existing[field] && row[field]) existing[field] = row[field];
    }
  }
  return [...seen.values()];
}
