import { describe, expect, it } from "vitest";
import { findingNumber, naturalSort, PAIR_COLORS, paperPdfBoxes } from "../lib/paperPdfBoxes.ts";

const box = (id, side, extra = {}) => ({
  page: 3, tid: `${id}:${side}:0`, paperDir: "d", documentPath: "p.pdf",
  points: [[0, 0], [1, 0], [1, 1], [0, 1]], color: "#00FFDD", ...extra,
});

describe("show all on this PDF", () => {
  it("numbers findings by the last digits of their id, in natural order", () => {
    expect(findingNumber("within:10.1186--s12931-019-1071-5:IMGDUP-12")).toBe("12");
    expect(naturalSort(["x:IMGDUP-10", "x:IMGDUP-2", "x:IMGDUP-1"])).toEqual(["x:IMGDUP-1", "x:IMGDUP-2", "x:IMGDUP-10"]);
  });

  it("gives each pair one colour and labels its sides with the finding number", () => {
    const a = "within:d:IMGDUP-2", b = "within:d:IMGDUP-10";
    const out = paperPdfBoxes(new Map([[b, [box(b, "a"), box(b, "b")]], [a, [box(a, "a"), box(a, "b")]]]));
    expect(out.map(x => [x.regionLabel, x.color])).toEqual([
      ["2A", PAIR_COLORS[0]], ["2B", PAIR_COLORS[0]],
      ["10A", PAIR_COLORS[1]], ["10B", PAIR_COLORS[1]],
    ]);
  });

  it("keeps a clone's own region letters", () => {
    const c = "within:d:IMGDUP-3";
    const out = paperPdfBoxes(new Map([[c, [box(c, "a", { regionLabel: "A" }), box(c, "a", { regionLabel: "B" })]]]));
    expect(out.map(x => x.regionLabel)).toEqual(["3A", "3B"]);
  });
});
