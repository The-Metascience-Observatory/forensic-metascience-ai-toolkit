import { test } from "vitest";
import assert from 'node:assert/strict';
import { imagePdfBoxes, projectImageBox } from '../lib/imagePdfBoxes.ts';

test("imagePdfBoxes", async () => {
  const placement = {page:2, document_path:'supplement.pdf', bbox_kind:'crop_exact',
    parent_size:[1000,500], transform:[400,0,0,200,50,70], page_size:[600,800], page_rotation:0};
  const panel = {paper_dir:'paper',crop_box:[100,200,300,600],placements:[placement]};
  // A resized 200x100 crop covers parent x=200..600, y=100..300.
  // Its central half lands at PDF x=170..250, y=130..170.
  assert.deepEqual(projectImageBox(panel,placement,[200,100],[50,25,150,75]),
    [[170,130],[250,130],[250,170],[170,170]]);
  assert.deepEqual(projectImageBox(panel,{...placement,page_rotation:90},[200,100],[50,25,150,75]),
    [[670,170],[670,250],[630,250],[630,170]]);
  // A rotated stream retains its quadrilateral instead of an enclosing rectangle.
  assert.deepEqual(projectImageBox({...panel,crop_box:null},{...placement,bbox_kind:'stream_exact',transform:[0,400,-200,0,250,70]},[1000,500],[0,0,500,250]),
    [[250,70],[250,270],[150,270],[150,70]]);
  for(const bad of [{bbox_kind:'parent_approximate'},{transform:undefined},{geometry_gap:'missing stream'}, {parent_size:[0,500]}]) {
    assert.equal(projectImageBox(panel,{...placement,...bad},[200,100],[50,25,150,75]),null);
  }
  const item={id:'pair',panels:[panel,panel],measurements:{inlier_box_a:[0,0,50,50],inlier_box_b:[0,0,50,50],flip:true}};
  const boxes=imagePdfBoxes(item,[[200,100],[200,100]]);
  assert.equal(boxes.length,2);
  assert.equal(boxes[0].color,boxes[1].color);
  assert.equal(boxes[0].documentPath,'supplement.pdf');
  assert.equal(boxes[0].tid,'pair:a:0');
  assert.equal(boxes[1].tid,'pair:b:0');
  assert.equal(boxes[0].points[0][0],130);
  assert.equal(boxes[1].points[0][0],250); // B unmirrored before PDF mapping
  assert.deepEqual(imagePdfBoxes(item,[null,null]),[]);
  for (const measurements of [undefined,null,{}]) {
    assert.deepEqual(imagePdfBoxes({...item,measurements},[[200,100],[200,100]]),[]);
  }
  const clone=imagePdfBoxes({...item,detector_kind:'intra_panel_clone',measurements:{regions:[{bbox:[0,0,50,50]},{bbox:[100,0,150,50]}]}},[[200,100],[200,100]]);
  assert.equal(clone.length,2);
  assert.equal(clone[0].tid,clone[1].tid);
  assert.deepEqual(clone.map(box=>box.regionLabel),['A','B']);
  console.log('PDF duplication geometry: crops, resize, mirror, rotation, clone and missing geometry passed');
  const archivedPanel={...panel,document:{id:'source-id',path:'__runs/run/pdf'},
    placements:[{...placement,document_id:'source-id'}]};
  assert.equal(imagePdfBoxes({...item,panels:[archivedPanel]},[[200,100]])[0].documentPath,'__runs/run/pdf');
  const differentDocument={...archivedPanel,placements:[{...placement,document_id:'different-id'}]};
  assert.equal(imagePdfBoxes({...item,panels:[differentDocument]},[[200,100]])[0].documentPath,'supplement.pdf');

  assert.equal(projectImageBox({...panel,crop_box:null},placement,[200,100],[50,25,150,75]),null);

  const polygonClone = imagePdfBoxes({...item, panels: [panel], detector_kind:'intra_panel_clone',
    measurements:{regions:[{bbox:[0,0,100,50],polygon:[[0,0],[100,0],[50,50]]}]}}, [[200,100]]);
  assert.equal(polygonClone[0].points.length, 3);
  assert.deepEqual(polygonClone[0].points, [[130,110],[210,110],[170,150]]);

  const stalePanel={...panel,document:{id:'main-id',path:'/expired/work/main.pdf',role:'main'},
   placements:[{...placement,document_id:'main-id',document_path:'/expired/work/main.pdf'}]};
  assert.equal(imagePdfBoxes({...item,panels:[stalePanel],papers:[{dir:'paper',pdf:'__runs/exact/main'}]},[[200,100]])[0].documentPath,'__runs/exact/main');
  assert.deepEqual(imagePdfBoxes({...item,panels:[stalePanel],papers:[{dir:'paper',pdf:null}]},[[200,100]]),[]);

  // A whole-image duplication (same image placed twice) has no inlier box: the box
  // is the whole PANEL on both sides, not the whole figure. Panel is 200x100 and
  // covers parent x=200..600, y=100..300 -> PDF x=130..290, y=110..190.
  for (const kind of ['near_duplicate_phash','identical_stream','same_xref_reused']) {
    const whole = imagePdfBoxes({...item, detector_kind: kind, measurements: {}}, [[200,100],[200,100]]);
    assert.equal(whole.length, 2, kind);
    assert.deepEqual(whole[0].points, [[130,110],[290,110],[290,190],[130,190]], kind);
    assert.deepEqual(whole[1].points, whole[0].points, kind);
    assert.deepEqual(whole.map(b => b.tid), ['pair:a:0','pair:b:0'], kind);
    assert.equal(whole[0].color, whole[1].color, kind);
  }
  // A localized kind with no region still draws nothing (no invented box), and a
  // measured region wins over the whole-panel fallback.
  assert.deepEqual(imagePdfBoxes({...item, detector_kind: 'transformed_match', measurements: {}}, [[200,100],[200,100]]), []);
  assert.equal(imagePdfBoxes({...item, detector_kind: 'near_duplicate_phash'}, [[200,100],[200,100]]).length, 2);
  assert.deepEqual(imagePdfBoxes({...item, detector_kind: 'near_duplicate_phash',
    measurements: {inlier_box_a:[0,0,50,50], inlier_box_b:[0,0,50,50]}}, [[200,100],[200,100]])[0].points[0], [130,110]);
  console.log('Whole-image duplication: whole-panel box on both sides, no invented box for localized kinds');
});

test("a rotated match draws the same overlap on A and B", async () => {
  const { largestBoxInside, rotatedMatchB, rotatedMatchRegions } = await import('../lib/imagePdfBoxes.ts');
  // ncomms13885 IMGDUP-53: rotation 36.2°, B's inlier box only its axis-aligned bounds.
  const ms = { affine: [[0.804935, -0.59006, 24.205333], [0.59006, 0.804935, -30.81991]],
    inlier_box_a: [132.4, 14.8, 425.9, 239.8], inlier_box_b: [56.4, 68.3, 342.4, 315.6], flip: false };
  const size = [450, 420];
  const pl = { page: 1, document_path: 'paper.pdf', bbox_kind: 'stream_exact', parent_size: size,
    transform: [450, 0, 0, 420, 0, 0], page_size: [600, 800], page_rotation: 0 };
  const panel = { paper_dir: 'paper', crop_box: null, placements: [pl] };
  const boxes = imagePdfBoxes({ id: 'r', panels: [panel, panel], measurements: ms }, [size, size]);
  const toB = ([x, y]) => [0.804935 * x - 0.59006 * y + 24.205333, 0.59006 * x + 0.804935 * y - 30.81991];
  // A's box lands at (122, 59) (358, 232) (226, 413) (-11, 240): one corner is past B's left
  // edge, so A's box loses that corner on A and B's outline is A's carried through the match.
  const a = boxes[0].points, b = boxes[1].points;
  assert.equal(a.length, 5);
  assert.equal(b.length, a.length);
  a.forEach((p, i) => toB(p).forEach((v, k) => assert.ok(Math.abs(v - b[i][k]) < 1e-6, 'B is A carried')));
  assert.ok(a.every(([x, y]) => x >= 132.4 - 1e-6 && x <= 425.9 + 1e-6 && y >= 14.8 - 1e-6 && y <= 239.8 + 1e-6));
  assert.ok(b.every(([x, y]) => x >= -1e-6 && x <= 450 && y >= 0 && y <= 420));
  const turn = (p, q) => Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
  assert.ok(Math.abs(turn(b[0], b[1]) - turn(a[0], a[1]) - 36.2) < 0.1, 'B is turned 36.2°');
  // The arrows' frame is the largest upright box inside A's outline, on both sides.
  assert.equal(boxes[0].markerFrame.length, 4);
  boxes[0].markerFrame.forEach((p, i) => toB(p).forEach((v, k) => assert.ok(Math.abs(v - boxes[1].markerFrame[i][k]) < 1e-6)));
  // Near a right angle, and with no affine, both sides keep their measured rectangles.
  assert.equal(rotatedMatchB({ ...ms, affine: [[1, 0.005, 0], [-0.005, 1, 0]] }, size), null);
  assert.equal(rotatedMatchB({ ...ms, affine: [[0.01, -1, 400], [1, 0.01, 0]] }, size), null);
  assert.equal(rotatedMatchB({ ...ms, affine: undefined }, size), null);
  // A box entirely off B has no overlap to draw.
  assert.equal(rotatedMatchRegions({ ...ms, inlier_box_a: [1000, 1000, 1100, 1100] }, size), null);
  assert.deepEqual(largestBoxInside([2, 2, 8, 6], [1, 0, 0, 1, 0, 0], [20, 10]), [2, 2, 8, 6]);
  assert.equal(largestBoxInside([30, 30, 40, 40], [1, 0, 0, 1, 0, 0], [20, 10]), null);
});

test("a rotated match whose boxes span both panels outlines the overlap, not the panels", async () => {
  const { rotatedMatchRegions } = await import('../lib/imagePdfBoxes.ts');
  // s13014-020-01662-9 IMGDUP-10 (2026-12-04): rotation 27.8°, both inlier boxes span their
  // whole panels (454x236, 455x233). A's whole box beside a trimmed B rectangle marked two
  // different regions, and the rectangle covered 31% of A; the panels share 72% of A.
  const r = rotatedMatchRegions({ affine: [[0.884357, -0.466509, 87.077465], [0.466509, 0.884357, -56.851436]],
    inlier_box_a: [6.8, 3.6, 431.9, 233.1], inlier_box_b: [5.6, 5, 448.4, 226.6], flip: false }, [455, 233]);
  const area = (q) => Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % q.length]; return s + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
  assert.ok(Math.abs(area(r.a) / (454 * 236) - 0.72) < 0.01, 'the overlap, 72% of A');
  assert.ok(Math.abs(area(r.b) / area(r.a) - 1) < 0.001, 'B outlines the same area (scale 1.000)');
  assert.ok(r.b.every(([x, y]) => x >= -1e-6 && x <= 455 + 1e-6 && y >= -1e-6 && y <= 233 + 1e-6), 'B stays on its panel');
  // pnasnexus pgae457 IMGDUP-12 (2026-11-30): A's box runs off B's 318x215 panel; the outline
  // keeps the box's full length and loses only the overrun.
  const q = rotatedMatchRegions({ affine: [[0.899865, 0.160582, 40.227215], [-0.160582, 0.899865, 150.464399]],
    inlier_box_a: [13.7, 6.4, 286.4, 96.2], flip: false }, [318, 215]);
  const xs = q.a.map(p => p[0]);
  assert.ok(Math.min(...xs) <= 13.7 + 1e-6 && Math.max(...xs) >= 286.4 - 1e-6, 'full length kept');
  assert.ok(q.b.every(([x, y]) => x >= -1e-6 && x <= 318 && y >= -1e-6 && y <= 215.001));
});
