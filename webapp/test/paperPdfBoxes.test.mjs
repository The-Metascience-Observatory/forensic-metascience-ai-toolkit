import { describe, expect, it } from "vitest";
import { naturalSort, PAIR_COLORS, paperPdfBoxes, rotationDirection, withRotationArrows } from "../lib/paperPdfBoxes.ts";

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

describe("rotation arrows under show all", () => {
  const pair = (measurements, kind = "orb_ransac") => ({ id: "within:d:IMGDUP-1", detector_kind: kind, measurements });
  const turn = deg => {
    const r = (deg * Math.PI) / 180;
    return [[Math.cos(r), -Math.sin(r), 0], [Math.sin(r), Math.cos(r), 0]];
  };

  it("a half-turn gives A and B opposite arrows", () => {
    const it = pair({ affine: turn(180) });
    expect(rotationDirection(it, 0, [100, 100])).toBe(1);
    expect(rotationDirection(it, 1, [100, 100])).toBe(-1);
  });

  it("a quarter-turn points B along its y axis", () => {
    expect(rotationDirection(pair({ affine: turn(90) }), 1, [100, 100])).toBe(2);
    expect(rotationDirection(pair({ affine: turn(-90) }), 1, [100, 100])).toBe(-2);
  });

  it("falls back to rotation_deg when there is no affine", () => {
    expect(rotationDirection(pair({ rotation_deg: 180 }), 1, null)).toBe(-1);
  });

  it("draws nothing for an upright, reflected or clone match", () => {
    expect(rotationDirection(pair({ affine: turn(2) }), 0, [100, 100])).toBeUndefined();
    expect(rotationDirection(pair({ affine: turn(180), flip: true }), 1, [100, 100])).toBeUndefined();
    expect(rotationDirection(pair({ affine: turn(180) }, "intra_panel_clone"), 0, [100, 100])).toBeUndefined();
  });

  it("an off-axis turn drawn as A's carried box points B along x", () => {
    const it = pair({ affine: [[...turn(36)[0].slice(0, 2), 50], [...turn(36)[1].slice(0, 2), 10]], inlier_box_a: [10, 10, 40, 40] });
    expect(rotationDirection(it, 1, [100, 100])).toBe(1);
  });

  it("keeps an existing flip arrow and reads the side from the tid", () => {
    const id = "within:d:IMGDUP-1", it = pair({ affine: turn(180) });
    const out = withRotationArrows(it, [box(id, "a"), box(id, "b"), box(id, "b", { flipDirection: 2 })], [[100, 100], [100, 100]]);
    expect(out.map(b => b.flipDirection)).toEqual([1, -1, 2]);
  });
});
