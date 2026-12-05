// "Mark selection as False positive" sends the selection in batches because
// hosted mode refuses a write body over MAX_WRITE_BODY. On 2026-12-02 a
// 1,400-row selection was refused whole ("Nothing was saved; the selection is
// unchanged. Request is too large"). This pins that one batch of the LONGEST
// ids seen in a real project still passes `withReviewer`'s cap.
import { test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const HOOK = path.join(import.meta.dirname, "../app/project/[project]/images/useBulkReview.ts");

test("a full selection batch fits under the hosted write cap", async () => {
  const batch = Number(/export const BULK_SELECTION_BATCH = (\d+);/.exec(fs.readFileSync(HOOK, "utf8"))?.[1]);
  assert.ok(batch > 0, "BULK_SELECTION_BATCH not found");
  const { MAX_WRITE_BODY } = await import("../lib/auth.ts");
  // 106 characters as JSON, the longest {run, id} in the Retraction Watch
  // project; padded further so a somewhat longer DOI still fits.
  const item = { run: "ar_" + "f".repeat(32), id: "within:10.1016--j.canlet.2025.217964:IMGDUP-11" + "x".repeat(30) };
  const body = { project: "Retraction watch authors list first batch", decision: "false_positive",
    reviewer: "A Reviewer With A Long Name", items: Array.from({ length: batch }, () => item) };
  // `withReviewer` applies the cap only to a hosted identity, so compare
  // directly (it measures the same JSON.stringify of the body).
  assert.ok(JSON.stringify(body).length < MAX_WRITE_BODY, `${batch} rows exceed the cap`);
  // ...and the cap is real: the unbatched 1,400-row selection is refused.
  const whole = { ...body, items: Array.from({ length: 1400 }, () => item) };
  assert.ok(JSON.stringify(whole).length > MAX_WRITE_BODY);
});
