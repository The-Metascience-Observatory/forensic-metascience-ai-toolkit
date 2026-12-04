// @vitest-environment jsdom
import { test } from "vitest";
import assert from "node:assert/strict";
import { render } from "@testing-library/react";
import { DEFAULT_FILTER, SIGNAL_BANDS, filterQuery, restoreFilter } from "../lib/images/filters";
import { QUEUE_SORTS, cycleQueueSort, queueSortFirst } from "../lib/images/sort";
import { SignalChip, signalText, signalTitle } from "../app/images/SignalChip";

test("priority is the default order and the band filter is off by default", () => {
  assert.equal(DEFAULT_FILTER.sort, "signal");
  assert.equal(DEFAULT_FILTER.band, "all");
  assert.equal(queueSortFirst("signal"), "asc");
  assert.equal(QUEUE_SORTS[0][0], "signal");
  // First click on the priority header reads P1 first; the second reverses.
  assert.deepEqual(cycleQueueSort({ sort: "score", direction: "desc" }, "signal"), { sort: "signal", direction: "asc" });
  assert.deepEqual(cycleQueueSort({ sort: "signal", direction: "asc" }, "signal"), { sort: "signal", direction: "desc" });
});

test("a saved band is restored; anything else is no restriction", () => {
  assert.deepEqual(SIGNAL_BANDS.map(([b]) => b), ["P1", "P2", "unscored", "P3", "P4"]);
  assert.equal(restoreFilter({ ...DEFAULT_FILTER, band: "P2" }).band, "P2");
  assert.equal(restoreFilter({ ...DEFAULT_FILTER, band: "unscored" }).band, "unscored");
  assert.equal(restoreFilter({ ...DEFAULT_FILTER, band: "P9" }).band, "all");
  assert.equal(restoreFilter({ ...DEFAULT_FILTER, band: 1 }).band, "all");
  // A filter saved before bands existed keeps its own order and gains no restriction.
  const old = restoreFilter({ verdict: "all", kind: "all", sort: "triage", direction: "asc" });
  assert.equal(old.sort, "triage");
  assert.equal(old.band, "all");
  assert.equal(filterQuery({ ...DEFAULT_FILTER, band: "P1" }).band, "P1");
});

test("the chip names the band and P; unscored is never shown as low, and no store is a dash", () => {
  assert.equal(signalText({ band: "P1", p: 0.3422 }), "P1 · 0.34");
  assert.equal(signalText({ band: "unscored", p: null }), "unscored");
  assert.match(signalTitle({ band: "unscored", p: null }), /between P2 and P3, never last/);
  const title = signalTitle({ band: "P2", p: 0.2, signal: "moderate", concern: "high", reasons: ["abs_rotation raises the signal (+0.78)"] });
  assert.match(title, /Signal moderate · concern high/);
  assert.match(title, /abs_rotation raises/);
  assert.match(title, /not a judgment/);
  const { container, rerender } = render(<SignalChip signal={{ band: "P4", p: 0.01 }} />);
  assert.equal(container.querySelector("[data-signal-band]")?.getAttribute("data-signal-band"), "P4");
  assert.ok(!container.innerHTML.includes("sev-consistent"), "a low band is not coloured as clean");
  rerender(<SignalChip signal={null} />);
  assert.equal(container.textContent, "—");
});
