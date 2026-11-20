// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { FiguresPane, figureLabel } from "@/app/project/[project]/review/[slug]/FiguresPane";
import { RepoActions } from "@/app/project/[project]/review/[slug]/RepoSummary";
import type { RepoView } from "@/lib/useRepo";

test("a figure's label comes from its file name", () => {
  expect(figureLabel("figure_5_overlay.png")).toBe("Figure 5");
  expect(figureLabel("figure_S3_overlay.png")).toBe("Figure S3");
  expect(figureLabel("figure_p9_overlay.png")).toBe("Page 9");
  expect(figureLabel("figure_5_zoom_cvvh_day7.png")).toBe("Figure 5, close-up: cvvh day7");
  expect(figureLabel("other.png")).toBe("other");
});

test("the pane shows one figure at a time from the repo's figure route, and steps through them", () => {
  const onClose = vi.fn();
  render(<FiguresPane project="p" dir="10.1--x" figures={["figure_5_overlay.png", "figure_6_overlay.png"]} onClose={onClose} />);
  const img = () => document.querySelector<HTMLImageElement>("[data-figures-pane] img")!;
  expect(img().getAttribute("src")).toBe("/api/repo/figure?project=p&dir=10.1--x&name=figure_5_overlay.png");
  expect(screen.getByText("1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next figure" }));
  expect(img().getAttribute("src")).toContain("name=figure_6_overlay.png");
  fireEvent.click(screen.getByRole("button", { name: "Next figure" }));
  expect(img().getAttribute("src")).toContain("name=figure_5_overlay.png");
  expect(document.querySelector(".figures-body.half")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Side by side" }));
  expect(document.querySelector(".figures-body.half")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Full size" }));
  expect(document.querySelector(".figures-body.full")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close the figures" }));
  expect(onClose).toHaveBeenCalled();
});

const info = (figures: string[]): RepoView => ({
  repo: { name: "r", url: "", hasRemote: false, inOrg: false, readmeDirty: false, otherDirty: [], ahead: null, visibility: "unknown" },
  readme: "# r", sha256: "x", summary_md: "", triage_md: "", embargoed: false, figures,
});

test("'View figure' is drawn on every paper and greyed when the repo has no overlay figures", () => {
  const onFigures = vi.fn();
  const { rerender } = render(<RepoActions info={info([])} readmeOpen={false} onReadme={() => {}} figuresOpen={false} onFigures={onFigures} />);
  expect((screen.getByRole("button", { name: "View figure" }) as HTMLButtonElement).disabled).toBe(true);
  rerender(<RepoActions info={info(["figure_5_overlay.png"])} readmeOpen={false} onReadme={() => {}} figuresOpen={false} onFigures={onFigures} />);
  fireEvent.click(screen.getByRole("button", { name: "View figure" }));
  expect(onFigures).toHaveBeenCalledTimes(1);
  rerender(<RepoActions info={info(["a.png", "b.png", "c.png"])} readmeOpen={false} onReadme={() => {}} figuresOpen={false} onFigures={onFigures} />);
  expect(screen.getByRole("button", { name: "View figures (3)" })).toBeTruthy();
});

test("Download saves the figure under the paper's folder name", () => {
  render(<FiguresPane project="p" dir="10.1126--sciadv.adv6642" figures={["figure_2_overlay.png"]} onClose={() => {}} />);
  const a = screen.getByRole("link", { name: "Download" });
  expect(a.getAttribute("download")).toBe("10.1126--sciadv.adv6642_figure_2_overlay.png");
  expect(a.getAttribute("href")).toBe("/api/repo/figure?project=p&dir=10.1126--sciadv.adv6642&name=figure_2_overlay.png&download=1");
  const links = [...document.querySelectorAll("[data-figures-pane] header a")].map((x) => x.textContent);
  expect(links).toEqual(["Open in new tab", "Download"]);
});
