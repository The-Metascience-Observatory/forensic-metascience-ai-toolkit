// @vitest-environment jsdom
// Image findings go to the website with no embargo by default (Dan, 2026-12-04).
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { AddToWebsite } from "@/app/project/[project]/images/[item]/summary/AddToWebsiteForm";
import { isoDate } from "@/lib/websiteFinding";

const item = { id: "i1", run_id: "r1", paper: { dir: "paper" }, papers: [],
  panels: [{ paper_dir: "paper", figure_label: "Figure 2" }] } as unknown as Parameters<typeof AddToWebsite>[0]["item"];

afterEach(() => vi.unstubAllGlobals());

test("the publish date defaults to today and is sent as such", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", website: "w", files: [], page: "p" })));
  vi.stubGlobal("fetch", fetchMock);
  render(<AddToWebsite project="p" item={item} exportBlob={async () => new Blob(["g"], { type: "image/png" })} onClose={() => {}} />);
  await user.type(screen.getByPlaceholderText(/pubpeer.com/), "https://pubpeer.com/publications/ABCDEF123456");
  await user.type(screen.getByPlaceholderText(/comment as posted/), "Duplicated panels.");
  await user.click(screen.getByRole("button", { name: "add to website" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(form.get("displayFrom")).toBe(isoDate());
  expect(form.get("submitted")).toBe(isoDate());
});
