// "Get emails" (Dan, 2026-12-04): the job is told to stop after the addresses.
import { test } from "vitest";
import assert from "node:assert/strict";
import { jobArgv } from "../lib/paperDrafts.ts";

const base = { kind: "email", authors: [], who: "Dan", repoUrl: "", repoVisibility: "", contactsDir: "/p", exclude: [] };

test("Get emails passes --addresses-only; a normal draft does not", () => {
  assert.ok(jobArgv("/p/x", { ...base, addressesOnly: true }).includes("--addresses-only"));
  assert.ok(!jobArgv("/p/x", base).includes("--addresses-only"));
  assert.ok(!jobArgv("/p/x", { ...base, kind: "pubpeer", addressesOnly: true }).includes("--addresses-only"));
});
