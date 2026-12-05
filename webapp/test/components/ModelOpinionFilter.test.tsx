// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const seen: { filter: Record<string, unknown> }[] = [];
const feed = {
  project: "p", built_at: "now", seconds: 0, notes: [], counts: { items: 3, cross: 3, within: 0, decided: 0, papers: 2 },
  pagination: { offset: 0, limit: 50, total: 3, next_offset: null },
  judgment_counts: { missing: 3 },
  model_opinion_counts: { possible_improper_reuse: 2, cannot_tell: 1, legitimate_repeat: 1, not_screened: 1 },
  items: [{ id: "x1", run_id: "r", kind: "cross", detector_kind: "cross_paper_image_reuse", paper: { dir: "PMC1" },
    papers: [{ dir: "PMC1" }, { dir: "PMC2" }], panels: [], figure_labels: [], rank: { score: 1, reasons: [] }, decision: null,
    cleared: false, adjudication: null, model_opinions: ["cannot_tell", "possible_improper_reuse"] }],
};
vi.mock("@/app/images/useInfiniteFeed", () => ({
  useInfiniteFeed: (_p: string, _r: string, filter: Record<string, unknown>) => {
    seen.push({ filter });
    return { feed, error: null, loading: false, facetsLoading: false, loadMore: () => undefined, refresh: () => undefined };
  },
}));
// One router and one set of search params for every render, as Next gives:
// fresh objects each render re-run the filter restore forever (the test hung).
const nav = vi.hoisted(() => ({ router: { push: () => undefined, replace: () => undefined }, params: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav.router, useSearchParams: () => nav.params }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/app/RunSelector", () => ({ RunSelector: () => null }));
vi.mock("@/app/images/HoverPreview", () => ({ HoverPreview: () => null }));
vi.mock("@/app/project/[project]/ProjectTabs", () => ({ ProjectTabs: () => null }));
vi.mock("@/app/project/[project]/images/QueueThumbnail", () => ({ QueueThumbnailCell: () => <td /> }));

import { ImageQueue } from "@/app/project/[project]/images/ImageQueue";

beforeEach(() => {
  seen.length = 0; window.localStorage.clear(); window.sessionStorage.clear();
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const dropdown = () => screen.getByText(/^Model opinion:/).closest("details")!;
const lastFilter = () => seen[seen.length - 1].filter;

test("Model opinion is a second dropdown beside Adjudicator output, with counts and saved state", () => {
  render(<ImageQueue project="p" projectName="P" />);
  // The adjudicator dropdown is still there, unchanged.
  expect(screen.getByText(/^Adjudicator output: Issue, Unresolved, No saved AI judgment$/)).toBeTruthy();
  expect(dropdown().querySelector("summary")!.textContent).toBe("Model opinion: Any");
  expect(dropdown().previousElementSibling!.textContent).toMatch(/^Adjudicator output:/);
  const box = within(dropdown());
  // v2 categories with their counts, "Not screened", and the v1 class this run still holds.
  expect(box.getByLabelText("Possible improper re-use (2)")).toBeTruthy();
  expect(box.getByLabelText("Cannot tell (1)")).toBeTruthy();
  expect(box.getByLabelText("Look-alike, not the same image (0)")).toBeTruthy();
  expect(box.getByLabelText("Furniture or template (0)")).toBeTruthy();
  expect(box.getByLabelText("Version or correction (0)")).toBeTruthy();
  expect(box.getByLabelText("Credited reproduction (0)")).toBeTruthy();
  expect(box.getByLabelText("Own earlier figure (0)")).toBeTruthy();
  expect(box.getByLabelText("Not screened (1)")).toBeTruthy();
  expect(box.getByLabelText("Legitimate repeat (1)")).toBeTruthy();
  expect(lastFilter().model_opinions).toEqual([]);

  fireEvent.click(box.getByLabelText("Possible improper re-use (2)"));
  fireEvent.click(box.getByLabelText("Cannot tell (1)"));
  expect(lastFilter().model_opinions).toEqual(["possible_improper_reuse", "cannot_tell"]);
  expect(dropdown().querySelector("summary")!.textContent).toBe("Model opinion: Possible improper re-use, Cannot tell");
  // The other filters did not move.
  expect(lastFilter().judgments).toEqual(["issue", "unresolved", "missing"]);
  expect(lastFilter().verdict).toBe("all");
  // Saved with the other filters, per project and run selection.
  const saved = JSON.parse(window.localStorage.getItem("metascience.images.filter.v4.p.latest")!);
  expect(saved.model_opinions).toEqual(["possible_improper_reuse", "cannot_tell"]);

  fireEvent.click(box.getByLabelText("Possible improper re-use (2)"));
  expect(lastFilter().model_opinions).toEqual(["cannot_tell"]);
  fireEvent.click(box.getByRole("button", { name: "Clear (any)" }));
  expect(lastFilter().model_opinions).toEqual([]);
  expect(dropdown().querySelector("summary")!.textContent).toBe("Model opinion: Any");
});

test("a saved choice is restored on the next visit, and Reset filters clears it", async () => {
  window.localStorage.setItem("metascience.images.filter.v4.p.latest", JSON.stringify({ verdict: "all", model_opinions: ["not_screened"] }));
  render(<ImageQueue project="p" projectName="P" />);
  expect(await screen.findByText("Model opinion: Not screened")).toBeTruthy();
  expect(lastFilter().model_opinions).toEqual(["not_screened"]);
  fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
  expect(lastFilter().model_opinions).toEqual([]);
});

test("the queue row names the models' categories under the adjudicator output", () => {
  const { container } = render(<ImageQueue project="p" projectName="P" />);
  expect(container.querySelector("[data-model-opinions]")!.textContent).toBe("Model: Cannot tell, Possible improper re-use");
});
