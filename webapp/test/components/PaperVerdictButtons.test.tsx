// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { PaperVerdictButtons } from "@/app/project/[project]/review/[slug]/PaperVerdictButtons";

beforeEach(() => window.localStorage.setItem("metascience.reviewer", "Dan"));
afterEach(() => window.localStorage.clear());

test("five verdicts; choosing one saves it", () => {
  const onVerdict = vi.fn();
  render(<PaperVerdictButtons paper={{}} onVerdict={onVerdict} />);
  const names = screen.getAllByRole("button").map((b) => b.textContent);
  expect(names).toEqual(["Actual issue", "Minor issue", "Very minor issue", "Borderline disclosure issue", "Unsure", "Not an issue"]);
  fireEvent.click(screen.getByRole("button", { name: "Borderline disclosure issue" }));
  expect(onVerdict).toHaveBeenCalledWith("borderline_disclosure");
  expect(screen.getByRole("button", { name: "Actual issue" }).getAttribute("title")).toMatch(/data appear different/);
  fireEvent.click(screen.getByRole("button", { name: "Not an issue" }));
  expect(onVerdict).toHaveBeenCalledWith("false_positive");
});

test("your own verdict is shown pressed, others' beside it, and a disagreement is named", () => {
  const onVerdict = vi.fn();
  render(<PaperVerdictButtons onVerdict={onVerdict} paper={{
    verdict: null, verdict_conflict: true,
    verdicts: [{ reviewer: "Dan", verdict: "true_issue", at: "2026-11-18T14:02:00Z" },
               { reviewer: "Greg", verdict: "unsure", at: "2026-11-18T16:00:00Z" }],
  }} />);
  expect(screen.getByRole("button", { name: "Actual issue" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Unsure" }).getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByText(/Greg: Unsure \(2026-11-18 16:00\)/)).toBeTruthy();
  expect(screen.getByText(/reviewers disagree/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Actual issue" }));
  expect(onVerdict).not.toHaveBeenCalled();
});
