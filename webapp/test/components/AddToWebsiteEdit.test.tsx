// @vitest-environment jsdom
// "edit what's on the website": the form fills from the published entry and
// replaces it, every image byte for byte (Dan, 2026-12-04).
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

// The signed-in person, who prefills "Written by" (without it the form would fetch /api/me first).
vi.mock("@/lib/useMe", () => ({ useMe: () => ({ me: { name: "Test Writer" }, isAdmin: true }) }));

import { AddToWebsite } from "@/app/project/[project]/images/[item]/summary/AddToWebsiteForm";

const item = { id: "i1", run_id: "r1", paper: { dir: "10.1/x" }, papers: [],
  panels: [{ paper_dir: "10.1--x", figure_label: "Figure 6" }] } as unknown as Parameters<typeof AddToWebsite>[0]["item"];
afterEach(() => vi.unstubAllGlobals());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const GIF = new TextEncoder().encode("GIF89a-animated");
const entry = {
  id: "10.1--x", project: "authors-with-retractions-scan", pubpeerUrl: "", submitted: "2026-12-04", displayFrom: "2026-12-04",
  comment: "Figure 6 overlaps.", figure: 0,
  blocks: [{ kind: "image", index: 0 }, { kind: "text", text: "A close-up:" }, { kind: "image", index: 1 }],
  images: [{ src: "https://img.metascienceobservatory.org/img/aaaaaaaaaaaaaaaaaaaaaaaa.png", width: 1, height: 1, alt: "Annotated", caption: "" },
           { src: "https://img.metascienceobservatory.org/img/bbbbbbbbbbbbbbbbbbbbbbbb.gif", width: 1, height: 1, alt: "x", caption: "blink" }],
};

test("loads the entry, asks for the missing PubPeer link, and replaces with the same bytes", async () => {
  const user = userEvent.setup();
  Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} });
  const fetchMock = vi.fn(async (u: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response(JSON.stringify({ id: "10.1--x", website: "w", page: "p", replaced: true }));
    if (u.includes("entry=")) return new Response(JSON.stringify(entry));
    // jsdom's own Blob (a fetch Response would hand back Node's, which jsdom's File cannot wrap).
    const gif = u.includes(".gif");
    return { ok: true, status: 200, blob: async () => new Blob([gif ? GIF : PNG], { type: gif ? "image/gif" : "image/png" }) } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<AddToWebsite project="p" item={item} exportBlob={async () => new Blob(["generated"])} onClose={() => {}} />);
  await user.click(screen.getByRole("button", { name: "edit what's on the website" }));
  await screen.findByText(/no PubPeer link yet/);
  expect((screen.getByPlaceholderText(/comment as posted/) as HTMLTextAreaElement).value).toBe("Figure 6 overlaps.");
  expect((screen.getByLabelText("caption of image 2") as HTMLInputElement).value).toBe("blink");
  const submit = screen.getByRole("button", { name: "replace on website" }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true); // no PubPeer link yet
  await user.type(screen.getByPlaceholderText(/pubpeer.com/), "https://pubpeer.com/publications/ABCDEF123456");
  await user.click(submit);
  await waitFor(() => expect(fetchMock.mock.calls.some(([, i]) => (i as RequestInit | undefined)?.method === "POST")).toBe(true));
  const form = (fetchMock.mock.calls.find(([, i]) => (i as RequestInit | undefined)?.method === "POST")![1] as RequestInit).body as FormData;
  expect(form.get("replace")).toBe("10.1--x");
  expect(form.get("pubpeerUrl")).toBe("https://pubpeer.com/publications/ABCDEF123456");
  expect(form.get("details")).toBe("[[image 1]]\n\nA close-up:\n\n[[image 2]]");
  const images = form.getAll("image") as Blob[];
  expect([...new Uint8Array(await images[0].arrayBuffer())]).toEqual([...PNG]);
  expect([...new Uint8Array(await images[1].arrayBuffer())]).toEqual([...GIF]);
  expect(form.getAll("caption")).toEqual(["", "blink"]);
});
