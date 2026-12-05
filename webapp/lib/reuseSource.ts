/** The EARLIER paper of a data-reuse finding (producer `reuse_track`), drawn in
 *  a second PDF pane beside this paper's PDF.
 *
 *  rngdetect's exporter files, per finding: `inputs.source_pdf` (the earlier
 *  PDF, relative to this paper's folder: `reuse_source/<PMCID>.pdf`) and
 *  `computed.source_boxes` (every shared sequence's page and box on it, PDF
 *  points with a top-left origin, the same frame as this paper's anchors).
 *  Kept DOM-free, like `sourceView.ts`. */

import type { Issue } from "@/lib/types/review";

type PdfBox = { page?: number; x0: number; y0: number; x1: number; y1: number };
/** Structurally the PDF pane's `PdfLocator` (lib/ must not import app/). */
export type ReuseLocator = {
  page?: number | null;
  targets: { id: string; kind: string; confidence?: string; page?: number | null; boxes?: PdfBox[] }[];
};

export type ReuseSource = {
  /** Paper-relative path of the earlier PDF. */
  pdf: string;
  title: string;
  pmcid: string;
  /** The PMC record's journal citation, its trailing "doi: ..." removed (the DOI is a link). */
  citation: string;
  authors: string[];
  doi: string;
  /** THIS paper's PMCID (the scan works over PMC), for its own caption. */
  paperPmcid: string;
  /** THIS paper's authors from its XML, in the same style as `authors`. */
  paperAuthors: string[];
  locator: ReuseLocator;
  /** The target to scroll to first: the page with the most shared values. */
  focusId: string | null;
};

type Box = { page?: unknown; bbox?: unknown };

function isBbox(b: unknown): b is [number, number, number, number] {
  return Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === "number" && Number.isFinite(v));
}

export function reuseSource(issue: Issue | null | undefined): ReuseSource | null {
  if (!issue || issue.producer !== "reuse_track") return null;
  const inputs = (issue.inputs ?? {}) as Record<string, unknown>;
  const computed = (issue.computed ?? {}) as Record<string, unknown>;
  const pdf = typeof inputs.source_pdf === "string" ? inputs.source_pdf : "";
  if (!pdf) return null;
  // One target per page, so the pane draws one tag per page and the jump
  // lands on the busiest page.
  const byPage = new Map<number, { x0: number; y0: number; x1: number; y1: number; page: number }[]>();
  for (const b of (Array.isArray(computed.source_boxes) ? computed.source_boxes : []) as Box[]) {
    const page = typeof b.page === "number" ? b.page : NaN;
    if (!(page >= 1) || !isBbox(b.bbox)) continue;
    const [x0, y0, x1, y1] = b.bbox;
    const list = byPage.get(page) ?? [];
    list.push({ page, x0: x0 - 2, y0: y0 - 2, x1: x1 + 2, y1: y1 + 2 });
    byPage.set(page, list);
  }
  const pages = [...byPage.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  const targets = pages.map(([page, boxes]) => ({
    id: `reuse_source_p${page}`, kind: "pdf_bbox", confidence: "bbox", page, boxes,
  }));
  return {
    pdf,
    title: typeof inputs.source_title === "string" ? inputs.source_title : "",
    pmcid: typeof inputs.source_pmcid === "string" ? inputs.source_pmcid.split(".")[0] : "",
    citation: typeof inputs.source_citation === "string"
      ? inputs.source_citation.replace(/\s*doi:\s*\S+\s*$/i, "").trim() : "",
    authors: Array.isArray(inputs.source_authors)
      ? inputs.source_authors.filter((a): a is string => typeof a === "string") : [],
    doi: typeof inputs.source_doi === "string" ? inputs.source_doi : "",
    paperPmcid: typeof inputs.paper_pmcid === "string" ? inputs.paper_pmcid : "",
    paperAuthors: Array.isArray(inputs.paper_authors)
      ? inputs.paper_authors.filter((a): a is string => typeof a === "string") : [],
    locator: { page: pages[0]?.[0] ?? null, targets },
    focusId: targets[0]?.id ?? null,
  };
}

/** "A, B, C, et al." for a reference line. */
export function authorLine(names: string[], max = 3): string {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  if (!clean.length) return "";
  return clean.length > max ? `${clean.slice(0, max).join(", ")}, et al.` : clean.join(", ");
}
