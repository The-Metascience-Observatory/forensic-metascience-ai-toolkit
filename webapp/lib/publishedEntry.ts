/** A published website entry read back into the "add to website" form, so an
 *  edit starts from what is on the website instead of an empty form (Dan,
 *  2026-12-04). Pure: reads one paper file of the site snapshot
 *  (`data/forensic_findings/papers/<id>.json`). */

/** The image the publisher gives every reviewer-added picture; the summary
 *  figure has its own ("Annotated Figure 5 with ..."). */
export const EXTRA_ALT = "Image added by the reviewer.";

/** Where the publisher stores finding images; only these are fetched back. */
export const IMAGE_URL = /^https:\/\/img\.metascienceobservatory\.org\/img\/[0-9a-f]{16,64}\.(png|gif)$/;

/** The website's page id for a DOI, as the publisher names it
 *  (`publication.paper_id`): lowercased, `/` as `--`, anything else odd as `_`. */
export function pageIdForDoi(doi: string): string {
  const d = doi.trim().toLowerCase().replace(/^(https?:\/\/)?(dx\.)?doi\.org\//, "").replace(/^doi:\s*/, "");
  return d.replace(/\//g, "--").replace(/[^a-z0-9._()-]/g, "_");
}

/** A paper page id (`10.1186--s13014-020-01662-9`). */
export const PAGE_ID = /^[\w.()-]{3,200}$/;

export type PublishedImage = { src: string; width: number; height: number; alt: string; caption: string };
export type PublishedBlock = { kind: "text"; text: string } | { kind: "image"; index: number };
export type PublishedEntry = {
  id: string; project: string; pubpeerUrl: string; submitted: string; displayFrom: string;
  /** The day a person reviewed it (the copy-paste form's "reviewed on"). */
  reviewed: string;
  /** Who wrote the finding's text ("Written by" on the card); "" when not recorded. */
  writtenBy: string;
  /** The PubPeer comment (the page's one line). */
  comment: string;
  /** The write-up in order, images by index into `images`. */
  blocks: PublishedBlock[];
  images: PublishedImage[];
  /** Which image is the summary figure. */
  figure: number;
};

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The entry of `projects` (the website's image cards) on this paper page,
 *  else its first; null when the page has no entry with images. */
export function entryForEdit(page: Json, projects: string[] = []): PublishedEntry | null {
  const entries = Array.isArray(page.entries) ? page.entries as Json[] : [];
  const entry = entries.find((e) => projects.includes(str(e.project))) ?? entries[0];
  if (!entry) return null;
  const findings = Array.isArray(entry.findings) ? entry.findings as Json[] : [];
  const raw = findings.flatMap((f) => (Array.isArray(f.images) ? f.images as Json[] : []));
  const images: PublishedImage[] = raw.map((im) => ({
    src: str(im.src), width: Number(im.width) || 0, height: Number(im.height) || 0,
    alt: str(im.alt), caption: str(im.caption),
  })).filter((im) => IMAGE_URL.test(im.src));
  if (!images.length || images.length !== raw.length) return null;
  const figure = Math.max(0, images.findIndex((im) => im.alt && im.alt !== EXTRA_ALT));

  // The write-up: text with `[[image N]]` lines; images it never places go at the end.
  const blocks: PublishedBlock[] = [];
  const placed = new Set<number>();
  const md = str(entry.summary_md).replace(/\r\n?/g, "\n");
  for (const part of md.split(/^\[\[image (\d+)\]\]$/m).map((p, i) => ({ p, marker: i % 2 === 1 }))) {
    if (part.marker) {
      const n = Number(part.p) - 1;
      if (n >= 0 && n < images.length && !placed.has(n)) { placed.add(n); blocks.push({ kind: "image", index: n }); }
    } else if (part.p.trim()) blocks.push({ kind: "text", text: part.p.trim() });
  }
  images.forEach((_, n) => { if (!placed.has(n)) blocks.push({ kind: "image", index: n }); });

  const timeline = Array.isArray(page.timeline) ? page.timeline as Json[] : [];
  const posts = timeline.filter((t) => t.kind === "pubpeer_submitted");
  const post = posts.find((t) => str(t.url)) ?? posts[0];
  const reviews = timeline.filter((t) => t.kind === "human_reviewed");
  const review = reviews.find((t) => str(t.project) === str(entry.project)) ?? reviews[0];
  return {
    id: str(page.id), project: str(entry.project),
    pubpeerUrl: str(post?.url), submitted: str(post?.date), displayFrom: str(entry.display_from), reviewed: str(review?.date),
    comment: str(entry.one_line), writtenBy: str(entry.written_by), blocks, images, figure,
  };
}
