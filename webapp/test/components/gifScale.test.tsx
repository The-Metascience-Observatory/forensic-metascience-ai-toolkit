// @vitest-environment jsdom
import { expect, test } from "vitest";

import { GIF_LINE_PX, gifScale } from "@/app/project/[project]/images/[item]/Comparator";

test("a small panel's GIF is drawn at the size it is shown, so its outline is not stretched", () => {
  // 300x200 panel in an 900x500 pane: shown 2.5x; drawn at 2.5x, the outline stays GIF_LINE_PX on screen.
  expect(gifScale(300, 200, { W: 900, H: 500 })).toBe(2.5);
  expect(GIF_LINE_PX).toBeLessThan(8);
});

test("the long side never passes 1024 px", () => {
  expect(gifScale(2048, 1000, { W: 4000, H: 4000 })).toBe(0.5);
  expect(gifScale(600, 400, { W: 3000, H: 3000 }) * 600).toBe(1024);
});
