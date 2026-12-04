import { describe, expect, it } from "vitest";
import { naturalSort, PAIR_COLORS, paperPdfBoxes, orientationMarkers, withOrientationMarkers, nearHalfTurn } from "../lib/paperPdfBoxes.ts";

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

describe("orientation markers under show all", () => {
  const pair = (measurements, kind = "orb_ransac") => ({ id: "within:d:IMGDUP-1", detector_kind: kind, measurements });
  const turn = (deg, e = 0, f = 0) => {
    const r = (deg * Math.PI) / 180;
    return [[Math.cos(r), -Math.sin(r), e], [Math.sin(r), Math.cos(r), f]];
  };
  const round = ms => ms.map(({ at, dir }) => ({ at: at.map(v => Math.round(v * 100) / 100), dir: dir.map(v => v + 0) }));
  const A1 = [{ at: [0.25, 0], dir: [1, 0] }];
  const A2 = [{ at: [0.25, 0], dir: [1, 0] }, { at: [0.75, 1], dir: [1, 0] }];

  it("a half-turn carries A's top-left arrow to B's bottom right, pointing left", () => {
    const it = pair({ affine: turn(180) });
    expect(orientationMarkers(it, 0, [100, 100])).toEqual(A1);
    expect(round(orientationMarkers(it, 1, [100, 100]))).toEqual([{ at: [0.75, 1], dir: [-1, 0] }]);
  });

  it("draws arrows only for a turn in [170, 210] degrees", () => {
    expect([169, 170, 180, 210, 211, -170, -150, 0, 90, 30].map(nearHalfTurn))
      .toEqual([false, true, true, true, false, true, true, false, false, false]);
    expect(orientationMarkers(pair({ affine: turn(90) }), 1, [100, 100])).toEqual([]);
    expect(orientationMarkers(pair({ affine: turn(150) }), 0, [100, 100])).toEqual([]);
    expect(orientationMarkers(pair({ affine: turn(195) }), 0, [100, 100])).toEqual(A1);
  });

  it("a plain left-right mirror gets no arrows", () => {
    expect(orientationMarkers(pair({ affine: turn(0), flip: true }), 0, [100, 100])).toEqual([]);
    expect(orientationMarkers(pair({ affine: turn(0), flip: true }), 1, [100, 100])).toEqual([]);
  });

  it("an up-down mirror (mirror plus half-turn) shows arrows on top and bottom, swapped", () => {
    const it = pair({ affine: turn(180), flip: true }); // affine in mirrored-B coordinates
    expect(orientationMarkers(it, 0, [100, 100])).toEqual(A2);
    expect(round(orientationMarkers(it, 1, [100, 100]))).toEqual([{ at: [0.25, 1], dir: [1, 0] }, { at: [0.75, 0], dir: [1, 0] }]);
  });

  it("falls back to rotation_deg when there is no affine", () => {
    expect(round(orientationMarkers(pair({ rotation_deg: 180 }), 1, null))).toEqual([{ at: [0.75, 1], dir: [-1, 0] }]);
  });

  it("draws nothing for an upright match or a clone", () => {
    expect(orientationMarkers(pair({ affine: turn(2) }), 1, [100, 100])).toEqual([]);
    expect(orientationMarkers(pair({}), 1, [100, 100])).toEqual([]);
    expect(orientationMarkers(pair({ affine: turn(180) }, "intra_panel_clone"), 0, [100, 100])).toEqual([]);
  });

  it("B drawn as A's box carried through an off-axis turn takes A's markers", () => {
    const it = pair({ affine: turn(176, 50, 10), inlier_box_a: [10, 10, 40, 40] });
    expect(orientationMarkers(it, 1, [100, 100])).toEqual(A1);
  });

  it("replaces the flip arrow with markers, reading the side from the tid", () => {
    const id = "within:d:IMGDUP-1", it = pair({ affine: turn(180) });
    const out = withOrientationMarkers(it, [box(id, "a"), box(id, "b", { flipDirection: 1 })], [[100, 100], [100, 100]]);
    expect(out.map(b => [b.flipDirection, round(b.markers)])).toEqual([[undefined, A1], [undefined, [{ at: [0.75, 1], dir: [-1, 0] }]]]);
  });
});
