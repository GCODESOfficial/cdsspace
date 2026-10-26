/**
 * Naming a file in an HTTP header.
 *
 * Header values are bytes, not text: a filename carrying an emoji, an accent
 * or any character above 255 makes the response itself fail to construct, so
 * the download does not merely arrive misnamed, it does not arrive at all.
 * "🔐 CDS Space Profile.pdf" is what turned the company profile's View button
 * into an error.
 *
 * The fix is the one the standard already defines: an ASCII filename every
 * client understands, and an RFC 5987 encoding of the real name for the
 * clients that can read it.
 */

export function contentDisposition(fileName: string, mode: "inline" | "attachment" = "inline") {
  const name = String(fileName || "").replace(/[\u0000-\u001f\u007f"\\/]/g, "").trim() || "file";
  const ascii = name
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/\s+/g, " ")
    .trim() || "file";
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
