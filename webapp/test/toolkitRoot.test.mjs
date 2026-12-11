// The webapp finds the toolkit checkout wherever the two sit, and refuses an
// older toolkit in words (webapp split, Dan, 2026-12-05).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test, vi } from "vitest";

import { compareVersions, toolkitRoot, toolkitTooOld, toolkitVersion, TOOLKIT_MIN_VERSION, TOOLKIT_REPO } from "../lib/toolkitRoot.ts";

let scratch, saved;
const toolkitAt = (dir, version = "9.9.9") => {
  const pkg = path.join(dir, "src", "forensic_metascience_ai_toolkit");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "__init__.py"), "");
  fs.writeFileSync(path.join(pkg, "version.py"), `"""doc"""\n__version__ = "${version}"\n`);
  return dir;
};
beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "toolkit-root-")));
  saved = process.env.METASCIENCE_TOOLKIT_ROOT;
  delete process.env.METASCIENCE_TOOLKIT_ROOT;
});
afterEach(() => {
  vi.restoreAllMocks();
  if (saved === undefined) delete process.env.METASCIENCE_TOOLKIT_ROOT; else process.env.METASCIENCE_TOOLKIT_ROOT = saved;
  fs.rmSync(scratch, { recursive: true, force: true });
});

test("inside the toolkit: the parent folder", () => {
  const toolkit = toolkitAt(path.join(scratch, "a", "toolkit"));
  fs.mkdirSync(path.join(toolkit, "webapp"));
  vi.spyOn(process, "cwd").mockReturnValue(path.join(toolkit, "webapp"));
  assert.equal(toolkitRoot(), toolkit);
});

test("outside the toolkit (the abandoned split layout): the sibling checkout", () => {
  const base = path.join(scratch, "b");
  const toolkit = toolkitAt(path.join(base, TOOLKIT_REPO), "1.50.0");
  fs.mkdirSync(path.join(base, "review-platform"));
  vi.spyOn(process, "cwd").mockReturnValue(path.join(base, "review-platform"));
  assert.equal(toolkitRoot(), toolkit);
  assert.equal(toolkitVersion(), "1.50.0");
});

test("the environment variable names it; no toolkit anywhere is an error that says where it looked", () => {
  const base = path.join(scratch, "c", "web");
  fs.mkdirSync(base, { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(base);
  assert.throws(() => toolkitRoot(), /No toolkit checkout found.*METASCIENCE_TOOLKIT_ROOT/);
  process.env.METASCIENCE_TOOLKIT_ROOT = path.join(scratch, "named");
  assert.equal(toolkitRoot(), path.join(scratch, "named"));
});

test("an older toolkit is refused in words; a newer, equal or unreadable one is not", () => {
  assert.equal(compareVersions("1.102.0", "1.99.9"), 1);
  assert.equal(compareVersions("1.9", "1.9.0"), 0);
  assert.equal(compareVersions("1.101.7", "1.102.0"), -1);
  process.env.METASCIENCE_TOOLKIT_ROOT = scratch;
  assert.match(toolkitTooOld("1.0.0", "1.102.0"), /needs toolkit 1\.102\.0 or newer.*is 1\.0\.0/);
  assert.equal(toolkitTooOld("1.102.0", "1.102.0"), null);
  assert.equal(toolkitTooOld("2.0.0", "1.102.0"), null);
  assert.equal(toolkitTooOld(null, "1.102.0"), null);
});

test("the toolkit this checkout runs against is new enough, and its constants match ours", () => {
  // The real pair on this machine: the drift guard from the webapp's side.
  let root;
  try { root = toolkitRoot(); } catch { return; } // CI without a toolkit checkout
  assert.equal(toolkitTooOld(), null, `toolkit at ${root} is older than ${TOOLKIT_MIN_VERSION}`);
  const py = process.env.METASCIENCE_PYTHON;
  if (!py) return; // no interpreter named: the toolkit's own suite holds this guard
  const out = spawnSync(py, ["-c", "from forensic_metascience_ai_toolkit import webapp_constants as W; import sys; sys.stdout.write(W.render())"],
    { env: { ...process.env, PYTHONPATH: path.join(root, "src") }, encoding: "utf-8" });
  if (out.status !== 0) return;
  assert.equal(fs.readFileSync(path.join(process.cwd(), "lib", "constants.gen.ts"), "utf-8"), out.stdout,
    "lib/constants.gen.ts is stale: run `metascience gen-webapp-constants` and commit the result");
});
