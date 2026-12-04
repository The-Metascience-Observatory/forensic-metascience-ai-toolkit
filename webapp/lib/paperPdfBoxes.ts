/** "Show all on this PDF": every finding of one paper drawn on its PDF at
 *  once, one colour per duplication pair, so several findings on one figure
 *  can be told apart (Dan, 2026-12-03, s12931-019-1071-5 IMGDUP-1..4). Pure. */
import { fromAffine } from "./affine.ts";
import type { Marker } from "./flipArrow.ts";
import { rotatedMatchRegions, type ImagePdfBox } from "./imagePdfBoxes.ts";
import type { Item } from "./types/images.ts";

/** Bright, mutually distinct on photographs and on white page. */
export const PAIR_COLORS = [
  "#00FFDD", "#FF00FF", "#FFD400", "#FF6A00", "#39FF14",
  "#3D8BFF", "#FF2D55", "#B266FF", "#00C2FF", "#FFFFFF",
] as const;

/** Natural order, as the item bar's "(k/N)" counts (IMGDUP-2 before IMGDUP-10). */
export function naturalSort(ids: string[]): string[] {
  const key = (s: string) => s.split(/(\d+)/).map(t => (/^\d+$/.test(t) ? t.padStart(12, "0") : t)).join("");
  return [...ids].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Recolour each finding's boxes, without labels (Dan, 2026-12-03: the
 *  "3B" lettering cluttered the figure; colour alone tells the pairs apart).
 *  `byFinding` maps a finding id to its boxes (from `imagePdfBoxes`); colours
 *  follow the findings' natural order, so a pair keeps its colour whichever
 *  of its findings is open. */
export function paperPdfBoxes(byFinding: Map<string, ImagePdfBox[]>): ImagePdfBox[] {
  return naturalSort([...byFinding.keys()]).flatMap((id, i) => {
    const color = PAIR_COLORS[i % PAIR_COLORS.length];
    return (byFinding.get(id) || []).map(box => ({ ...box, color, regionLabel: undefined }));
  });
}

/** Only a match turned close to a half-turn gets arrows (Dan, 2026-12-03,
 *  ijms20081951 IMGDUP-17): the detector's angle, read in [0, 360), must lie
 *  in [170, 210] degrees. Upright, quarter-turned, slightly tilted and
 *  plain left-right mirrored matches get none. */
export const ARROW_ROTATION_RANGE_DEG: readonly [number, number] = [170, 210];

export function nearHalfTurn(deg: number): boolean {
  const d = ((deg % 360) + 360) % 360;
  return d >= ARROW_ROTATION_RANGE_DEG[0] && d <= ARROW_ROTATION_RANGE_DEG[1];
}

/** A's markers: one arrow near the left of the top edge, pointing right, for
 *  a rotation; for a reflection a second one near the right of the bottom
 *  edge, so a left-right mirror shows arrows on both edges turned round and an
 *  up-down mirror shows them swap edges (Dan, 2026-12-03). */
const ROTATION_MARKERS: Marker[] = [{ at: [0.25, 0], dir: [1, 0] }];
const REFLECTION_MARKERS: Marker[] = [{ at: [0.25, 0], dir: [1, 0] }, { at: [0.75, 1], dir: [1, 0] }];

type Axis = [number, number];
const snap = ([x, y]: Axis): Axis => (Math.abs(x) >= Math.abs(y) ? [x < 0 ? -1 : 1, 0] : [0, y < 0 ? -1 : 1]);

/** The orientation markers of one side of a rotated or reflected pair: A's
 *  (above) on A, and on B the same markers carried through the measured
 *  match, as if painted on A's picture -- a half-turn moves the top-left arrow
 *  to the bottom right, pointing left (Dan, 2026-12-03, s12931-019-1071-5).
 *  B's box is axis-aligned in B's own frame, so the match is snapped to the
 *  nearest right-angle turn or mirror of it; B drawn as A's box carried
 *  through an off-axis turn (`rotatedMatchRegions`, decided by `sizeB` as in
 *  `imagePdfBoxes`) already follows A's axes and takes A's markers as they
 *  are. Clones, whose region corners have no fixed order, and pairs not
 *  turned near 180 degrees (`nearHalfTurn`) get none. */
export function orientationMarkers(item: Item, side: number, sizeB: [number, number] | null): Marker[] {
  if (item.detector_kind === "intra_panel_clone" || (side !== 0 && side !== 1)) return [];
  const ms = (item.measurements ?? {}) as Record<string, unknown>;
  const flip = ms.flip === true;
  const m = fromAffine(ms.affine);
  const deg = typeof ms.rotation_deg === "number" && Number.isFinite(ms.rotation_deg) ? ms.rotation_deg : null;
  const r = deg === null ? 0 : (deg * Math.PI) / 180;
  // Images of A's x and y axes, in B's coordinates as the detector stored them.
  let [xa, ya] = m ? [[m[0], m[1]], [m[2], m[3]]] as Axis[] : [[Math.cos(r), Math.sin(r)], [-Math.sin(r), Math.cos(r)]] as Axis[];
  if (!m && deg === null && !flip) return [];
  if (!nearHalfTurn((Math.atan2(xa[1], xa[0]) * 180) / Math.PI)) return [];
  const base = flip ? REFLECTION_MARKERS : ROTATION_MARKERS;
  if (side === 0 || (sizeB && rotatedMatchRegions(ms, sizeB))) return base;
  // A pair's affine is in MIRRORED-B coordinates when flip is set.
  if (flip) { xa = [-xa[0], xa[1]]; ya = [-ya[0], ya[1]]; }
  const X = snap(xa), Y = snap(ya);
  if (X[0] * Y[0] + X[1] * Y[1] !== 0) return [];
  const map = ([u, v]: Axis): Axis => [X[0] * u + Y[0] * v, X[1] * u + Y[1] * v];
  return base.map(({ at, dir }) => {
    const c = map([at[0] - 0.5, at[1] - 0.5]);
    return { at: [c[0] + 0.5, c[1] + 0.5], dir: map(dir) };
  });
}

/** `boxes` (one finding's, from `imagePdfBoxes`) with its orientation markers
 *  in place of the flip arrow, on the PDF overlay of one finding and under
 *  "show all on this PDF" alike. The side is read from the tid (`:a:` / `:b:`);
 *  a clone keeps its flip arrows. */
export function withOrientationMarkers(item: Item, boxes: ImagePdfBox[], sizes: ([number, number] | null)[]): ImagePdfBox[] {
  if (item.detector_kind === "intra_panel_clone") return boxes;
  return boxes.map(box => {
    const markers = orientationMarkers(item, /:b:\d+$/.test(box.tid) ? 1 : 0, sizes[1] ?? null);
    return { ...box, flipDirection: undefined, markers: markers.length ? markers : undefined };
  });
}
