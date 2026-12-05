// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeAll, expect, test } from "vitest";

import { WholeSheet } from "@/app/project/[project]/review/[slug]/WholeSheet";

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
});

const grid = {
  rows: Array.from({ length: 20 }, (_, r) => [`a${r + 1}`, `b${r + 1}`]),
  column_labels: ["A", "B"],
  highlights: [{ r: 2, c: 0, k: "a", g: 0 }, { r: 3, c: 0, k: "a", g: 0 }, { r: 15, c: 1, k: "b", g: 0 },
               { r: 9, c: 1, k: "a", g: 1 }],
};
const layers = [{ g: 0, id: "x", label: "F1", color: 0 }, { g: 1, id: "y", label: "F2", color: 1 }];
const heads = (c: HTMLElement) =>
  [...c.querySelectorAll("tbody tr:not(.pad)")].map((tr) => tr.textContent?.startsWith("⋯")
    ? tr.textContent : tr.querySelector("td.rowhead")?.textContent).filter(Boolean);

test("truncate keeps the open finding's rows with one row of context, folding the rest", () => {
  const { container } = render(<WholeSheet grid={grid} layers={layers} selected={0} jumpNonce={0} truncate />);
  expect(heads(container)).toEqual(["2", "3", "4", "5", "⋯rows 6–14 hidden", "15", "16", "17"]);
});

test("without truncate every row is drawn", () => {
  const { container } = render(<WholeSheet grid={grid} layers={layers} selected={0} jumpNonce={0} />);
  expect(heads(container).slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, r) => String(r + 1)));
});
