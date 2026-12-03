// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { SpreadsheetPane } from "@/app/project/[project]/review/[slug]/SpreadsheetPane";

afterEach(() => vi.unstubAllGlobals());

const SHEETS = ["Fig. 1a", "Fig. 1b", "Fig. 1d"];
function stub() {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const sheet = new URL(url, "http://x").searchParams.get("sheet") || SHEETS[0];
    asked.push(sheet);
    return Response.json({ sheets: SHEETS, sheet, rows: [["a", "b"], ["1", "2"]],
      highlights: sheet === "Fig. 1b" ? [{ r: 1, c: 1 }] : [] });
  }));
  return asked;
}
const art = { relpath: "supplementary/x.xlsx", basename: "x.xlsx", sheet: "Fig. 1b", found: true, cells: [{ row: 2, col: 2 }] };
const pane = (jumpNonce: number) => (
  <SpreadsheetPane project="p" slug="s" dir="d" label="F1" artefact={art as never} jumpNonce={jumpNonce} />
);
const front = () => (screen.getAllByRole("button").find((b) => b.style.background.includes("accent")) as HTMLElement)?.textContent;

test("a click on the finding brings its sheet back after the reviewer browsed another tab", async () => {
  const asked = stub();
  const { rerender } = render(pane(1));
  await waitFor(() => expect(front()).toBe("Fig. 1b"));
  expect(document.querySelectorAll("td.hit")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Fig. 1d" }));
  await waitFor(() => expect(front()).toBe("Fig. 1d"));
  rerender(pane(2));
  await waitFor(() => expect(front()).toBe("Fig. 1b"));
  expect(document.querySelectorAll("td.hit")).toHaveLength(1);
  expect(asked).toEqual(["Fig. 1b", "Fig. 1d", "Fig. 1b"]);
});

test("a copy/paste preview marks skipped rows and colours each copy by its role", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    sheets: ["S"], sheet: "S", column_labels: ["A", "B"], row_numbers: [1, 17, 18, 24],
    rows: [["h", "h"], ["1", "2"], ["3", "4"], ["1", "9"]],
    highlights: [{ r: 1, c: 0, k: "a" }, { r: 3, c: 0, k: "b" }, { r: 3, c: 1, k: "edit" }],
  })));
  render(<SpreadsheetPane project="p" slug="s" dir="d" label="F1" artefact={art as never} />);
  await waitFor(() => expect(document.querySelectorAll("tr.gap")).toHaveLength(2));
  const gaps = [...document.querySelectorAll("tr.gap")].map((tr) => tr.textContent);
  expect(gaps).toEqual(["⋯rows 2–16 not shown", "⋯rows 19–23 not shown"]);
  expect(document.querySelectorAll("td.hit.hit-a")).toHaveLength(1);
  expect(document.querySelectorAll("td.hit.hit-b")).toHaveLength(1);
  expect(document.querySelectorAll("td.hit.hit-edit")).toHaveLength(1);
});
