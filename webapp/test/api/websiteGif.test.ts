// Blink GIFs (two panels alternating) go to the website as GIFs, animation
// intact; only the PNG/GIF kind is read from the bytes (Dan, 2026-12-04).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { gifSize, websiteImageInfo } from "@/lib/imageSize";

const sent: { files: string[]; bytes: Buffer[] }[] = [];

vi.mock("@/lib/routeGuard", () => ({ guard: async () => null }));
vi.mock("@/lib/mutation", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/auth", () => ({ identity: () => ({ name: "Dan Elton" }) }));
vi.mock("@/lib/workbench", () => ({ workbench: async () => ({ directory: process.env.TEST_PAPER_DIR }) }));
vi.mock("@/lib/python", () => ({
  repoRoot: () => process.cwd(),
  pyJson: async () => ({ doi: "10.3892/ijo.2017.4015" }),
  pyModuleJson: async (mod: string, args: string[]) => {
    if (!mod.startsWith("findings_publisher.")) return { title: "T", authors: ["Yang, A"], year: 2017, journal: "J" };
    const files = args.slice(2, args.indexOf("--who"));
    sent.push({ files, bytes: files.map((f) => fs.readFileSync(f)) });
    return { id: "x", doi: "10.3892/ijo.2017.4015", page: "/papers/x" };
  },
}));

import { POST } from "@/app/api/images/website/route";

// A 2-frame 3x2 GIF header is enough: only the signature and the size are read.
const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.from([3, 0, 2, 0]), Buffer.from("rest-of-the-animation")]);
const png = (() => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3]);
  return b;
})();

let site: string;
beforeEach(() => {
  sent.length = 0;
  site = fs.mkdtempSync(path.join(os.tmpdir(), "site-"));
  process.env.METASCIENCE_WEBSITE_DIR = site;
  process.env.TEST_PAPER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paper-"));
  fs.mkdirSync(path.join(site, "publisher", "findings_publisher"), { recursive: true });
  fs.writeFileSync(path.join(site, "publisher", "findings_publisher", "__init__.py"), "");
});
afterEach(() => { fs.rmSync(site, { recursive: true, force: true }); delete process.env.METASCIENCE_WEBSITE_DIR; });

test("GIF and PNG sizes are read from their headers; other files are refused", () => {
  expect(gifSize(gif)).toEqual({ width: 3, height: 2 });
  expect(websiteImageInfo(gif)).toEqual({ ext: "gif", width: 3, height: 2 });
  expect(websiteImageInfo(png)).toEqual({ ext: "png", width: 4, height: 3 });
  expect(websiteImageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0]))).toBeNull();
});

test("a GIF in the write-up reaches the publisher as a .gif, byte for byte", async () => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ project: "p", dir: "d", summary: "c", submitted: "2026-12-04",
    pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456", figure: "0", details: "[[image 1]]\n\n[[image 2]]" })) form.set(k, v);
  form.append("image", new Blob([png], { type: "image/png" }), "summary.png"); form.append("caption", "");
  form.append("image", new Blob([gif], { type: "image/gif" }), "image-2.png"); form.append("caption", "blink");
  const r = await POST(new Request("http://localhost/api/images/website", { method: "POST", body: form }));
  expect(r.status).toBe(200);
  expect(sent[0].files).toEqual([expect.stringMatching(/image-1\.png$/), expect.stringMatching(/image-2\.gif$/)]);
  expect(sent[0].bytes[1].equals(gif)).toBe(true);
});
