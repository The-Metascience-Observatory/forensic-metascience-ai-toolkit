import { pngSize } from "./websiteFinding.ts";

/** A website image's kind and size, read from its bytes: PNG, or GIF kept as
 *  a GIF so an animation (two panels blinking back and forth) still plays on
 *  the website (Dan, 2026-12-04). Null for anything else. */
export function websiteImageInfo(bytes: Uint8Array): { ext: "png" | "gif"; width: number; height: number } | null {
  const png = pngSize(bytes);
  if (png) return { ext: "png", ...png };
  const gif = gifSize(bytes);
  return gif ? { ext: "gif", ...gif } : null;
}

/** Width and height from a GIF's logical screen descriptor; null when it is not a GIF. */
export function gifSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 10) return null;
  const sig = String.fromCharCode(...bytes.slice(0, 6));
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  const width = bytes[6] | (bytes[7] << 8), height = bytes[8] | (bytes[9] << 8);
  return width && height ? { width, height } : null;
}
