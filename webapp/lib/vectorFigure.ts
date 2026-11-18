/** The bounds of a vector-drawn figure around a finding's box on a PDF page.
 *
 *  A seeded-RNG finding names the box of the plotted POINTS (often a strip a
 *  few points wide); the screenshot wants the whole plot: its axes, ticks,
 *  neighbouring panels and labels. The page's own drawing says where that is.
 *  Starting from the finding's box, grow over every painted path or image that
 *  touches the region (within `GAP_PT`), until nothing more joins; then take
 *  in text on the region's edge (tick and axis labels) in a few bounded
 *  rounds, so body text is never swallowed a line at a time.
 *  All rects are [x0, y0, x1, y1] in the displayed-page frame (viewport at
 *  scale 1, y down), the same frame as the review's PDF boxes. */
import { compose } from "./affine.ts";
import type { Matrix, Rect } from "./geometry/types.ts";

/** Painted marks closer than this join the figure. */
export const GAP_PT = 6;
/** Text within this distance of the figure joins it, in up to LABEL_PASSES rounds. */
export const LABEL_PT = 8;
export const LABEL_PASSES = 4;
/** White margin around the result. */
export const MARGIN_PT = 6;

type OpList = { fnArray: number[]; argsArray: unknown[][] };

/** Every painted path and image on the page, in the displayed-page frame.
 *  Clip-only paths are left out (a clip rectangle is often the whole page),
 *  as is anything covering most of the page (backgrounds, frames). */
export function pdfGraphicRects(list: OpList, ops: Record<string, number>,
                                viewport: { transform: number[]; width: number; height: number }): Rect[] {
  let matrix: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [], out: Rect[] = [];
  const vt = viewport.transform as Matrix;
  const transform = (args: unknown) => {
    if (Array.isArray(args) && args.length === 6 && args.every(v => typeof v === "number" && Number.isFinite(v)))
      matrix = compose(matrix, args as Matrix);
  };
  const place = (m: Matrix, [x0, y0, x1, y1]: number[]) => {
    const [a, b, c, d, e, f] = compose(vt, m);
    const xs: number[] = [], ys: number[] = [];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) { xs.push(a * x + c * y + e); ys.push(b * x + d * y + f); }
    const r: Rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (!r.every(Number.isFinite)) return;
    if ((r[2] - r[0]) > 0.9 * viewport.width && (r[3] - r[1]) > 0.5 * viewport.height) return;
    if ((r[3] - r[1]) > 0.9 * viewport.height && (r[2] - r[0]) > 0.5 * viewport.width) return;
    out.push(r);
  };
  const clipping = new Set([ops.clip, ops.eoClip, ops.endPath]);
  list.fnArray.forEach((fn, i) => {
    const args = list.argsArray[i];
    if (fn === ops.save) stack.push([...matrix]);
    else if (fn === ops.restore) matrix = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === ops.transform) transform(args);
    else if (fn === ops.paintFormXObjectBegin) { stack.push([...matrix]); transform(args?.[0]); }
    else if (fn === ops.paintFormXObjectEnd) matrix = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === ops.constructPath) {
      if (clipping.has(list.fnArray[i + 1])) return;
      const minMax = args?.[2];
      if (Array.isArray(minMax) && minMax.length === 4) place(matrix, minMax as number[]);
    } else if (fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject || fn === ops.paintImageMaskXObject)
      place(matrix, [0, 0, 1, 1]);
  });
  return out;
}

/** pdf.js text items as rects in the displayed-page frame. */
export function pdfTextRects(items: { str?: string; transform?: number[]; width?: number; height?: number }[],
                             viewport: { transform: number[] }): Rect[] {
  const vt = viewport.transform as Matrix;
  const out: Rect[] = [];
  for (const it of items) {
    if (!it.str?.trim() || !it.transform) continue;
    const [a, b, c, d, e, f] = compose(vt, it.transform as Matrix);
    // The item's box in its own text space: width along x, font height up.
    const w = (it.width || 0) / Math.max(1e-6, Math.hypot(it.transform[0], it.transform[1]));
    const h = Math.max(1, (it.height || 0) / Math.max(1e-6, Math.hypot(it.transform[2], it.transform[3])));
    const xs: number[] = [], ys: number[] = [];
    for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]]) { xs.push(a * x + c * y + e); ys.push(b * x + d * y + f); }
    const r: Rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (r.every(Number.isFinite)) out.push(r);
  }
  return out;
}

type BoxTarget = { kind: string; method?: string; page?: number | null;
  boxes?: { page?: number; x0: number; y0: number; x1: number; y1: number }[] };

/** The pages a finding can be screenshotted on: a detector's own box on a PDF
 *  page (`producer_bbox`), never a quoted text line, and never an image
 *  finding (those have their summary figure). One entry per page, with every
 *  box the finding marks there. */
export function figureShotPages(kind: string | null | undefined, targets: BoxTarget[] | undefined):
  { page: number; boxes: Rect[] }[] {
  if (kind === "image") return [];
  const byPage = new Map<number, Rect[]>();
  for (const t of targets || []) {
    if (t.kind !== "pdf_bbox" || t.method !== "producer_bbox") continue;
    for (const b of t.boxes || []) {
      const page = b.page ?? t.page;
      if (!page || !(b.x1 > b.x0 && b.y1 > b.y0)) continue;
      byPage.set(page, [...(byPage.get(page) || []), [b.x0, b.y0, b.x1, b.y1]]);
    }
  }
  return [...byPage].sort((a, b) => a[0] - b[0]).map(([page, boxes]) => ({ page, boxes }));
}

/** The pages a closed group's findings can be screenshotted on, before
 *  their details (and boxes) are read: from each row's loaded targets when
 *  it has them, else from the pages the row is listed under, for a
 *  detector's own (component) rows only. */
export function groupShotPages(members: { id: string; kind?: string | null; tool_source?: string;
  location_basis?: { pages?: number[] } | null }[], targetsOf: (id: string) => BoxTarget[] | undefined): number[] {
  const pages = new Set<number>();
  for (const m of members) {
    if (m.kind === "image") continue;
    const t = targetsOf(m.id);
    if (t?.length) for (const { page } of figureShotPages(m.kind, t)) pages.add(page);
    else if (m.tool_source === "component") for (const p of m.location_basis?.pages || []) pages.add(p);
  }
  return [...pages].sort((a, b) => a - b);
}

const near = (a: Rect, b: Rect, gap: number) =>
  a[0] <= b[2] + gap && b[0] <= a[2] + gap && a[1] <= b[3] + gap && b[1] <= a[3] + gap;
const union = (a: Rect, b: Rect): Rect =>
  [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** The figure around `seeds` (one finding's boxes on a page): see the module
 *  comment. Clamped to the page. */
export function figureRect(seeds: Rect[], graphics: Rect[], texts: Rect[], page: { width: number; height: number }): Rect {
  let r: Rect = seeds.reduce(union);
  const left = [...graphics];
  for (let grew = true; grew;) {
    grew = false;
    for (let i = left.length - 1; i >= 0; i--) {
      if (!near(r, left[i], GAP_PT)) continue;
      r = union(r, left[i]); left.splice(i, 1); grew = true;
    }
  }
  // Labels stack (a two-line tick label, a rotated axis title beside its tick
  // numbers), so text joins in a few rounds; a bounded number, so a caption or
  // the body text below is never eaten a line at a time.
  const words = [...texts];
  for (let pass = 0; pass < LABEL_PASSES; pass++) {
    const edge = r;
    let took = false;
    for (let i = words.length - 1; i >= 0; i--) {
      if (!near(edge, words[i], LABEL_PT)) continue;
      r = union(r, words[i]); words.splice(i, 1); took = true;
    }
    if (!took) break;
  }
  return [Math.max(0, r[0] - MARGIN_PT), Math.max(0, r[1] - MARGIN_PT),
          Math.min(page.width, r[2] + MARGIN_PT), Math.min(page.height, r[3] + MARGIN_PT)];
}
