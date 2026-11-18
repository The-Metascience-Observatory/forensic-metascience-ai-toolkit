import { test } from "vitest";
import assert from "node:assert/strict";
import { figureRect, figureShotPages, groupShotPages, pdfGraphicRects, MARGIN_PT } from "../lib/vectorFigure.ts";

const PAGE = { width: 600, height: 800 };
const VIEW = { transform: [1, 0, 0, -1, 0, 800], width: 600, height: 800 }; // y down
const OPS = { save: 1, restore: 2, transform: 3, constructPath: 4, stroke: 5, clip: 6, endPath: 7,
  paintFormXObjectBegin: 8, paintFormXObjectEnd: 9, paintImageXObject: 10, paintInlineImageXObject: 11,
  paintImageMaskXObject: 12, eoClip: 13 };

test("the plot grows from the points' box over touching marks, then takes its labels", () => {
  const seed = [[300, 200, 320, 300]];
  const graphics = [
    [295, 190, 296, 310],   // y axis, 4 pt from the points
    [295, 310, 400, 311],   // x axis, touching the y axis
    [395, 311, 396, 314],   // a tick on the x axis: joins through the axis
    [500, 100, 560, 160],   // another figure, far away: stays out
  ];
  const texts = [
    [282, 250, 292, 255],   // tick number beside the y axis
    [272, 220, 279, 280],   // rotated axis title beside the tick numbers (second round)
    [300, 314, 330, 320],   // x tick label
    [300, 322, 330, 328],   // its second line
    [40, 400, 560, 410],    // body text, far below: stays out
  ];
  const r = figureRect(seed, graphics, texts, PAGE);
  assert.deepEqual(r, [272 - MARGIN_PT, 190 - MARGIN_PT, 400 + MARGIN_PT, 328 + MARGIN_PT]);
});

test("text joins in bounded rounds, so body text is not eaten line by line; the result stays on the page", () => {
  // Body text: 9 pt lines 3 pt apart, the first 4 pt under the figure.
  const lines = Array.from({ length: 20 }, (_, i) => [0, 12 + i * 12, 590, 21 + i * 12]);
  const r = figureRect([[10, 2, 20, 8]], [], lines, PAGE);
  assert.equal(r[3], 21 + 3 * 12 + MARGIN_PT, "four rounds take four lines, not twenty");
  assert.equal(r[0], 0); assert.equal(r[1], 0);
});

test("clip paths and page-sized backgrounds are not figure marks", () => {
  const list = {
    fnArray: [OPS.constructPath, OPS.clip, OPS.endPath, OPS.constructPath, OPS.stroke, OPS.constructPath, OPS.stroke],
    argsArray: [[[], [], [10, 10, 50, 50]], null, null,
                [[], [], [100, 700, 120, 720]], null,
                [[], [], [0, 0, 600, 800]], null],
  };
  assert.deepEqual(pdfGraphicRects(list, OPS, VIEW), [[100, 80, 120, 100]]);
});

test("only a detector's own boxes qualify, grouped by page; image findings have their own figure", () => {
  const targets = [
    { kind: "pdf_bbox", method: "producer_bbox", page: 8, boxes: [{ page: 8, x0: 1, y0: 2, x1: 3, y1: 4 }] },
    { kind: "pdf_bbox", method: "producer_bbox", page: 4, boxes: [{ x0: 5, y0: 6, x1: 7, y1: 8 }] },
    { kind: "pdf_text", method: "exact", page: 2, boxes: [{ page: 2, x0: 1, y0: 1, x1: 9, y1: 9 }] },
  ];
  assert.deepEqual(figureShotPages("numeric", targets),
    [{ page: 4, boxes: [[5, 6, 7, 8]] }, { page: 8, boxes: [[1, 2, 3, 4]] }]);
  assert.deepEqual(figureShotPages("image", targets), []);
  assert.deepEqual(figureShotPages("numeric", undefined), []);
});

test("a closed group lists its pages before its findings' boxes are read", () => {
  const loaded = { "a": [{ kind: "pdf_bbox", method: "producer_bbox", page: 9, boxes: [{ x0: 1, y0: 1, x1: 2, y1: 2 }] }] };
  const members = [
    { id: "a", kind: "numeric", tool_source: "component", location_basis: { pages: [9] } },
    { id: "b", kind: "numeric", tool_source: "component", location_basis: { pages: [11, 10] } },
    { id: "c", kind: "numeric", tool_source: "model_judgement", location_basis: { pages: [3] } },  // an analyst's row: no box
    { id: "d", kind: "image", tool_source: "component", location_basis: { pages: [4] } },
  ];
  assert.deepEqual(groupShotPages(members, (id) => loaded[id]), [9, 10, 11]);
});
