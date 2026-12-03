/** "Show all on this PDF": every finding of one paper drawn on its PDF at
 *  once, one colour per duplication pair, each box labelled with the
 *  finding's number and side ("2A", "2B"), so several findings on one figure
 *  can be told apart (Dan, 2026-12-03, s12931-019-1071-5 IMGDUP-1..4). Pure. */
import type { ImagePdfBox } from "./imagePdfBoxes.ts";

/** Bright, mutually distinct on photographs and on white page. */
export const PAIR_COLORS = [
  "#00FFDD", "#FF00FF", "#FFD400", "#FF6A00", "#39FF14",
  "#3D8BFF", "#FF2D55", "#B266FF", "#00C2FF", "#FFFFFF",
] as const;

/** The finding's number: the last run of digits in its id (IMGDUP-12 -> "12"). */
export function findingNumber(id: string): string {
  const m = id.match(/(\d+)(?!.*\d)/);
  return m ? m[1] : id;
}

/** Natural order, as the item bar's "(k/N)" counts (IMGDUP-2 before IMGDUP-10). */
export function naturalSort(ids: string[]): string[] {
  const key = (s: string) => s.split(/(\d+)/).map(t => (/^\d+$/.test(t) ? t.padStart(12, "0") : t)).join("");
  return [...ids].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Recolour and label each finding's boxes. `byFinding` maps a finding id to
 *  its boxes (from `imagePdfBoxes`); colours follow the findings' natural
 *  order, so a pair keeps its colour whichever of its findings is open. */
export function paperPdfBoxes(byFinding: Map<string, ImagePdfBox[]>): ImagePdfBox[] {
  return naturalSort([...byFinding.keys()]).flatMap((id, i) => {
    const color = PAIR_COLORS[i % PAIR_COLORS.length];
    const n = findingNumber(id);
    return (byFinding.get(id) || []).map(box => {
      // tid is `${item.id}:a|b:k`; a clone's regions carry their own A/B.
      const side = box.regionLabel || (/:b:\d+$/.test(box.tid) ? "B" : "A");
      return { ...box, color, regionLabel: `${n}${side}` };
    });
  });
}
