// "Add to website…" on an RNG screen paper goes to that screen's own website cards
// (lib/websiteCards.ts, Dan 2026-12-07); a card of another screen is refused.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const calls: string[][] = [];
vi.mock("@/lib/routeGuard", () => ({ guard: async () => null }));
vi.mock("@/lib/mutation", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/auth", () => ({ identity: () => ({ name: "Dan Elton" }) }));
vi.mock("@/lib/workbench", () => ({ workbench: async () => ({ directory: process.env.TEST_PAPER_DIR }) }));
vi.mock("@/lib/python", () => ({
  repoRoot: () => process.cwd(),
  pyJson: async () => ({ doi: "10.1021/acsomega.5c12043" }),
  pyModuleJson: async () => ({ title: "T", authors: ["Yang, A"], year: 2026, journal: "J" }),
}));
vi.mock("@/lib/publisher", async (orig) => ({
  ...(await orig<typeof import("@/lib/publisher")>()),
  publisherDir: () => "/x",
  publisherJson: async (_mod: string, args: string[]) => {
    calls.push(args);
    const i = args.indexOf("--project");
    return { id: "10.1021--acsomega.5c12043", project: args[i + 1].split(",")[0], page: "/p" };
  },
}));

import { POST } from "@/app/api/copypaste/website/route";
import { websiteCards } from "@/lib/websiteCards";

beforeEach(() => { calls.length = 0; process.env.TEST_PAPER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paper-")); });
afterEach(() => { fs.rmSync(process.env.TEST_PAPER_DIR!, { recursive: true, force: true }); });

function post(fields: Record<string, string>) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ dir: "10.1021--acsomega.5c12043", summary: "Values match NumPy seed 42.",
    submitted: "2026-12-07", ...fields })) form.set(k, v);
  return POST(new Request("http://localhost/api/copypaste/website", { method: "POST", body: form }));
}
const projectArg = () => calls[0][calls[0].indexOf("--project") + 1];

test("the review projects' cards", () => {
  expect(websiteCards("rng_europepmc_screen")).toEqual(["europepmc-supplements-rng", "europepmc-tables-rng"]);
  expect(websiteCards("rng_europepmc_screen_pdfs")).toEqual(["europepmc-pdfs-rng"]);
  expect(websiteCards("copypaste_full_pmc_v040")).toEqual(["europepmc-supplementary-files-scan"]);
});

test("no card chosen: the publisher gets every card of the screen, first as the default", async () => {
  const res = await post({ project: "rng_europepmc_screen" });
  expect(res.status).toBe(200);
  expect(projectArg()).toBe("europepmc-supplements-rng,europepmc-tables-rng");
  expect((await res.json()).card).toBe("europepmc-supplements-rng");
});

test("a chosen card is passed on; the PDF screen has its own card", async () => {
  await post({ project: "rng_europepmc_screen", websiteProject: "europepmc-tables-rng" });
  expect(projectArg()).toBe("europepmc-tables-rng");
  calls.length = 0;
  await post({ project: "rng_europepmc_screen_pdfs" });
  expect(projectArg()).toBe("europepmc-pdfs-rng");
});

test("a card of another screen is refused before anything runs", async () => {
  const res = await post({ project: "rng_europepmc_screen_pdfs", websiteProject: "europepmc-supplementary-files-scan" });
  expect(res.status).toBe(400);
  expect(calls).toEqual([]);
});
