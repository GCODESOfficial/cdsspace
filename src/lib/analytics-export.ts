/**
 * Turning what is on screen into a picture.
 *
 * Every panel on the analytics page can be taken away on its own, and the page
 * as a whole can be taken in one go. The file is a PNG rather than a JPG
 * because these are charts and tables: PNG is lossless, so hairline chart
 * strokes, 10px labels and the edges of the bars stay exactly as drawn, while
 * JPG would ring and smear them. The same picture as a JPG is also no smaller
 * at a quality that keeps small text readable.
 *
 * The capture is done by cloning the node, writing every computed style onto
 * the clone, and handing the result to the browser inside an SVG foreignObject
 * so the browser's own renderer draws it. That is what makes it match the
 * screen exactly, and it is why this does not use html2canvas, which parses
 * colours itself and cannot read the oklch values Tailwind 4 emits.
 */

/** Marks chrome that should not appear inside the picture, such as the download button itself. */
export const HIDE_IN_CAPTURE = "data-capture-hide";

/**
 * Chrome's canvas is limited by total area as well as by either side, and
 * Safari's limit is lower still. A tall page therefore has its scale reduced
 * rather than producing a blank image, which is what overflowing the limit
 * gives you.
 */
const MAX_SIDE = 16384;
const MAX_AREA = 150_000_000;

/** Properties worth carrying over. The whole computed set is slow on a long page and gains nothing. */
const COPIED = [
  "display", "position", "top", "right", "bottom", "left", "float", "clear", "z-index", "box-sizing", "overflow",
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin", "padding", "border", "border-radius", "outline", "box-shadow",
  "flex", "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis",
  "align-items", "align-self", "align-content", "justify-content", "justify-items", "justify-self", "gap", "order",
  "grid-template-columns", "grid-template-rows", "grid-column", "grid-row", "grid-auto-flow", "grid-auto-rows",
  "font", "font-family", "font-size", "font-weight", "font-style", "font-variant-numeric",
  "line-height", "letter-spacing", "text-align", "text-decoration", "text-transform", "text-overflow",
  "white-space", "word-break", "overflow-wrap", "vertical-align",
  "color", "background", "background-color", "background-image", "background-size", "background-position",
  "opacity", "visibility", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "transform", "transform-origin", "border-collapse", "table-layout", "list-style",
];

/** Writes the screen's own styles onto a detached copy, which has no stylesheet of its own. */
function inlineStyles(source: Element, clone: Element) {
  const computed = window.getComputedStyle(source);
  const target = (clone as HTMLElement).style;
  if (target) {
    for (const property of COPIED) {
      const value = computed.getPropertyValue(property);
      if (value) target.setProperty(property, value);
    }
    // Nothing is mid-animation in a still picture, and a scrollable panel is
    // shown in full rather than cropped to its scrollbar.
    target.setProperty("animation", "none");
    target.setProperty("transition", "none");
    const overflowY = computed.getPropertyValue("overflow-y");
    if (overflowY === "auto" || overflowY === "scroll") {
      // The copied height is the height of the box, not of what is inside it,
      // so it has to go as well: leaving it would free the overflow and then
      // clip at exactly the same place.
      target.setProperty("overflow", "visible");
      target.setProperty("max-height", "none");
      target.setProperty("height", "auto");
    }
  }
  const sourceChildren = source.children;
  const cloneChildren = clone.children;
  for (let index = 0; index < sourceChildren.length; index += 1) {
    const childClone = cloneChildren[index];
    if (childClone) inlineStyles(sourceChildren[index], childClone);
  }
}

/**
 * Draws one element and hands the browser the resulting PNG.
 *
 * Returns nothing and throws nothing the caller must handle: a failure is
 * reported through `onError` so the page can say so in its own words rather
 * than leaving a button that silently does nothing.
 */
export async function downloadElementAsPng(
  element: HTMLElement | null,
  filename: string,
  options: { background?: string; scale?: number; onError?: (message: string) => void } = {},
) {
  if (!element) {
    options.onError?.("There is nothing to download yet.");
    return;
  }
  try {
    const rect = element.getBoundingClientRect();
    // scrollHeight catches a panel whose own list is taller than its box.
    const width = Math.ceil(Math.max(rect.width, element.scrollWidth));
    const height = Math.ceil(Math.max(rect.height, element.scrollHeight));
    if (!width || !height) throw new Error("empty");

    const clone = element.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(`[${HIDE_IN_CAPTURE}]`).forEach((node) => node.remove());
    inlineStyles(element, clone);
    clone.style.setProperty("margin", "0");
    clone.style.setProperty("width", `${width}px`);

    // Opening a panel's scrolling list makes the copy taller than the box it
    // was measured from, so the copy is laid out off-screen and measured
    // again. Measuring only the original crops the picture, or spills the
    // extra rows over whatever was drawn beneath them.
    clone.style.setProperty("height", "auto");
    clone.style.setProperty("position", "fixed");
    clone.style.setProperty("top", "0");
    clone.style.setProperty("left", "-100000px");
    document.body.appendChild(clone);
    const grown = Math.ceil(Math.max(clone.getBoundingClientRect().height, clone.scrollHeight, height));
    clone.remove();
    clone.style.setProperty("position", "static");
    clone.style.setProperty("left", "auto");
    clone.style.setProperty("height", `${grown}px`);

    // Three times the screen keeps 10px axis labels sharp when the picture is
    // opened at full size, reduced only as far as the canvas limits demand.
    const wanted = options.scale ?? 3;
    const scale = Math.max(1, Math.min(wanted, MAX_SIDE / width, MAX_SIDE / grown, Math.sqrt(MAX_AREA / (width * grown))));

    const background = options.background || "#F4F7FE";
    const serialized = new XMLSerializer().serializeToString(clone);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${grown}" viewBox="0 0 ${width} ${grown}">` +
      `<foreignObject x="0" y="0" width="${width}" height="${grown}">` +
      `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${width}px;height:${grown}px;background:${background};">${serialized}</div>` +
      `</foreignObject></svg>`;

    const image = new Image();
    image.decoding = "sync";
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("The picture could not be drawn."));
      // A data URL rather than a blob URL: an SVG loaded from a blob URL is
      // treated as cross-origin by Safari and taints the canvas.
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(grown * scale);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This browser cannot draw the picture.");
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The picture could not be saved.");

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoked on a later tick: Safari has not finished with the URL when the
    // click returns, and revoking at once gives an empty file.
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (error) {
    options.onError?.(error instanceof Error && error.message !== "empty"
      ? `That could not be saved as a picture: ${error.message}`
      : "That could not be saved as a picture.");
  }
}

/** A filename that says what it holds and when it was taken. */
export function exportName(parts: Array<string>, extension = "png") {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  return `${[...parts, stamp].map((part) => part.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")).filter(Boolean).join("-")}.${extension}`;
}
