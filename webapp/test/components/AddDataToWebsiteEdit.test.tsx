// @vitest-environment jsdom
// The copy-paste "add to website" form edits what is on the website too (Dan, 2026-12-04).
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

// The signed-in person, who prefills "Written by" (without it the form would fetch /api/me first).
vi.mock("@/lib/useMe", () => ({ useMe: () => ({ me: { name: "Test Writer" }, isAdmin: true }) }));

import { AddDataToWebsite } from "@/app/project/[project]/review/[slug]/AddDataToWebsite";

afterEach(() => vi.unstubAllGlobals());
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const entry = {
  id: "10.3389--fphar.2022.870699", project: "europepmc-supplementary-files-scan", pubpeerUrl: "", submitted: "", reviewed: "2026-12-03",
  displayFrom: "2099-01-01", comment: "Two blocks duplicated.", figure: 0,
  blocks: [{ kind: "text", text: "In the Figure 7 sheet:" }, { kind: "image", index: 0 }],
  images: [{ src: "https://img.metascienceobservatory.org/img/aaaaaaaaaaaaaaaaaaaaaaaa.png", width: 1, height: 1, alt: "x", caption: "Figure 7 sheet" }],
};

test("loads the copy-paste entry by its folder and replaces it, image unchanged", async () => {
  const user = userEvent.setup();
  Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
  const fetchMock = vi.fn(async (u: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ id: entry.id, website: "w", page: "p", replaced: true }));
    if (u.includes("entry=")) return new Response(JSON.stringify(entry));
    return { ok: true, status: 200, blob: async () => new Blob([PNG], { type: "image/png" }) } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<AddDataToWebsite project="copypaste_pilot" dir="PMC10761699.1" onClose={() => {}} />);
  await user.click(screen.getByRole("button", { name: "edit what's on the website" }));
  await screen.findByText(/It has no PubPeer link/);
  // The PubPeer draft is fetched first (AddDataToWebsite.tsx); the entry is looked up by its folder.
  expect(fetchMock.mock.calls.map(([u]) => u)).toContain("/api/copypaste/website?project=copypaste_pilot&entry=PMC10761699.1");
  expect((screen.getByPlaceholderText(/Table S2/) as HTMLInputElement).value).toBe("Two blocks duplicated.");
  await user.click(screen.getByRole("button", { name: "replace on website" }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === "POST")).toBe(true));
  const form = (fetchMock.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "POST")![1] as RequestInit).body as FormData;
  expect(form.get("replace")).toBe(entry.id);
  expect(form.get("submitted")).toBe("2026-12-03");
  expect(form.get("displayFrom")).toBe("2099-01-01"); // a future publish date (an embargo) is kept
  expect(form.get("details")).toBe("In the Figure 7 sheet:\n\n[[image 1]]");
  expect([...new Uint8Array(await (form.get("image") as Blob).arrayBuffer())]).toEqual([...PNG]);
  expect(form.get("caption")).toBe("Figure 7 sheet");
});

test("an RNG screen paper: the card picker, sent as websiteProject", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async (_u: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ id: "x", card: "europepmc-tables-rng", website: "w", page: "p" }));
    return new Response(JSON.stringify({ exported: [], enabled: true }));
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<AddDataToWebsite project="rng_europepmc_screen" dir="10.1021--x" onClose={() => {}} />);
  const picker = screen.getByRole("combobox", { name: "website card" });
  await user.selectOptions(picker, "europepmc-tables-rng");
  await user.type(screen.getByPlaceholderText(/NumPy draws/), "All values match seed 42.");
  await user.click(screen.getByRole("button", { name: /add to website/i }));
  await screen.findByText("RNG: Europe PMC article tables");
  const form = (fetchMock.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "POST")![1] as RequestInit).body as FormData;
  expect(form.get("websiteProject")).toBe("europepmc-tables-rng");
  expect(form.get("project")).toBe("rng_europepmc_screen");
});

test("the PDF screen has one card: no picker", () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  render(<AddDataToWebsite project="rng_europepmc_screen_pdfs" dir="10.1021--x" onClose={() => {}} />);
  expect(screen.queryByRole("combobox", { name: "website card" })).toBeNull();
});

test("RNG pages have no spreadsheet capture; copy-paste pages do", () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}")));
  const { unmount } = render(<AddDataToWebsite project="rng_europepmc_screen" dir="10.1021--x" onClose={() => {}} />);
  expect(screen.queryByRole("button", { name: "the spreadsheet as on screen" })).toBeNull();
  unmount();
  render(<AddDataToWebsite project="copypaste_pilot" dir="PMC1" onClose={() => {}} />);
  expect(screen.getByRole("button", { name: "the spreadsheet as on screen" })).toBeTruthy();
});
