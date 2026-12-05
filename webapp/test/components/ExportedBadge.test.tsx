// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ExportedBadge, itemDois, resetExportedCache } from "@/app/project/[project]/images/[item]/ExportedBadge";

type Item = Parameters<typeof ExportedBadge>[0]["item"];
const item = (dir: string, doi?: string) => ({
  id: "within:x", run_id: "r", paper: { dir, doi }, papers: [{ dir, doi }], panels: [{ paper_dir: dir }],
}) as unknown as Item;

afterEach(() => { cleanup(); resetExportedCache(); vi.unstubAllGlobals(); });
const serve = (exported: { doi: string; id: string; pubpeerUrl?: string | null }[]) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ exported }))));

test("a paper on the website links to its published entry, matched by folder-name DOI", async () => {
  serve([{ doi: "10.3892/or.2013.2897", id: "10.3892--or.2013.2897" }]);
  render(<ExportedBadge item={item("10.3892--or.2013.2897")} />);
  const link = await screen.findByRole("link", { name: /EXISTING FINDINGS ON WEBSITE/ });
  expect(link.getAttribute("href")).toBe(
    "https://metascienceobservatory.org/scaling-forensic-metascience/findings/papers/10.3892--or.2013.2897");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(screen.queryByText(/EXISTING PUBPEER SUBMISSION/)).toBeNull();
});

test("a PubPeer URL entered with the website entry adds a second badge linking to it", async () => {
  const url = "https://pubpeer.com/publications/ABCDEF1234567890";
  serve([{ doi: "10.3892/or.2013.2897", id: "yu-2014", pubpeerUrl: url }]);
  render(<ExportedBadge item={item("10.3892--or.2013.2897")} />);
  const link = await screen.findByRole("link", { name: /EXISTING PUBPEER SUBMISSION/ });
  expect(link.getAttribute("href")).toBe(url);
});

test("a paper not on the website shows no badge", async () => {
  serve([{ doi: "10.3892/or.2013.2897", id: "yu-2014" }]);
  const { container } = render(<ExportedBadge item={item("10.1000--other", "10.1000/Other")} />);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(container.querySelector("[data-exported-badge]")).toBeNull();
});

test("the recorded DOI wins over the folder name and is lowercased", () => {
  expect(itemDois(item("folder", "10.1038/NM.2772"))).toEqual(["10.1038/nm.2772"]);
});
