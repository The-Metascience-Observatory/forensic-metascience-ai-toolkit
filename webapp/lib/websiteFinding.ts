/** The citation of an image finding sent to the Observatory website's findings
 * publisher by "Add to website" (app/api/images/website). */
export type WebsiteCitation = {
  authors: string; title: string; journal: string;
  volume: string | null; issue: string | null; pages: string | null;
  year: number | string | null; url: string;
};
/** Where a paper added to the website is published: `${PUBLISHED_PAGE}/<id>`. */
export const PUBLISHED_PAGE = "https://metascienceobservatory.org/scaling-forensic-metascience/findings/papers";

/** A PubPeer publication link, optionally to one comment (`#12`). Word's
 * meaningless `#null` fragment is dropped.
 * Returns null for anything that is not a pubpeer.com publication page. */
export function normalisePubpeerUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!/^(www\.)?pubpeer\.com$/i.test(url.hostname)) return null;
  const m = url.pathname.match(/^\/publications\/([0-9A-Fa-f]{10,})\/?$/);
  if (!m) return null;
  const hash = url.hash && url.hash !== "#null" ? url.hash : "";
  return `https://pubpeer.com/publications/${m[1].toUpperCase()}${hash}`;
}

/** Width and height from a PNG's IHDR chunk; null when it is not a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || sig.some((b, i) => bytes[i] !== b)) return null;
  if (String.fromCharCode(...bytes.slice(12, 16)) !== "IHDR") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20);
  return width && height ? { width, height } : null;
}

const text = (v: unknown) => v == null || v === "" ? null : String(v).trim() || null;

/** The citation block from `fetch_metadata_from_doi` output, or null when it lacks a title or authors. */
export function citationFrom(meta: Record<string, unknown> | null | undefined, doi: string): WebsiteCitation | null {
  if (!meta) return null;
  const title = text(meta.title), authors = text(meta.authors);
  if (!title || !authors) return null;
  const year = meta.year == null || meta.year === "" ? null : Number.isFinite(Number(meta.year)) ? Number(meta.year) : String(meta.year);
  return { authors, title, journal: text(meta.journal) || "", volume: text(meta.volume), issue: text(meta.issue),
    pages: text(meta.pages), year, url: text(meta.url) || `https://doi.org/${doi}` };
}

/** Today in the reviewer's calendar, as the ISO date the page expects. */
export const isoDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
