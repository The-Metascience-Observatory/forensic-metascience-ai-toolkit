// "Add to website…" passes which code produced the finding (the toolkit's finding_tools,
// docs/tool_stamp.md) to the findings publisher: an RNG screen's export, else the copy-paste run.
// A paper whose run cannot be read is still added, without tools.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const entries: Record<string, unknown>[] = [];
const toolCalls: string[][] = [];
let toolsAnswer: unknown = null;
vi.mock("@/lib/routeGuard", () => ({ guard: async () => null }));
vi.mock("@/lib/mutation", () => ({ rejectCrossOrigin: () => null }));
vi.mock("@/lib/auth", () => ({ identity: () => ({ name: "Dan Elton" }) }));
vi.mock("@/lib/workbench", () => ({ workbench: async () => ({ directory: process.env.TEST_PAPER_DIR }) }));
vi.mock("@/lib/python", () => ({
  repoRoot: () => process.cwd(),
  pyJson: async () => ({ doi: "10.1021/acsomega.5c12043" }),
  pyModuleJson: async (mod: string, args: string[]) => {
    if (mod.endsWith("finding_tools")) {
      toolCalls.push(args);
      if (toolsAnswer instanceof Error) throw toolsAnswer;
      return toolsAnswer;
    }
    return { title: "T", authors: ["Yang, A"], year: 2026, journal: "J" };
  },
}));
vi.mock("@/lib/publisher", async (orig) => ({
  ...(await orig<typeof import("@/lib/publisher")>()),
  publisherDir: () => "/x",
  publisherJson: async (_mod: string, args: string[]) => {
    entries.push(JSON.parse(fs.readFileSync(args[1], "utf8")));
    return { id: "10.1021--acsomega.5c12043", project: "p", page: "/p" };
  },
}));

import { POST } from "@/app/api/copypaste/website/route";

const TOOLS = { tools: [{ role: "detector", schema: "tool-stamp/1", tool: "rngdetect", version: "0.2.0",
  git_commit: "a".repeat(40), git_dirty: false, code_sha256: "b".repeat(64) }], run_id: "r_rng_1", run_at: "2026-12-01" };

beforeEach(() => { entries.length = 0; toolCalls.length = 0; process.env.TEST_PAPER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "paper-")); });
afterEach(() => { fs.rmSync(process.env.TEST_PAPER_DIR!, { recursive: true, force: true }); });

function post(project: string) {
  const form = new FormData();
  for (const [k, v] of Object.entries({ project, dir: "10.1021--acsomega.5c12043", summary: "Values match NumPy seed 42.",
    submitted: "2026-12-07" })) form.set(k, v);
  return POST(new Request("http://localhost/api/copypaste/website", { method: "POST", body: form }));
}

test("an RNG screen paper sends its RNG run's tools", async () => {
  toolsAnswer = TOOLS;
  expect((await post("rng_europepmc_screen")).status).toBe(200);
  expect(toolCalls).toEqual([[process.env.TEST_PAPER_DIR, "rng"]]);
  expect(entries[0].tools).toEqual(TOOLS);
});

test("a copy-paste paper reads its copy-paste run", async () => {
  toolsAnswer = TOOLS;
  await post("copypaste_full_pmc_v040");
  expect(toolCalls[0][1]).toBe("copy_paste");
});

test("no run, or an unreadable one: added without tools", async () => {
  toolsAnswer = { tools: null, reason: "no completed rng run recorded for this paper" };
  expect((await post("rng_europepmc_screen")).status).toBe(200);
  expect(entries[0].tools).toBeNull();
  toolsAnswer = new Error("python failed");
  expect((await post("rng_europepmc_screen")).status).toBe(200);
  expect(entries[1].tools).toBeNull();
});
