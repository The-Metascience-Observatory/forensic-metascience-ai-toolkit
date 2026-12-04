/** "Show all on this PDF": every finding of one paper drawn on its PDF at
 *  once, one colour per duplication pair, so several findings on one figure
 *  can be told apart (Dan, 2026-12-03, s12931-019-1071-5 IMGDUP-1..4). Pure. */
import { fromAffine } from "./affine.ts";
import type { FlipDirection } from "./flipArrow.ts";
import { rotatedMatchB, type ImagePdfBox } from "./imagePdfBoxes.ts";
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

/** Turns smaller than this get no arrow: the boxes already read as upright. */
export const MIN_ROTATION_DEG = 5;

/** The orientation arrow for one side of a ROTATED, unreflected pair, in the
 *  flip arrows' vocabulary (`flipArrow`: along the box's own x axis, 1, or
 *  y axis, 2, signed). A points along its x axis; B points where A's x axis
 *  lands in B, so a half-turn reads as two opposite arrows (Dan, 2026-12-03).
 *  A reflected pair keeps its flip arrows (`matchDirection`); a clone, whose
 *  region corners have no fixed order, gets none. `sizeB` decides, as in
 *  `imagePdfBoxes`, whether B is drawn as A's box carried through the turn
 *  (its corners then already follow A's axes, so B also points along x). */
export function rotationDirection(item: Item, side: number, sizeB: [number, number] | null): FlipDirection | undefined {
  if (item.detector_kind === "intra_panel_clone" || (side !== 0 && side !== 1)) return undefined;
  const ms = (item.measurements ?? {}) as Record<string, unknown>;
  if (ms.flip === true) return undefined;
  const m = fromAffine(ms.affine);
  const deg = typeof ms.rotation_deg === "number" && Number.isFinite(ms.rotation_deg) ? ms.rotation_deg : null;
  const [x, y] = m ? [m[0], m[1]] : deg !== null ? [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)] : [1, 0];
  if (Math.hypot(x, y) < 1e-8) return undefined;
  if (Math.abs((Math.atan2(y, x) * 180) / Math.PI) < MIN_ROTATION_DEG) return undefined;
  if (side === 0) return 1;
  if (sizeB && rotatedMatchB(ms, sizeB)) return 1;
  return Math.abs(x) >= Math.abs(y) ? (x >= 0 ? 1 : -1) : y >= 0 ? 2 : -2;
}

/** `boxes` (one finding's, from `imagePdfBoxes`) with rotation arrows added
 *  where no flip arrow is drawn. The side is read from the tid (`:a:` / `:b:`). */
export function withRotationArrows(item: Item, boxes: ImagePdfBox[], sizes: ([number, number] | null)[]): ImagePdfBox[] {
  return boxes.map(box => {
    if (box.flipDirection) return box;
    const side = /:b:\d+$/.test(box.tid) ? 1 : 0;
    const direction = rotationDirection(item, side, sizes[1] ?? null);
    return direction ? { ...box, flipDirection: direction } : box;
  });
}
