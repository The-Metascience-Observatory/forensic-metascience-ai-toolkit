import { describe, expect, it } from "vitest";
import { naturalSort, PAIR_COLORS, paperPdfBoxes } from "../lib/paperPdfBoxes.ts";

const box = (id, side, extra = {}) => ({
  page: 3, tid: `${id}:${side}:0`, paperDir: "d", documentPath: "p.pdf",
  points: [[0, 0], [1, 0], [1, 1], [0, 1]], color: "#00FFDD", ...extra,
});

describe("show all on this PDF", () => {
  it("orders findings naturally", () => {
    expect(naturalSort(["x:IMGDUP-10", "x:IMGDUP-2", "x:IMGDUP-1"])).toEqual(["x:IMGDUP-1", "x:IMGDUP-2", "x:IMGDUP-10"]);
  });

  it("gives each pair one colour and draws no lettering", () => {
    const a = "within:d:IMGDUP-2", b = "within:d:IMGDUP-10";
    const out = paperPdfBoxes(new Map([[b, [box(b, "a"), box(b, "b")]], [a, [box(a, "a", { regionLabel: "A" }), box(a, "b")]]]));
    expect(out.map(x => [x.tid, x.color, x.regionLabel])).toEqual([
      [`${a}:a:0`, PAIR_COLORS[0], undefined], [`${a}:b:0`, PAIR_COLORS[0], undefined],
      [`${b}:a:0`, PAIR_COLORS[1], undefined], [`${b}:b:0`, PAIR_COLORS[1], undefined],
    ]);
  });
});
