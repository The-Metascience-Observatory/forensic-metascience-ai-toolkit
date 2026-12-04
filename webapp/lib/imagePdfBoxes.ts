import { apply, fromAffine, invert, quadThrough, toOriginalB, type M } from "./affine.ts";
import { matchDirection, type FlipDirection, type Marker } from "./flipArrow.ts";
import { cropToParent, finite, isRect, matchRegions, unmirror } from "./geometry/project.ts";
import type { Box, Crop, Size } from "./geometry/types.ts";
import { isPdfReference, paneDocument } from "./paneDocument.ts";
import type { Item, Panel, Placement } from "./types/images.ts";

export const DUPLICATION_COLORS = ["#00FFDD", "#FFFF00", "#39FF14"] as const;
export type ImagePdfBox = {
  page: number;
  tid: string;
  paperDir: string;
  documentPath: string;
  points: [number, number][];
  color: string;
  regionLabel?: string;
  flipDirection?: FlipDirection;
  /** Orientation markers carried from A (show all on this PDF; `paperPdfBoxes`). */
  markers?: Marker[];
  /** Ordered corners the flip and orientation arrows are placed along, when
   *  `points` is a clipped polygon (a rotated match, `rotatedMatchRegions`). */
  markerFrame?: [number, number][];
};

/** Detector pixels -> parent stream pixels -> unrotated PDF -> displayed PDF.
 * Only exact placements can locate a subregion; a parent/page-only location
 * cannot justify painting a precise match onto the source document.
 */
export function projectImageBox(
  panel: Panel,
  pl: Placement,
  size: [number, number],
  box: number[],
): [number, number][] | null {
  if (!finite(box, 4) || box[2] <= box[0] || box[3] <= box[1]) return null;
  return projectImagePolygon(panel, pl, size, [
    [box[0], box[1]],
    [box[2], box[1]],
    [box[2], box[3]],
    [box[0], box[3]],
  ]);
}

export function projectImagePolygon(
  panel: Panel,
  pl: Placement,
  size: [number, number],
  polygon: number[][],
): [number, number][] | null {
  if (
    !["crop_exact", "stream_exact"].includes(pl.bbox_kind || "") ||
    pl.geometry_gap ||
    !finite(pl.transform, 6) ||
    !finite(pl.parent_size, 2) ||
    !finite(size, 2) ||
    size.some((x) => x <= 0) ||
    pl.parent_size.some((x) => x <= 0) ||
    polygon.length < 3 ||
    polygon.some((p) => !finite(p, 2))
  )
    return null;
  if (pl.bbox_kind === "crop_exact" && !finite(panel.crop_box, 4)) return null;
  const [pw, ph] = pl.parent_size;
  const crop = (panel.crop_box ?? [0, 0, ph, pw]) as Crop; // row/column order
  if (!isRect(crop)) return null;
  const [a, b, c, d, e, f] = pl.transform;
  if (Math.abs(a * d - b * c) < 1e-10) return null;
  const rotation = (((pl.page_rotation || 0) % 360) + 360) % 360;
  if (![0, 90, 180, 270].includes(rotation) || (rotation && !finite(pl.page_size, 2))) return null;
  return polygon.map(([x, y]) => {
    // Panel pixels -> parent figure pixels -> the placement's unit square.
    const [px, py] = cropToParent([x, y], size as Size, crop);
    const u = px / pw,
      v = py / ph;
    const X = a * u + c * v + e,
      Y = b * u + d * v + f;
    const [w, h] = pl.page_size || [0, 0];
    return rotation === 90
      ? [h - Y, X]
      : rotation === 180
        ? [w - X, h - Y]
        : rotation === 270
          ? [Y, w - X]
          : [X, Y];
  });
}

/** Rotations closer than this to a right angle keep B's measured rectangle. */
const ROTATED_DEG = 1;

type Pt = [number, number];

/** Convex polygon clipped to the box [x0, y0, x1, y1] (Sutherland-Hodgman). */
function clipToBox(poly: Pt[], [x0, y0, x1, y1]: Box): Pt[] {
  let out = poly;
  for (const [axis, value, keep] of [[0, x0, 1], [0, x1, -1], [1, y0, 1], [1, y1, -1]] as const) {
    const next: Pt[] = [];
    out.forEach((p, i) => {
      const q = out[(i + 1) % out.length];
      const pin = (p[axis] - value) * keep >= -1e-9, qin = (q[axis] - value) * keep >= -1e-9;
      if (pin) next.push(p);
      if (pin !== qin) {
        const t = (value - p[axis]) / (q[axis] - p[axis]);
        next.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
      }
    });
    out = next;
    if (!out.length) break;
  }
  return out;
}

/** The vertical extent [lo, hi] of a convex polygon at x, or null outside it. */
function extentAt(poly: Pt[], x: number): [number, number] | null {
  let lo = Infinity, hi = -Infinity;
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    const [a, b] = p[0] <= q[0] ? [p, q] : [q, p];
    if (x < a[0] - 1e-9 || x > b[0] + 1e-9) return;
    const y = b[0] - a[0] < 1e-12 ? null : a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
    for (const v of y === null ? [a[1], b[1]] : [y]) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  });
  return lo <= hi ? [lo, hi] : null;
}

/** The largest part of box A, as an upright box in A's frame, whose image
 *  through `toB` lies inside B's panel [0, w] x [0, h]: A's box itself when it
 *  fits. Trimming only the side that runs off keeps the rectangle's length
 *  where there is room; shrinking it about its centre cut pnasnexus pgae457
 *  IMGDUP-12's to 68% (2026-11-30). A grid search over the left and right
 *  edges; for a convex region the top and bottom then follow exactly. */
export function largestBoxInside(a: Box, toB: M, [w, h]: [number, number], steps = 64): Box | null {
  const inv = invert(toB);
  if (!inv) return null;
  const frame: Pt[] = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => apply(inv, x, y));
  const region = clipToBox(frame, a);
  if (region.length < 3) return null;
  const xs0 = Math.min(...region.map(p => p[0])), xs1 = Math.max(...region.map(p => p[0]));
  const xs = Array.from({ length: steps + 1 }, (_, i) => xs0 + ((xs1 - xs0) * i) / steps);
  const ext = xs.map(x => extentAt(region, x));
  let best: Box | null = null, area = 0;
  for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
    const ei = ext[i], ej = ext[j];
    if (!ei || !ej) continue;
    const lo = Math.max(ei[0], ej[0]), hi = Math.min(ei[1], ej[1]);
    const s = (xs[j] - xs[i]) * (hi - lo);
    if (hi > lo && s > area) { area = s; best = [xs[i], lo, xs[j], hi]; }
  }
  return best;
}

/** One rotated match's region on each side, in pixels as stored (B
 *  un-mirrored). `a` is the part of A's inlier box that lands on B's panel
 *  through the measured A -> B transform, and `b` is that same polygon carried
 *  to B, so the two outlines mark the same pixels. `frameA` / `frameB` are the
 *  largest upright box inside `a` (`largestBoxInside`) and its image on B: the
 *  ordered corners the flip and orientation arrows are placed along, since a
 *  clipped polygon's corners have no fixed order. */
export type RotatedRegions = { a: Pt[]; b: Pt[]; frameA: Pt[] | null; frameB: Pt[] | null };

/** The regions when the measured A -> B transform is rotated off the axes;
 *  null otherwise. B's own `inlier_box_b` is only the axis-aligned bounds of
 *  its inliers, so it cannot show the turn (Dan, 2026-11-29, ncomms13885
 *  IMGDUP-53, rotation 36°), and A's is the same kind of bounds: on
 *  s13014-020-01662-9 IMGDUP-10 (rotation 27.8°) both spanned their whole
 *  panels while the panels share 72% of A. Drawing A's whole box beside B's
 *  trimmed rectangle marked two different regions, and the rectangle covered
 *  31% of A (2026-12-04), so both sides now draw the overlap itself. */
export function rotatedMatchRegions(ms: Record<string, unknown>, sizeB: [number, number]): RotatedRegions | null {
  const m = fromAffine(ms.affine);
  const a = ms.inlier_box_a;
  if (!m || !finite(a, 4) || !finite(sizeB, 2) || sizeB.some((v) => v <= 0)) return null;
  const toB = toOriginalB(m, ms.flip === true, sizeB[0]);
  const deg = Math.abs((Math.atan2(m[1], m[0]) * 180) / Math.PI) % 90;
  if (Math.min(deg, 90 - deg) < ROTATED_DEG) return null;
  const inv = invert(toB);
  if (!inv) return null;
  const [w, h] = sizeB;
  const frame: Pt[] = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => apply(inv, x, y));
  const polygon = clipToBox(frame, a as Box).filter((p, i, all) => {
    const q = all[(i + 1) % all.length];
    return all.length < 2 || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6;
  });
  if (polygon.length < 3) return null;
  const fit = largestBoxInside(a as Box, toB, sizeB);
  return {
    a: polygon,
    b: polygon.map(([x, y]) => apply(toB, x, y)),
    frameA: fit ? quadThrough(fit, [1, 0, 0, 1, 0, 0]) : null,
    frameB: fit ? quadThrough(fit, toB) : null,
  };
}

/** B's outline of a rotated match (`rotatedMatchRegions`), or null. */
export function rotatedMatchB(ms: Record<string, unknown>, sizeB: [number, number]): [number, number][] | null {
  return rotatedMatchRegions(ms, sizeB)?.b ?? null;
}

/** Detector kinds whose match IS the whole panel: the same image placed twice
 *  (identical stream, same xref, or a near-identical perceptual hash). They
 *  carry no inlier box, so without this the summary figure drew nothing for
 *  them (Dan, 2026-10-22, Lab Invest 2019 Fig 5 C vs E). */
export const WHOLE_IMAGE_KINDS: ReadonlySet<string> = new Set([
  "near_duplicate_phash",
  "identical_stream",
  "same_xref_reused",
]);

/** `printed`: the measurements as printed (`affine.toPrinted`), used only to
 * decide the reflection arrows -- the boxes are projected from the STORED
 * measurements, which is what the placement matrix maps onto the page. */
export function imagePdfBoxes(
  item: Item,
  sizes: ([number, number] | null)[],
  printed?: Record<string, unknown>,
): ImagePdfBox[] {
  const result: ImagePdfBox[] = [];
  const ms = item.measurements ?? {};
  const reflected = !printed || printed.flip === true;
  const clone = item.detector_kind === "intra_panel_clone";
  item.panels.forEach((panel, side) => {
    const size = sizes[side];
    if (!size || (clone && side > 0)) return;
    const localized = side === 0 ? ms.inlier_box_a : ms.inlier_box_b;
    // A whole-image duplication has no measured region: its box is the whole
    // panel (its own crop of the figure, not the entire figure), on BOTH sides.
    const wholePanel =
      !clone && !finite(localized, 4) && WHOLE_IMAGE_KINDS.has(item.detector_kind ?? "");
    const regions = wholePanel
      ? [{ bbox: [0, 0, size[0], size[1]], polygon: undefined }]
      : matchRegions(ms, side, clone);
    for (const [regionIndex, record] of regions.entries()) {
      const region = record.bbox;
      if (!finite(region, 4)) continue;
      // The detector's B coordinates are mirrored when flip is true.
      const box = unmirror(region as Box, side, size, ms.flip === true, clone);
      panel.placements.forEach((pl, k) => {
        // Retained media paths replace the source filename; match by the
        // stable document ID before using that archived path.
        const paper = (item.papers || [item.paper]).find((p) => p?.dir === panel.paper_dir);
        const document = paneDocument(panel, paper);
        const sameDocument = pl.document_id && pl.document_id === panel.document?.id;
        const documentPath =
          sameDocument && document.kind === "pdf"
            ? document.path
            : pl.document_path || panel.document?.path;
        if (!isPdfReference(documentPath) || !Number.isInteger(pl.page) || pl.page < 1) return;
        // A rotated match draws the overlap on BOTH sides, so A and B mark
        // the same pixels (`rotatedMatchRegions`).
        const sizeB = sizes[1];
        const turned = !clone && !wholePanel && sizeB ? rotatedMatchRegions(ms, sizeB) : null;
        const turnedSide = turned ? (side === 0 ? turned.a : turned.b) : null;
        const turnedFrame = turned ? (side === 0 ? turned.frameA : turned.frameB) : null;
        const points =
          clone && Array.isArray(record.polygon)
            ? projectImagePolygon(panel, pl, size, record.polygon)
            : turnedSide
              ? projectImagePolygon(panel, pl, size, turnedSide)
              : projectImageBox(panel, pl, size, box);
        const markerFrame = turnedFrame ? projectImagePolygon(panel, pl, size, turnedFrame) : null;
        if (points)
          result.push({
            page: pl.page,
            tid: `${item.id}:${side === 0 ? "a" : "b"}:${k}`,
            paperDir: panel.paper_dir,
            documentPath,
            points,
            ...(markerFrame ? { markerFrame } : {}),
            flipDirection: reflected
              ? matchDirection(ms, clone ? regionIndex : side, clone)
              : undefined,
            regionLabel: clone ? (regionIndex === 0 ? "A" : "B") : undefined,
            color: DUPLICATION_COLORS[clone ? regionIndex % DUPLICATION_COLORS.length : 0],
          });
      });
    }
  });
  return result;
}
