// The "add to website" route: a paper already on the page is refused unless the
// request names the entry it replaces; a replace keeps the id and position.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@/lib/routeGuard", () => ({ guard: async () => null }));
vi.mock("@/lib/mutation", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/workbench", () => ({ workbench: async () => ({ directory: process.env.TEST_PAPER_DIR }) }));
vi.mock("@/lib/python", () => ({
  pyJson: async () => ({ doi: "10.3892/ijo.2017.4015" }),
  pyModuleJson: async () => ({ title: "T", authors: ["Yang, A"], year: 2017, journal: "J" }),
}));

import { GET, POST } from "@/app/api/images/website/route";
import { FINDINGS_JSON, IMAGE_DIR } from "@/lib/websiteFinding";

let site: string;
const png = (tag: number) => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3]);
  b[32] = tag; return b;
};
const findings = () => JSON.parse(fs.readFileSync(path.join(site, FINDINGS_JSON), "utf8"));

beforeEach(() => {
  site = fs.mkdtempSync(path.join(os.tmpdir(), "site-"));
  process.env.METASCIENCE_WEBSITE_DIR = site;
  process.env.TEST_PAPER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paper-"));
  fs.mkdirSync(path.dirname(path.join(site, FINDINGS_JSON)), { recursive: true });
  fs.mkdirSync(path.join(site, IMAGE_DIR), { recursive: true });
  // The website buttons work only beside a findings publisher (lib/publisher.ts).
  fs.mkdirSync(path.join(site, "publisher", "findings_publisher"), { recursive: true });
  fs.writeFileSync(path.join(site, "publisher", "findings_publisher", "__init__.py"), "");
  fs.writeFileSync(path.join(site, IMAGE_DIR, "yang-2017.png"), png(1));
  fs.writeFileSync(path.join(site, FINDINGS_JSON), JSON.stringify([
    { id: "other-2020", doi: "10.1/other" },
    { id: "yang-2017", doi: "10.3892/IJO.2017.4015", summary: "old", pubpeerUrl: "https://pubpeer.com/publications/OLD" },
  ]));
});
afterEach(() => { fs.rmSync(site, { recursive: true, force: true }); delete process.env.METASCIENCE_WEBSITE_DIR; });

function post(extra: Record<string, string> = {}) {
  const form = new FormData();
  const fields = { project: "p", dir: "d", summary: "new comment", submitted: "2026-11-29",
    pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456", ...extra };
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  form.set("image", new Blob([png(2)], { type: "image/png" }), "summary.png");
  return POST(new Request("http://localhost/api/images/website", { method: "POST", body: form }));
}

test("a paper already on the website is refused with its id", async () => {
  const r = await post();
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ code: "exists", id: "yang-2017" });
  expect(findings()[1].summary).toBe("old");
});

test("a replace naming another id is refused too", async () => {
  expect((await post({ replace: "other-2020" })).status).toBe(409);
  expect(findings()[1].summary).toBe("old");
});

test("replacing overwrites the entry in place and its image", async () => {
  const r = await post({ replace: "yang-2017" });
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ id: "yang-2017", replaced: true });
  const after = findings();
  expect(after.map((f: { id: string }) => f.id)).toEqual(["other-2020", "yang-2017"]);
  expect(after[1]).toMatchObject({ summary: "new comment", pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456" });
  expect(fs.readFileSync(path.join(site, IMAGE_DIR, "yang-2017.png"))[32]).toBe(2);
});

test("without a findings publisher the website buttons' route is closed", async () => {
  fs.rmSync(path.join(site, "publisher"), { recursive: true, force: true });
  expect((await post()).status).toBe(404);
  expect(findings()[1].summary).toBe("old");
  const listed = await (await GET(new Request("http://localhost/api/images/website"))).json();
  expect(listed).toEqual({ exported: [], enabled: false });
});
