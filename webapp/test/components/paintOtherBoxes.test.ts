// @vitest-environment jsdom
import { expect, test } from "vitest";

import { paintFindings } from "@/app/components/pdf/paintHits";
import type { PageSlot } from "@/app/components/pdf/textLayer";

const slot = () => ({ overlay: document.createElement("div"), search: document.createElement("div"),
                      vw: 1200, vh: 1600, unscaledW: 600, unscaledH: 800 }) as unknown as PageSlot;

test("other findings' boxes are drawn at page scale, tagged, and one box per shared plot", () => {
  const slots = [slot(), slot()];
  paintFindings(slots, {
    locator: { page: 1, confidence: "bbox", boxes: [{ page: 1, x0: 10, y0: 10, x1: 20, y1: 20 }] }, label: "F1",
    imageBoxes: [],
    otherBoxes: [
      { page: 2, x0: 100, y0: 50, x1: 300, y1: 250, label: "F2" },
      { page: 2, x0: 100, y0: 50, x1: 300, y1: 250, label: "F5" },
      { page: 1, x0: 40, y0: 40, x1: 60, y1: 60, label: "F3" },
    ],
  });
  const others = (n: number) => [...slots[n].overlay.querySelectorAll<HTMLElement>(".pdf-finding-other")];
  expect(others(1).map((e) => e.dataset.otherFinding)).toEqual(["F2 · F5"]);
  expect(others(1)[0].style.left).toBe("200px");   // 100 pt at 2 px/pt
  expect(others(1)[0].style.width).toBe("400px");
  expect(others(1)[0].querySelector(".pdf-finding-tag")?.textContent).toBe("F2 · F5");
  expect(others(0).map((e) => e.dataset.otherFinding)).toEqual(["F3"]);
  // The open finding's own box is still drawn, and is not one of the others.
  expect(slots[0].overlay.querySelectorAll(".pdf-finding:not(.pdf-finding-other)").length).toBe(1);
});
