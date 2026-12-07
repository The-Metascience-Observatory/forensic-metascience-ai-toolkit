// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

// The signed-in person, who prefills "Written by" (without it the form would fetch /api/me first).
vi.mock("@/lib/useMe", () => ({ useMe: () => ({ me: { name: "Test Writer" }, isAdmin: true }) }));

import { AddToWebsite } from "@/app/project/[project]/images/[item]/summary/AddToWebsiteForm";

const item = { id: "i1", run_id: "r1", paper: { dir: "paper" }, papers: [],
  panels: [{ paper_dir: "paper", figure_label: "Figure 2" }] } as unknown as Parameters<typeof AddToWebsite>[0]["item"];

afterEach(() => vi.unstubAllGlobals());

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText(/pubpeer.com/), "https://pubpeer.com/publications/ABCDEF123456");
  await user.type(screen.getByPlaceholderText(/comment as posted/), "Duplicated panels.");
}

test("the generated figure is sent by default", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", website: "w", files: [], page: "p" })));
  vi.stubGlobal("fetch", fetchMock);
  const generated = new Blob(["generated"], { type: "image/png" });
  render(<AddToWebsite project="p" item={item} exportBlob={async () => generated} onClose={() => {}} />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "add to website" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(await (form.get("image") as Blob).text()).toBe("generated");
});

test("an uploaded image replaces the generated one, re-encoded as PNG", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", website: "w", files: [], page: "p" })));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 3, height: 2, close: () => {} }));
  Object.assign(URL, { createObjectURL: () => "blob:preview", revokeObjectURL: () => {} });
  const png = new Blob(["converted"], { type: "image/png" });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: () => {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) { cb(png); });
  const exportBlob = vi.fn(async () => new Blob(["generated"]));
  render(<AddToWebsite project="p" item={item} exportBlob={exportBlob} onClose={() => {}} />);
  await fill(user);
  await user.click(screen.getByRole("radio", { name: /upload my own image/ }));
  const submit = screen.getByRole("button", { name: "add to website" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  await user.upload(screen.getByLabelText("image to put on the website"), new File(["jpeg"], "mine.jpg", { type: "image/jpeg" }));
  expect(submit.disabled).toBe(false);
  await user.click(submit);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(await (form.get("image") as Blob).text()).toBe("converted");
  expect(exportBlob).not.toHaveBeenCalled();
});

test("a paper already on the website can be replaced, naming the entry it replaces", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ error: "already", code: "exists", id: "yang-2017" }), { status: 409 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "yang-2017", website: "w", files: [], page: "p", replaced: true })));
  vi.stubGlobal("fetch", fetchMock);
  render(<AddToWebsite project="p" item={item} exportBlob={async () => new Blob(["g"])} onClose={() => {}} />);
  await fill(user);
  await user.click(screen.getByRole("button", { name: "add to website" }));
  await user.click(await screen.findByRole("button", { name: "replace yang-2017" }));
  await screen.findByText(/Replaced the website entry/);
  const forms = fetchMock.mock.calls.map(c => (c as [string, RequestInit])[1].body as FormData);
  expect(forms[0].get("replace")).toBeNull();
  expect(forms[1].get("replace")).toBe("yang-2017");
});

test("the website project is preselected from the review project and can be changed", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", website: "w", page: "p", websiteProject: "misc-within-paper-image-scans" })));
  vi.stubGlobal("fetch", fetchMock);
  const { unmount } = render(<AddToWebsite project="some_other_corpus" item={item} exportBlob={async () => new Blob(["g"])} onClose={() => {}} />);
  expect((screen.getByLabelText("website project") as HTMLSelectElement).value).toBe("misc-within-paper-image-scans");
  unmount();
  render(<AddToWebsite project="Retraction watch authors list first batch" item={item} exportBlob={async () => new Blob(["g"])} onClose={() => {}} />);
  const select = screen.getByLabelText("website project") as HTMLSelectElement;
  expect(select.value).toBe("authors-with-retractions-scan");
  await user.selectOptions(select, "misc-within-paper-image-scans");
  await fill(user);
  await user.click(screen.getByRole("button", { name: "add to website" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(form.get("websiteProject")).toBe("misc-within-paper-image-scans");
  await screen.findByText("Misc within-paper image duplication scans", { selector: "b" });
});

test("text and more images can go around the figure, in the order shown", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", website: "w", page: "p" })));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 3, height: 2, close: () => {} }));
  Object.assign(URL, { createObjectURL: () => "blob:preview", revokeObjectURL: () => {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: () => {} } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (cb) { cb(new Blob(["extra"], { type: "image/png" })); });
  render(<AddToWebsite project="p" item={item} exportBlob={async () => new Blob(["generated"])} onClose={() => {}} />);
  await fill(user);
  await user.type(screen.getByPlaceholderText(/around the figure/), "After the figure.");
  await user.upload(screen.getByLabelText("images to put on the website"), new File(["x"], "b.jpg", { type: "image/jpeg" }));
  await user.type(screen.getByLabelText("caption of image 2"), "The other paper");
  await user.click(screen.getByRole("button", { name: "add to website" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const form = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
  expect(await Promise.all(form.getAll("image").map((b) => (b as Blob).text()))).toEqual(["generated", "extra"]);
  expect(form.getAll("caption")).toEqual(["", "The other paper"]);
  expect(form.get("figure")).toBe("0");
  expect(form.get("details")).toBe("[[image 1]]\n\nAfter the figure.\n\n[[image 2]]");
});
