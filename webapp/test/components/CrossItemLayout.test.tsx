// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

// The panes themselves are checked in a real browser (test/xmlPaperBrowser.mjs);
// here every lazily loaded pane is a stub that prints the props it was given,
// so the test is about WHICH panes the item page mounts.
vi.mock("next/dynamic", () => ({
  default: () => function Lazy(props: Record<string, unknown>) {
    const panel = props.panel as { paper_dir?: string } | undefined;
    if (props.label) return <div data-xml-pane={String(props.label)} data-paper={panel?.paper_dir}
                                 data-active={String(props.active)} data-jump={String(props.jump)} />;
    if (props.url) return <div data-pdf-pane={String(props.url)} />;
    if (panel) return <div data-single-xml-pane={panel.paper_dir} />;
    return null;
  },
}));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/app/RunSelector", () => ({ RunSelector: () => null }));
vi.mock("@/lib/useDrafts", () => ({ useDrafts: () => ({ view: null, error: null, set: () => undefined }) }));
vi.mock("@/app/project/[project]/images/[item]/Comparator", () => ({ Comparator: () => <div data-comparator /> }));
vi.mock("@/app/project/[project]/images/[item]/AuthorEmails", () => ({ AuthorEmails: () => null }));
vi.mock("@/app/project/[project]/images/[item]/ExportedBadge", () => ({ ExportedBadge: () => null }));
vi.mock("@/app/project/[project]/images/[item]/NativeImagePane", () => ({ NativeImagePane: () => <div data-native-pane /> }));
vi.mock("@/app/project/[project]/images/[item]/MissedDuplication", () => ({
  MissedDuplicationPanel: () => null, missedBoxes: () => [], regionFor: () => ({}) }));
vi.mock("@/app/project/[project]/review/[slug]/DraftPane", () => ({ DraftPane: () => null }));
vi.mock("@/app/project/[project]/review/[slug]/SidePane", () => ({ SidePane: () => null }));
vi.mock("@/app/project/[project]/review/[slug]/PdfZoomControls", () => ({ PdfZoomControls: () => null }));

import { ItemLayout, type ItemLayoutProps } from "@/app/project/[project]/images/[item]/ItemLayout";

afterEach(cleanup);

const panel = (dir: string) => ({ uid: `pmc_figures:pmc:${dir}.jpg`, paper_dir: dir, image: `pmc_figures/${dir}.jpg`,
  figure_label: "Figure 2", placements: [], document: { id: "d", path: `pmc_figures/${dir}.jpg`, role: "pmc_render", status: "ok" } });
const crossItem = (papers: object[] = [{ dir: "PMC1", title: "First paper" }, { dir: "PMC2", title: "Second paper" }]) => ({
  id: "cross-1", run_id: "run", kind: "cross", detector_kind: "cross_paper_image_reuse", paper: papers[0], papers,
  panels: [panel("PMC1"), panel("PMC2")], targets: [], decision: null, publication_status: "unscreened", screening_status: "not_run",
  cross_context: { shared_surnames: ["Li"], byte_identical: true },
  model_triage: [{ model: "model-a", category: "cannot_tell", confidence: "low", reason: "Unclear." }],
});

function show(item: object, extra: Partial<ItemLayoutProps> = {}) {
  const decide = vi.fn(), jumpTo = vi.fn(), selectSide = vi.fn();
  const props = {
    project: "p", itemId: "cross-1", selection: "latest", router: { push: vi.fn() },
    item, stale: false, filter: { spot_check: "" }, nav: null, navError: null, prev: null, next: null, nextUndecided: null, go: vi.fn(),
    carryOffers: null, outbox: { failures: [], pending: new Map(), submit: vi.fn() }, decide,
    err: null, setErr: vi.fn(), notice: null, setNotice: vi.fn(), saving: false, revealing: false, setRevealing: vi.fn(), activeKey: { current: "" },
    detailsOpen: false, setDetailsOpen: vi.fn(), videoOpen: false, setVideoOpen: vi.fn(), selectedVideo: null, setSelectedVideo: vi.fn(),
    side: 0, jumpTo, selectSide, paneJump: [0, 3], focusTid: null, zoom: 1, applyZoom: vi.fn(), refitPdf: vi.fn(), pdfRefit: 0, paperReady: true,
    missed: null, setMissed: vi.fn(), note: "", setNote: vi.fn(),
    panelErrors: [], panelSizes: [null, null], printed: { reads: [], ms: {}, notes: [], raw: null }, printedImages: [null, null], pdfMatches: [],
    ...extra,
  } as unknown as ItemLayoutProps;
  return { ...render(<ItemLayout {...props} />), decide, jumpTo, selectSide };
}

test("a cross-paper item with two XML papers mounts both articles, A left and B right", () => {
  const { container, selectSide, decide } = show(crossItem());
  const panes = [...container.querySelectorAll<HTMLElement>("[data-xml-pane]")];
  expect(panes.map((p) => [p.dataset.xmlPane, p.dataset.paper, p.dataset.active, p.dataset.jump]))
    .toEqual([["A", "PMC1", "true", "0"], ["B", "PMC2", "false", "3"]]);
  expect(container.querySelector("[data-single-xml-pane]")).toBeNull();
  expect(screen.getByRole("separator", { name: "Resize the two article panes" })).toBeTruthy();
  // The strip sits above the articles, in the same column.
  const strip = screen.getByRole("region", { name: "Cross-paper context" });
  expect(strip.compareDocumentPosition(container.querySelector("[data-two-articles]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(strip).getByText("First paper.")).toBeTruthy();
  expect(within(strip).getByRole("group", { name: "Machine opinions" }).textContent).toMatch(/model-a: Cannot tell/);
  // A click inside the other article selects that side.
  fireEvent.pointerDown(container.querySelector('[data-article-side="B"]')!);
  expect(selectSide).toHaveBeenCalledWith(1);
  // The four cross-paper reasons are offered, and decide with their own value.
  fireEvent.click(screen.getByRole("button", { name: /credited or permitted reproduction/ }));
  expect(decide).toHaveBeenCalledWith("false_positive_credited");
  expect(screen.getByRole("button", { name: /preprint \/ published version/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /journal furniture/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /earlier, cited figure/ })).toBeTruthy();
});

test("the selected side is the active article", () => {
  const { container } = show(crossItem(), { side: 1 });
  expect([...container.querySelectorAll<HTMLElement>("[data-xml-pane]")].map((p) => p.dataset.active)).toEqual(["false", "true"]);
  expect(container.querySelector('[data-article-side="B"]')!.getAttribute("data-active")).toBe("true");
});

test("a PDF on one side keeps the single pane that follows the selected side", () => {
  const item = crossItem([{ dir: "PMC1", pdf: "PMC1.pdf" }, { dir: "PMC2" }]);
  const first = show(item);
  expect(first.container.querySelector("[data-two-articles]")).toBeNull();
  // As before this change: a PMC render of a paper that has a PDF is shown
  // on its native image, never beside a PDF page it was not printed on.
  expect(first.container.querySelector("[data-native-pane]")).toBeTruthy();
  expect(first.container.querySelector("[data-xml-pane]")).toBeNull();
  cleanup();
  const second = show(item, { side: 1 });
  expect(second.container.querySelector("[data-single-xml-pane]")!.getAttribute("data-single-xml-pane")).toBe("PMC2");
  // The context strip is still shown for the cross item.
  expect(screen.getByRole("region", { name: "Cross-paper context" })).toBeTruthy();
});

test("a raw supplement file names its origin and shows the figure-label reading", () => {
  const raw = { uid: "supplement:media:P_supplementary_info_107_Sham_Veh_interstitial.jpg", paper_dir: "P",
    image: "x.png", figure_label: null, placements: [],
    source_file: { file: "P_supplementary_info_107_Sham_Veh_interstitial.jpg", original_name: "Sham+Veh interstitial.jpg",
      extracted_from: "DataSheet1.zip", provider: "europepmc_supplements" } };
  const item = { ...crossItem(), kind: "within", papers: [{ dir: "P" }], panels: [panel("P"), raw],
    raw_label_check: { status: "labels_differ", extracted_from: "DataSheet1.zip",
      sentence: "The figure labels this panel ab, veh, but the raw file 'Sham+Veh interstitial.jpg' is named sham, veh." } };
  const { container } = show(item);
  expect(screen.getByRole("button", { name: /supplement file "Sham\+Veh interstitial\.jpg" from DataSheet1\.zip \(no PDF page\)/ })).toBeTruthy();
  const line = container.querySelector<HTMLElement>('[data-testid="raw-label-check"]')!;
  expect(line.textContent).toMatch(/^Authors' raw file \(DataSheet1\.zip\): The figure labels this panel ab, veh.*Not a clearance\.$/);
  expect(line.style.color).toBe("var(--sev-impossible)");
});

test("a within-paper item gets neither the strip nor the cross-paper reasons", () => {
  const item = { ...crossItem(), kind: "within", papers: [{ dir: "PMC1" }], panels: [panel("PMC1"), panel("PMC1")] };
  const { container } = show(item);
  expect(container.querySelector("[data-two-articles]")).toBeNull();
  expect(screen.queryByRole("region", { name: "Cross-paper context" })).toBeNull();
  expect(screen.queryByRole("button", { name: /credited or permitted reproduction/ })).toBeNull();
  expect(screen.getByRole("button", { name: /True issue/ })).toBeTruthy();
});
