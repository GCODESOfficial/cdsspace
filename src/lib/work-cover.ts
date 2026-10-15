/**
 * A work's cover can be a still or a short film.
 *
 * Covers are stored as one URL, so the kind is read from the file extension
 * the uploader produced. Keeping that in one place means the gallery, the work
 * page and the admin previews never disagree about how to show it.
 */

const VIDEO_EXTENSION = /\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i;

export function isVideoCover(url?: string | null) {
  return Boolean(url && VIDEO_EXTENSION.test(url));
}

/** What a browser should be told a cover is, for a <source> element. */
export function coverVideoType(url?: string | null) {
  const extension = String(url || "").toLowerCase().match(VIDEO_EXTENSION)?.[1];
  if (extension === "webm") return "video/webm";
  if (extension === "ogv") return "video/ogg";
  if (extension === "mov") return "video/quicktime";
  return "video/mp4";
}
