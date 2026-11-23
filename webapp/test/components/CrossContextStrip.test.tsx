// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { CrossContextStrip } from "@/app/project/[project]/images/[item]/CrossContextStrip";
import { decisionForKey } from "@/app/project/[project]/images/[item]/useItemKeys";

afterEach(cleanup);

type StripItem = Parameters<typeof CrossContextStrip>[0]["item"];
const base = {
  id: "x", run_id: "r", kind: "cross",
  paper: { dir: "PMC1" },
  papers: [
    { dir: "PMC1", title: "First paper", authors: "Li A; Wang B", journal: "J One", year: 2019, doi: "10.1/one" },
    { dir: "PMC2", title: "Second paper", authors: "Li A", journal: "J Two", year: 2021, doi: "10.1/two" },
  ],
  panels: [{ uid: "a", paper_dir: "PMC1" }, { uid: "b", paper_dir: "PMC2" }],
};
const item = (extra: object = {}) => ({ ...base, ...extra }) as unknown as StripItem;

test("shows both references, the recorded facts and every model opinion, marked as machine opinions", () => {
  render(<CrossContextStrip item={item({
    cross_context: { shared_surnames: ["Li"], same_journal: false, journals: ["J One", "J Two"], years: [2019, 2021],
      article_types: ["research-article", "correction"], related_article_link: true, cites_other: true,
      labels: ["correction_pair"], byte_identical: false },
    model_triage: [
      { model: "model-a", category: "legitimate_repeat", confidence: "high", reason: "B corrects A.", prompt_version: "v1" },
      { model: "model-b", category: "possible_improper_reuse", confidence: "low", reason: "Different captions." },
    ],
  })} />);
  const strip = screen.getByRole("region", { name: "Cross-paper context" });
  expect(within(strip).getByText("First paper.")).toBeTruthy();
  expect(within(strip).getByText("Second paper.")).toBeTruthy();
  const facts = within(strip).getByRole("group", { name: "What the two papers share" });
  expect(within(facts).getByText("Shared author surnames: Li")).toBeTruthy();
  expect(within(facts).getByText("Journals: A J One · B J Two")).toBeTruthy();
  expect(within(facts).getByText("Years: A 2019 · B 2021")).toBeTruthy();
  const types = within(facts).getByText("Article types: A Research article · B Correction");
  expect(types.getAttribute("data-highlight")).toBe("true");
  expect(within(facts).getByText("Linked as related articles")).toBeTruthy();
  expect(within(facts).getByText("One cites the other")).toBeTruthy();
  expect(within(facts).getByText("Image files are not byte-identical")).toBeTruthy();
  expect(within(facts).getByText("correction_pair")).toBeTruthy();
  const opinions = within(strip).getByRole("group", { name: "Machine opinions" });
  expect(opinions.textContent).toMatch(/Machine opinions.*Not decisions/);
  const rows = within(opinions).getAllByRole("listitem");
  expect(rows.length).toBe(2);
  expect(rows[0].textContent).toMatch(/model-a: Legitimate repeat \(high confidence\) — B corrects A\. · prompt v1/);
  expect(rows[1].textContent).toMatch(/model-b: Possible improper re-use \(low confidence\) — Different captions\./);
  // Context only: the strip offers nothing to click that could record a decision.
  expect(within(strip).queryAllByRole("button").length).toBe(0);
});

test("an older cross item shows the references and says nothing about the missing blocks", () => {
  render(<CrossContextStrip item={item()} />);
  const strip = screen.getByRole("region", { name: "Cross-paper context" });
  expect(within(strip).getByText("First paper.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "What the two papers share" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Machine opinions" })).toBeNull();
});

test("a within-paper item renders nothing", () => {
  const { container } = render(<CrossContextStrip item={item({ kind: "within" })} />);
  expect(container.innerHTML).toBe("");
});

test("the cross-paper reason keys decide only on a cross item", () => {
  expect(decisionForKey({ kind: "cross" }, "p")).toBe("false_positive_version");
  expect(decisionForKey({ kind: "cross" }, "r")).toBe("false_positive_credited");
  expect(decisionForKey({ kind: "cross" }, "f")).toBe("false_positive_furniture");
  expect(decisionForKey({ kind: "cross" }, "e")).toBe("false_positive_own_earlier");
  expect(decisionForKey({ kind: "within" }, "p")).toBeNull();
  expect(decisionForKey({ kind: "cross" }, "1")).toBe("true_issue");
  expect(decisionForKey(null, "c")).toBe("false_positive_channels");
});
