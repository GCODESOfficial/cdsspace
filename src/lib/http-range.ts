/**
 * Serving a file the way a PDF reader wants to read it.
 *
 * A reader does not want ten megabytes before it can show page one: given
 * `Accept-Ranges`, it asks for the few kilobytes holding the page it is about
 * to draw, and asks again as the reader scrolls. Without range support it has
 * no choice but to download everything first, which is the difference between
 * a profile that opens at once and one that sits at "Loading, 5%".
 *
 * Shared so every document route answers the same way.
 */

export type RangeResponse = {
  status: 200 | 206 | 416;
  body: Buffer;
  headers: Record<string, string>;
};

/**
 * Builds the response for a possible range request.
 *
 * `etag` lets a reader revalidate instead of refetching, and lets a client
 * cache keyed on it know when the file behind the link has been replaced.
 */
export function rangeResponse(input: {
  bytes: Buffer;
  rangeHeader: string | null;
  contentType: string;
  disposition: string;
  etag: string;
  /** How long a browser may keep it. A tokenised link is still private. */
  cacheControl?: string;
}): RangeResponse {
  const total = input.bytes.byteLength;
  const base: Record<string, string> = {
    "Content-Type": input.contentType,
    "Content-Disposition": input.disposition,
    "Accept-Ranges": "bytes",
    ETag: input.etag,
    "Cache-Control": input.cacheControl || "private, no-store",
  };

  const match = /^bytes=(\d*)-(\d*)$/.exec(String(input.rangeHeader || "").trim());
  if (!match) {
    return { status: 200, body: input.bytes, headers: { ...base, "Content-Length": String(total) } };
  }

  // "bytes=-500" means the last 500 bytes, which is how a reader finds a PDF's
  // cross-reference table before anything else.
  const hasStart = match[1] !== "";
  const hasEnd = match[2] !== "";
  let start = hasStart ? Number(match[1]) : 0;
  let end = hasEnd ? Number(match[2]) : total - 1;
  if (!hasStart && hasEnd) {
    start = Math.max(0, total - Number(match[2]));
    end = total - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
    return {
      status: 416,
      body: Buffer.alloc(0),
      headers: { ...base, "Content-Range": `bytes */${total}` },
    };
  }
  end = Math.min(end, total - 1);

  return {
    status: 206,
    body: input.bytes.subarray(start, end + 1),
    headers: {
      ...base,
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": String(end - start + 1),
    },
  };
}
