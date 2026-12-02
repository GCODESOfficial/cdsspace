/**
 * A work in progress, saved to the person's own computer.
 *
 * Putting a work together takes a while: a cover, several images in a chosen
 * order, scope and deliverables typed out. Until now all of that lived in the
 * page, so a closed tab or a failed publish lost it. This writes the whole
 * thing to one file that can be kept anywhere, moved between machines, and
 * opened again to carry on.
 *
 * Images are embedded rather than referenced, because a draft that points at
 * files on a desktop stops working the moment they move.
 */

export const WORK_DRAFT_VERSION = 1;
export const WORK_DRAFT_EXTENSION = "cdswork";

export type WorkDraftImage = {
  name: string;
  type: string;
  /** The file itself, base64 in a data URL, so the draft stands alone. */
  data: string;
  position?: number;
  size?: { width: number; height: number };
  isFullWidth?: boolean;
  spanRows?: number;
  transformations?: Record<string, unknown>;
};

export type WorkDraft = {
  kind: "cds-space-work-draft";
  version: number;
  savedAt: string;
  title: string;
  description: string;
  category: string;
  industry: string;
  projectScope: string;
  deliverables: string;
  timeline: string;
  cover: WorkDraftImage | null;
  images: WorkDraftImage[];
};

function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });
}

async function dataUrlToFile(entry: WorkDraftImage): Promise<File> {
  const response = await fetch(entry.data);
  const blob = await response.blob();
  return new File([blob], entry.name || "image", { type: entry.type || blob.type, lastModified: Date.now() });
}

/** Everything on the form, as one object ready to be written out. */
export async function buildWorkDraft(input: {
  title: string;
  description: string;
  category: string;
  industry: string;
  projectScope: string;
  deliverables: string;
  timeline: string;
  cover: File | null;
  images: Array<{ file?: File | null; position?: number; size?: { width: number; height: number }; isFullWidth?: boolean; spanRows?: number; transformations?: Record<string, unknown> }>;
}): Promise<WorkDraft> {
  const cover = input.cover
    ? { name: input.cover.name, type: input.cover.type, data: await fileToDataUrl(input.cover) }
    : null;

  const images: WorkDraftImage[] = [];
  for (const [index, image] of input.images.entries()) {
    if (!image.file) continue;
    images.push({
      name: image.file.name,
      type: image.file.type,
      data: await fileToDataUrl(image.file),
      position: image.position ?? index,
      size: image.size,
      isFullWidth: image.isFullWidth,
      spanRows: image.spanRows,
      transformations: image.transformations,
    });
  }

  return {
    kind: "cds-space-work-draft",
    version: WORK_DRAFT_VERSION,
    savedAt: new Date().toISOString(),
    title: input.title,
    description: input.description,
    category: input.category,
    industry: input.industry,
    projectScope: input.projectScope,
    deliverables: input.deliverables,
    timeline: input.timeline,
    cover,
    images,
  };
}

/** A sensible file name, taken from the work's title. */
export function workDraftFileName(title: string) {
  const base = String(title || "untitled work")
    .replace(/[^\w\s-]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase()
    .slice(0, 60) || "untitled-work";
  return `${base}.${WORK_DRAFT_EXTENSION}`;
}

/** Hands the draft to the browser as a download. */
export function downloadWorkDraft(draft: WorkDraft) {
  const blob = new Blob([JSON.stringify(draft)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = workDraftFileName(draft.title);
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Released on the next turn of the loop, once the download has started.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Reads a saved draft back. Throws with a plain reason when the file is not
 * one of ours, rather than failing silently on a half-understood object.
 */
export async function readWorkDraft(file: File) {
  let parsed: WorkDraft;
  try {
    parsed = JSON.parse(await file.text()) as WorkDraft;
  } catch {
    throw new Error("That file is not a saved work draft.");
  }
  if (parsed?.kind !== "cds-space-work-draft") throw new Error("That file is not a saved work draft.");
  if (Number(parsed.version) > WORK_DRAFT_VERSION) {
    throw new Error("That draft was saved by a newer version of the dashboard. Update the page and try again.");
  }

  const cover = parsed.cover ? await dataUrlToFile(parsed.cover) : null;
  const images = [] as Array<{ file: File; position: number; size?: { width: number; height: number }; isFullWidth?: boolean; spanRows?: number; transformations?: Record<string, unknown> }>;
  for (const [index, entry] of (parsed.images || []).entries()) {
    images.push({
      file: await dataUrlToFile(entry),
      position: entry.position ?? index,
      size: entry.size,
      isFullWidth: entry.isFullWidth,
      spanRows: entry.spanRows,
      transformations: entry.transformations,
    });
  }

  return {
    title: parsed.title || "",
    description: parsed.description || "",
    category: parsed.category || "",
    industry: parsed.industry || "",
    projectScope: parsed.projectScope || "",
    deliverables: parsed.deliverables || "",
    timeline: parsed.timeline || "",
    savedAt: parsed.savedAt || "",
    cover,
    images,
  };
}
