/**
 * Reading a *table* out of a PDF, rather than just its words.
 *
 * `extractPdfText` merges every text run into one stream, which is right for
 * prose and useless for a grid: a research sheet exported from a spreadsheet
 * comes back as a single 50,000-character line with the columns run together,
 * so a line-based parser sees one unreadable line and reports nothing found.
 *
 * Every text run in a PDF carries its position, so the rows and columns are
 * still there even though the plain text has lost them. This groups runs by
 * their baseline to recover the rows, assigns each run to a column using the
 * x positions of the header, and emits tab-separated lines. The result goes
 * through the ordinary table parser, so a PDF and a pasted spreadsheet are
 * read by exactly the same code.
 *
 * It reconstructs; it never invents. If no header can be found the page is
 * skipped and the caller falls back to the plain text reading.
 */
import "server-only";

/** Words that identify a header row in a list of people or companies. */
const HEADER_WORDS = [
  "brand name", "company", "company name", "business name", "name",
  "primary phone", "phone", "telephone", "mobile", "primary email", "email",
  "state", "city", "city / town", "website", "category", "contact",
];

/** Two runs are on the same line when their baselines are this close. */
const LINE_TOLERANCE = 1.5;

/** A gap wider than this between two runs is a space, not a word break. */
const WORD_GAP = 0.6;

type Run = { text: string; x: number; y: number; width: number };

export async function extractPdfTableText(buffer: Buffer): Promise<string> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(buffer));

  const out: string[] = [];
  // A long table repeats on later pages without repeating its header, so the
  // columns found on one page carry forward until another header appears.
  let columns: number[] | null = null;

  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();

    const runs: Run[] = [];
    for (const item of content.items as Array<{ str?: string; transform?: number[]; width?: number }>) {
      const text = typeof item.str === "string" ? item.str.trim() : "";
      if (!text || !item.transform) continue;
      runs.push({
        text,
        x: item.transform[4],
        y: Math.round(item.transform[5] / LINE_TOLERANCE) * LINE_TOLERANCE,
        width: typeof item.width === "number" ? item.width : 0,
      });
    }
    if (runs.length === 0) continue;

    const byLine = new Map<number, Run[]>();
    for (const run of runs) {
      const line = byLine.get(run.y);
      if (line) line.push(run);
      else byLine.set(run.y, [run]);
    }
    // PDF y grows upwards, so the top line of the page is the largest y.
    const lines = [...byLine.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, line]) => line.sort((a, b) => a.x - b.x));

    const header = findHeader(lines);
    if (header) columns = header.map((run) => run.x);
    if (!columns) continue;

    const bands = columns;
    const cellsFor = (line: Run[]) => {
      const cells = new Array<string>(bands.length).fill("");
      const previous = new Array<Run | null>(bands.length).fill(null);
      for (const run of line) {
        const index = columnFor(run.x, bands);
        const last = previous[index];
        previous[index] = run;
        if (!cells[index]) {
          cells[index] = run.text;
          continue;
        }
        // A PDF splits text into runs wherever it likes, including the middle
        // of a word, so joining every run with a space breaks an email in
        // half. A run that begins where the last one ended is the rest of the
        // same word; a visible gap is a real space.
        const gap = last ? run.x - (last.x + last.width) : 0;
        cells[index] += gap > WORD_GAP ? ` ${run.text}` : run.text;
      }
      return cells;
    };

    // A line whose first column is filled starts a record. A line without one
    // is the overflow of a cell that wrapped, and it belongs to whichever
    // record sits closest to it: a wrapped cell can print above its row's
    // baseline as well as below it, so the line above is not always the owner.
    const records: Array<{ y: number; cells: string[] }> = [];
    const orphans: Array<{ y: number; cells: string[] }> = [];
    for (const line of lines) {
      if (header && line === header) continue;
      const cells = cellsFor(line);
      if (!cells.some(Boolean)) continue;
      const y = line[0].y;
      if (cells[0]) records.push({ y, cells });
      else orphans.push({ y, cells });
    }

    for (const orphan of orphans) {
      let owner: { y: number; cells: string[] } | null = null;
      let best = Infinity;
      for (const record of records) {
        const distance = Math.abs(record.y - orphan.y);
        if (distance < best) {
          best = distance;
          owner = record;
        }
      }
      // Nothing to attach to: the text is not part of any row, so it is left
      // out rather than guessed into one.
      if (!owner) continue;
      orphan.cells.forEach((value, index) => {
        if (!value) return;
        owner.cells[index] = owner.cells[index] ? `${owner.cells[index]} ${value}` : value;
      });
    }

    const rows = records.map((record) => record.cells);
    if (header) out.push(header.map((run) => run.text).join("\t"));

    for (const row of rows) out.push(row.join("\t"));
  }

  return out.join("\n");
}

/** The line that names the most columns, if any line names enough of them. */
function findHeader(lines: Run[][]): Run[] | null {
  let best: Run[] | null = null;
  let bestScore = 0;
  for (const line of lines) {
    const score = line.filter((run) => HEADER_WORDS.includes(run.text.toLowerCase())).length;
    if (score > bestScore) {
      bestScore = score;
      best = line;
    }
  }
  // Two matches can happen by chance in ordinary prose. Three is a table.
  return bestScore >= 3 ? best : null;
}

/** The column a run sits in: the last one starting at or before it. */
function columnFor(x: number, bands: number[]): number {
  let found = 0;
  for (let index = 0; index < bands.length; index += 1) {
    // A small tolerance, because a cell's text can start a hair left of the
    // heading above it.
    if (x >= bands[index] - 2) found = index;
  }
  return found;
}
