// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { ItemReference } from "@/app/project/[project]/images/[item]/ItemReference";

const paper = { dir: "10.1016--j.jhazmat.2018.01.008", title: "A hazardous paper", authors: "Wang, Li; Zhang, Wei",
  journal: "Journal of Hazardous Materials", volume: "347", year: 2018 };

test("the bar shows the reference line like the review page", () => {
  render(<ItemReference paper={paper} decision={{ decision: "true_positive", reviewer: "Dan Elton", at: "2026-11-21T09:16:30" }} />);
  expect(screen.getByText("A hazardous paper")).toBeTruthy();
  const line = screen.getByText(/Wang, Li/).closest("div")!.textContent;
  expect(line).toContain("Wang, Li · Journal of Hazardous Materials 347 (2018) · doi.org/10.1016/j.jhazmat.2018.01.008 · PubPeer search");
  expect(line).toContain("reviewed by Dan Elton on 2026-11-21 09:16");
  expect(screen.getByRole("link", { name: "doi.org/10.1016/j.jhazmat.2018.01.008" }).getAttribute("href"))
    .toBe("https://doi.org/10.1016/j.jhazmat.2018.01.008");
  expect(screen.getByRole("link", { name: "PubPeer search" }).getAttribute("href"))
    .toBe("https://pubpeer.com/search?q=10.1016%2Fj.jhazmat.2018.01.008");
});

test("a recorded PubPeer thread and no decision", () => {
  render(<ItemReference paper={{ ...paper, pubpeer_url: "https://pubpeer.com/publications/ABCDEF123456" }} decision={null} />);
  expect(screen.getByRole("link", { name: "PubPeer page" })).toBeTruthy();
  expect(screen.getByText(/not yet reviewed/)).toBeTruthy();
});

test("the bar names the paper folder in bold with this finding's place among its findings", async () => {
  const { FindingTag } = await import("@/app/project/[project]/images/[item]/ItemReference");
  const { container } = render(<FindingTag item={{ id: "within:10.3390--ma13020390:IMGDUP-8",
    paper: { dir: "10.3390--ma13020390" }, paper_findings: { index: 8, total: 19 } }} project="P 1" selection="latest" />);
  expect(container.querySelector("b")?.textContent).toBe("10.3390--ma13020390");
  expect(container.textContent).toBe("10.3390--ma13020390 (8/19)");
  expect(container.firstElementChild?.getAttribute("title")).toBe("within:10.3390--ma13020390:IMGDUP-8");
  expect(container.querySelector("a")?.getAttribute("href"))
    .toBe("/project/P%201/images?run=latest&paper=10.3390--ma13020390");
});

test("no count when the service gives none", async () => {
  const { FindingTag } = await import("@/app/project/[project]/images/[item]/ItemReference");
  const { container } = render(<FindingTag item={{ id: "x", paper: { dir: "d" } }} project="p" selection="latest" />);
  expect(container.textContent).toBe("d");
});
