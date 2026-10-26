/**
 * Renders a PDF to page images, in the browser that uploaded it.
 *
 * The server cannot do this: rendering these pages in Node crashes on most of
 * them. The browser can, and the admin uploading the profile already has it
 * open, so each page is drawn once here and posted as an image. Every reader
 * afterwards loads pictures instead of a ten megabyte document.
 *
 * Pages are sent in small batches as they are drawn, so a long profile never
 * depends on one enormous request, and the profile only points at the new
 * pages once the last batch confirms they are all stored.
 */

/** Roughly three times the width the reader displays, so it stays sharp. */
const TARGET_WIDTH = 1600;
const BATCH_SIZE = 3;
const QUALITY = 0.85;

export type RenderProgress = { page: number; total: number };

let runtimePromise: Promise<typeof import("pdfjs-dist/legacy/build/pdf.mjs")> | null = null;

function loadPdfRuntime() {
  if (!runtimePromise) {
    runtimePromise = import("pdfjs-dist/legacy/build/pdf.mjs").then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      return pdfjs;
    });
  }
  return runtimePromise;
}

async function postBatch(input: {
  endpoint: string;
  version: string;
  total: number;
  pages: Array<{ number: number; blob: Blob }>;
  complete: boolean;
}) {
  const form = new FormData();
  form.set("version", input.version);
  form.set("total", String(input.total));
  if (input.complete) form.set("complete", "1");
  for (const page of input.pages) form.set(`page-${page.number}`, page.blob, `page-${page.number}.webp`);

  const response = await fetch(input.endpoint, { method: "POST", body: form });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || "The profile pages could not be stored.");
  }
}

/**
 * Draws every page of the file and uploads them. Returns how many were stored.
 */
export async function renderAndUploadProfilePages(input: {
  file: Blob;
  endpoint: string;
  onProgress?: (progress: RenderProgress) => void;
}): Promise<number> {
  const pdfjs = await loadPdfRuntime();
  const data = new Uint8Array(await input.file.arrayBuffer());
  const task = pdfjs.getDocument({ data });
  const pdf = await task.promise;
  const total = pdf.numPages;

  // One version per render, so a reader holding an old page address never
  // sees a page from a different upload.
  const version = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

  let batch: Array<{ number: number; blob: Blob }> = [];
  for (let number = 1; number <= total; number += 1) {
    const page = await pdf.getPage(number);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(3, TARGET_WIDTH / base.width) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("This browser cannot render the profile pages.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", QUALITY));
    page.cleanup();
    canvas.width = 1;
    canvas.height = 1;
    if (!blob) throw new Error(`Page ${number} could not be rendered.`);

    batch.push({ number, blob });
    input.onProgress?.({ page: number, total });

    const last = number === total;
    if (batch.length >= BATCH_SIZE || last) {
      await postBatch({ endpoint: input.endpoint, version, total, pages: batch, complete: last });
      batch = [];
    }
  }

  await task.destroy().catch(() => undefined);
  return total;
}
