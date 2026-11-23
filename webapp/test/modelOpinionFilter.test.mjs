import { test } from "vitest";
import assert from "node:assert/strict";
import { DEFAULT_FILTER, filterQuery, restoreFilter, toggleModelOpinion } from "../lib/images/filters.ts";
import { NOT_SCREENED, TRIAGE_CATEGORIES_V2, modelOpinionOptions, modelOpinionSummary,
         triageCategoryLabel } from "../lib/images/crossContext.ts";

test("model opinion filter state: off by default, toggled per category, restored from a saved filter", () => {
  assert.deepEqual(DEFAULT_FILTER.model_opinions, []);
  assert.deepEqual(restoreFilter(null).model_opinions, []);
  assert.deepEqual(restoreFilter({ ...DEFAULT_FILTER }).model_opinions, []);
  let chosen = toggleModelOpinion(undefined, "possible_improper_reuse", true);
  chosen = toggleModelOpinion(chosen, "cannot_tell", true);
  chosen = toggleModelOpinion(chosen, "cannot_tell", true);
  assert.deepEqual(chosen, ["possible_improper_reuse", "cannot_tell"]);
  assert.deepEqual(toggleModelOpinion(chosen, "possible_improper_reuse", false), ["cannot_tell"]);
  // What localStorage holds comes back as it was saved...
  const saved = JSON.parse(JSON.stringify({ ...DEFAULT_FILTER, model_opinions: chosen }));
  assert.deepEqual(restoreFilter(saved), { ...DEFAULT_FILTER, model_opinions: chosen });
  // ...and a malformed value never becomes an invisible restriction.
  assert.deepEqual(restoreFilter({ model_opinions: ["cannot_tell", "cannot_tell", 3, "Bad Value", "", "x,y"] }).model_opinions, ["cannot_tell"]);
  assert.deepEqual(restoreFilter({ model_opinions: "cannot_tell" }).model_opinions, []);
  // The adjudicator filter is untouched by any of this.
  assert.deepEqual(restoreFilter(saved).judgments, DEFAULT_FILTER.judgments);
});

test("model opinion filter: URL round trip to the service", () => {
  const query = filterQuery({ ...DEFAULT_FILTER, model_opinions: ["possible_improper_reuse", "cannot_tell"] });
  const url = new URL(`http://x/api/images?${new URLSearchParams({ project: "p", ...query })}`);
  assert.equal(url.searchParams.get("model_opinions"), '["possible_improper_reuse","cannot_tell"]');
  assert.deepEqual(JSON.parse(url.searchParams.get("model_opinions")), ["possible_improper_reuse", "cannot_tell"]);
  assert.equal(url.searchParams.get("judgments"), '["issue","unresolved","missing"]');
  assert.equal(url.searchParams.get("verdict"), "all");
  // Off is sent as an empty list, which the service reads as no restriction.
  assert.equal(filterQuery(DEFAULT_FILTER).model_opinions, "[]");
  assert.equal("x" in filterQuery({ x: undefined }), false);
});

test("model opinion labels: v2 in plain words, v1 still readable, not screened named", () => {
  assert.deepEqual(Object.fromEntries(TRIAGE_CATEGORIES_V2), {
    possible_improper_reuse: "Possible improper re-use", cannot_tell: "Cannot tell",
    look_alike_not_same_image: "Look-alike, not the same image", furniture_or_template: "Furniture or template",
    version_or_correction: "Version or correction", credited_reproduction: "Credited reproduction",
    own_earlier_figure: "Own earlier figure" });
  assert.equal(triageCategoryLabel(NOT_SCREENED), "Not screened");
  assert.equal(triageCategoryLabel("shared_furniture_or_template"), "Shared furniture or template");
  assert.equal(triageCategoryLabel("legitimate_repeat"), "Legitimate repeat");
  assert.equal(triageCategoryLabel("some_future_class"), "some future class");
  assert.equal(modelOpinionSummary([]), "Any");
  assert.equal(modelOpinionSummary(undefined), "Any");
  assert.equal(modelOpinionSummary(["cannot_tell", "not_screened"]), "Cannot tell, Not screened");
});

test("model opinion options: v2, not screened, then whatever else the run or the reviewer holds", () => {
  const values = (counts, selected) => modelOpinionOptions(counts, selected).map(([value]) => value);
  const v2 = TRIAGE_CATEGORIES_V2.map(([value]) => value);
  assert.deepEqual(values(undefined, undefined), [...v2, "not_screened"]);
  assert.deepEqual(values({ cannot_tell: 3, legitimate_repeat: 2, not_screened: 9 }, ["zzz_saved"]),
    [...v2, "not_screened", "legitimate_repeat", "zzz_saved"]);
  assert.deepEqual(modelOpinionOptions({ legitimate_repeat: 1 }, []).at(-1), ["legitimate_repeat", "Legitimate repeat"]);
});
