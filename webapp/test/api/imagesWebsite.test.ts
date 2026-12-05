// The "add to website" route hands the finding to the findings publisher:
// a paper already shown is refused unless the request names the page it replaces.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const calls: { mod: string; args: string[]; entry?: unknown; png?: number }[] = [];
let answer: (args: string[]) => unknown;

vi.mock("@/lib/routeGuard", () => ({ guard: async () => null }));
vi.mock("@/lib/mutation", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/auth", () => ({ identity: () => ({ name: "Dan Elton" }) }));
vi.mock("@/lib/workbench", () => ({ workbench: async () => ({ directory: process.env.TEST_PAPER_DIR }) }));
vi.mock("@/lib/python", () => ({
  repoRoot: () => process.cwd(),
  pyJson: async () => ({ doi: "10.3892/ijo.2017.4015" }),
  // The citation lookup, then the publisher (module names say which).
  pyModuleJson: async (mod: string, args: string[]) => {
    if (!mod.startsWith("findings_publisher.")) return { title: "T", authors: ["Yang, A"], year: 2017, journal: "J" };
    const call: (typeof calls)[number] = { mod, args };
    if (args[0] === "add") {
      call.entry = JSON.parse(fs.readFileSync(args[1], "utf8"));
      call.png = fs.readFileSync(args[2])[32];
    }
    calls.push(call);
    return answer(args);
  },
}));

import { GET, POST } from "@/app/api/images/website/route";

let site: string;
const ID = "10.3892--ijo.2017.4015";
const png = (tag: number) => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3]);
  b[32] = tag; return b;
};

beforeEach(() => {
  calls.length = 0;
  site = fs.mkdtempSync(path.join(os.tmpdir(), "site-"));
  process.env.METASCIENCE_WEBSITE_DIR = site;
  process.env.TEST_PAPER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paper-"));
  // The website buttons work only beside a findings publisher (lib/publisher.ts).
  fs.mkdirSync(path.join(site, "publisher", "findings_publisher"), { recursive: true });
  fs.writeFileSync(path.join(site, "publisher", "findings_publisher", "__init__.py"), "");
  answer = (args) => args.includes("--replace")
    ? { id: ID, doi: "10.3892/ijo.2017.4015", page: `/papers/${ID}`, replaced: true }
    : { exists: ID, doi: "10.3892/ijo.2017.4015" };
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

test("a paper already on the website is refused with its page id", async () => {
  const r = await post();
  expect(r.status).toBe(409);
  expect(await r.json()).toMatchObject({ code: "exists", id: ID });
});

test("the publisher gets the entry, the figure and the reviewer, and its temporary files are removed", async () => {
  const r = await post({ replace: ID });
  expect(r.status).toBe(200);
  expect(await r.json()).toMatchObject({ id: ID, replaced: true, website: site });
  const add = calls[0];
  expect(add.mod).toBe("findings_publisher.image_finding");
  expect(add.args.slice(3)).toEqual(["--who", "Dan Elton", "--replace", ID]);
  expect(add.entry).toMatchObject({ doi: "10.3892/ijo.2017.4015", summary: "new comment", submitted: "2026-11-29",
    pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456", images: [{ width: 4, height: 3 }] });
  expect(add.png).toBe(2);
  expect(fs.existsSync(add.args[1])).toBe(false);
});

test("more images and a write-up go to the publisher in order, the figure keeping its alt text", async () => {
  const form = new FormData();
  for (const [k, v] of Object.entries({ project: "p", dir: "d", summary: "c", submitted: "2026-11-29", replace: ID,
    pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456", alt: "Annotated Figure 2", figure: "1",
    details: "Intro\n\n[[image 1]]\n\n[[image 2]]" })) form.set(k, v);
  form.append("image", new Blob([png(7)], { type: "image/png" }), "a.png"); form.append("caption", " the  original ");
  form.append("image", new Blob([png(2)], { type: "image/png" }), "summary.png"); form.append("caption", "");
  const r = await POST(new Request("http://localhost/api/images/website", { method: "POST", body: form }));
  expect(r.status).toBe(200);
  const add = calls[0];
  expect(add.args.slice(2, 5)).toEqual([expect.stringMatching(/image-1\.png$/), expect.stringMatching(/image-2\.png$/), "--who"]);
  expect(add.png).toBe(7);
  expect(add.entry).toMatchObject({ details_md: "Intro\n\n[[image 1]]\n\n[[image 2]]",
    images: [{ caption: "the original", alt: "Image added by the reviewer." }, { alt: "Annotated Figure 2" }] });
  expect((add.entry as { images: object[] }).images[1]).not.toHaveProperty("caption");
});

test("a refusal or failure from the publisher is passed on", async () => {
  answer = () => ({ refused: "not a DOI" });
  expect((await post()).status).toBe(400);
  answer = () => ({ error: "The finding was not added: no key file" });
  const r = await post();
  expect(r.status).toBe(500);
  expect((await r.json()).error).toMatch(/no key file/);
});

test("the list of papers on the website comes from the publisher", async () => {
  answer = () => ({ exported: [{ doi: "10.1/X", id: "10.1--x", pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456#null" }] });
  const listed = await (await GET(new Request("http://localhost/api/images/website"))).json();
  expect(listed).toEqual({ exported: [{ doi: "10.1/x", id: "10.1--x", pubpeerUrl: "https://pubpeer.com/publications/ABCDEF123456" }] });
});

test("without a findings publisher the website buttons' route is closed", async () => {
  fs.rmSync(path.join(site, "publisher"), { recursive: true, force: true });
  expect((await post()).status).toBe(404);
  expect(calls).toEqual([]);
  const listed = await (await GET(new Request("http://localhost/api/images/website"))).json();
  expect(listed).toEqual({ exported: [], enabled: false });
});

test("the website project comes from the form, else from the review project, and an unknown one is refused", async () => {
  await post({ replace: ID });
  expect((calls[0].entry as { project?: string }).project).toBe("misc-within-paper-image-scans");
  await post({ replace: ID, project: "Retraction watch authors list first batch" });
  expect((calls[1].entry as { project?: string }).project).toBe("authors-with-retractions-scan");
  await post({ replace: ID, project: "Retraction watch authors list first batch", websiteProject: "misc-within-paper-image-scans" });
  expect((calls[2].entry as { project?: string }).project).toBe("misc-within-paper-image-scans");
  const r = await post({ replace: ID, websiteProject: "some-other-project" });
  expect(r.status).toBe(400);
  expect(calls.length).toBe(3);
});
