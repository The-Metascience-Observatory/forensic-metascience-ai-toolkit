import { test } from "vitest";
import assert from "node:assert/strict";
import { paperFilter, restoreFilter } from "../lib/images/filters.ts";
import { queueHref } from "../lib/images/urls.ts";

test("the paper filter searches the folder and hides nothing else, and survives a reload", () => {
  const f = paperFilter("10.1007--s00701-012-1433-y");
  assert.equal(f.q, "10.1007--s00701-012-1433-y");
  assert.equal(f.verdict, "all");
  assert.equal(f.text_context, "include");
  assert.equal(f.undecided, false);
  // Automatically cleared findings are not listed, as "(k/N)" does not count them.
  assert.ok(!f.judgments?.includes("automatic_clearance"));
  assert.ok(f.judgments?.includes("innocuous") && f.judgments.includes("missing"));
  assert.deepEqual(restoreFilter(JSON.parse(JSON.stringify(f))), f);
});

test("queue link carries the paper only when given", () => {
  assert.equal(queueHref("RW 1", "latest"), "/project/RW%201/images?run=latest");
  assert.equal(queueHref("RW 1", "latest", "a--b"), "/project/RW%201/images?run=latest&paper=a--b");
});
