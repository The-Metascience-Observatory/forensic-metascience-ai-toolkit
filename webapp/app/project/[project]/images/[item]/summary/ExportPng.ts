/** PNG export: a canvas to a PNG blob, and a blob to a download. */

export const toBlob = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob(b => b ? resolve(b) : reject(new Error("PNG encoding failed")), "image/png"));


export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}


/** PubPeer refuses an attached image of 3 MB or more; the margin covers
 *  whichever megabyte it counts in. */
export const PUBPEER_MAX_BYTES = 2_900_000;

const JPEG_QUALITIES = [0.95, 0.9, 0.85, 0.8];

export type FittedImage = { blob: Blob; ext: "png" | "jpg"; width: number; height: number;
  /** What was given up to fit, for the reader: "" when the PNG already fitted. */
  change: string };

type Encode = (canvas: HTMLCanvasElement, type: string, quality?: number) => Promise<Blob>;

const encodeCanvas: Encode = (canvas, type, quality) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob(b => b ? resolve(b) : reject(new Error(`${type} encoding failed`)), type, quality));

function shrink(canvas: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(canvas.width * factor));
  out.height = Math.max(1, Math.round(canvas.height * factor));
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("no 2D canvas");
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
  ctx.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}

/** The canvas as an image file under `maxBytes`, giving up as little as
 *  possible: the lossless PNG when it fits, else a JPEG at full size and
 *  the highest quality that fits, and only then fewer pixels. The canvas
 *  must be opaque (JPEG has no transparency). */
export async function fitUnder(canvas: HTMLCanvasElement, maxBytes = PUBPEER_MAX_BYTES,
  encode: Encode = encodeCanvas, resize: typeof shrink = shrink): Promise<FittedImage> {
  const { width, height } = canvas;
  const png = await encode(canvas, "image/png");
  if (png.size <= maxBytes) return { blob: png, ext: "png", width, height, change: "" };
  let smallest = png.size;
  for (const q of JPEG_QUALITIES) {
    const blob = await encode(canvas, "image/jpeg", q);
    if (blob.size <= maxBytes) return { blob, ext: "jpg", width, height, change: `JPEG quality ${Math.round(q * 100)}, full size` };
    smallest = blob.size;
  }
  const q = JPEG_QUALITIES[JPEG_QUALITIES.length - 1];
  let factor = 1;
  for (let i = 0; i < 12; i++) {
    // File size follows the pixel count, roughly; 0.9 overshoots so few rounds are needed.
    factor *= Math.min(0.9, Math.sqrt(maxBytes / smallest) * 0.95);
    const small = resize(canvas, factor);
    try {
      const blob = await encode(small, "image/jpeg", q);
      if (blob.size <= maxBytes)
        return { blob, ext: "jpg", width: small.width, height: small.height,
                 change: `JPEG quality ${Math.round(q * 100)}, scaled to ${Math.round(factor * 100)}% (${small.width}×${small.height})` };
      smallest = blob.size; // at this factor: the next step is relative to it
    } finally { small.width = 0; small.height = 0; }
  }
  throw new Error("could not get the image under the size limit");
}
