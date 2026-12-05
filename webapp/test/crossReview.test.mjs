import { test } from "vitest";
import assert from "node:assert/strict";
import { IMAGE_DECISIONS } from "../lib/constants.gen.ts";
import { CROSS_DECISIONS, DECISIONS, decisionLabel, decisionsForItem } from "../lib/images/labels.ts";
import { DEFAULT_FILTER, restoreFilter } from "../lib/images/filters.ts";
import { articleTypeLabel, crossFacts, crossLabels, isNoticeType, triageCategoryLabel,
         triageOpinions } from "../lib/images/crossContext.ts";
import { paperPaneLayout, readsAsXml } from "../lib/images/crossLayout.ts";

const panel = (dir, role = "pmc_render", extra = {}) => ({
  uid: `pmc_figures:pmc:${dir}.jpg`, paper_dir: dir, image: `pmc_figures/${dir}.jpg`, placements: [],
  figure_label: "Figure 1", caption_key: null, caption: null,
  document: { id: "d", path: `pmc_figures/${dir}.jpg`, role, status: "ok" }, ...extra });
const cross = (a, b, papers) => ({ id: "x", run_id: "r", kind: "cross", detector_kind: "cross_paper_image_reuse",
  paper: papers[0], papers, panels: [a, b], targets: [] });

test("cross-paper reasons: generated, labelled, keyed without collision, cross items only", () => {
  const reasons = ["false_positive_version", "false_positive_credited", "false_positive_furniture", "false_positive_own_earlier"];
  assert.deepEqual(CROSS_DECISIONS.map(([key]) => key), reasons);
  for (const key of reasons) assert.ok(IMAGE_DECISIONS.includes(key), `${key} is not in review_io.IMAGE_DECISIONS`);
  assert.deepEqual(CROSS_DECISIONS.map(([, key]) => key), ["p", "r", "f", "e"]);
  // Keys the item page and the comparator already take.
  const taken = [...DECISIONS.map(([, k]) => k), ..."jknabBsov -_=+".split("")];
  for (const [, key] of CROSS_DECISIONS) assert.ok(!taken.includes(key), `key ${key} is already used`);
  const all = decisionsForItem({ kind: "cross" });
  assert.equal(all.length, DECISIONS.length + 4);
  assert.equal(new Set(all.map(([, k]) => k)).size, all.length);
  assert.deepEqual(decisionsForItem({ kind: "within" }), DECISIONS);
  assert.deepEqual(decisionsForItem(null), DECISIONS);
  // Every generated image decision has a button on a cross item.
  assert.deepEqual([...all.map(([k]) => k)].sort(), [...IMAGE_DECISIONS].sort());
  assert.match(decisionLabel("false_positive_credited"), /credited or permitted/);
  assert.equal(decisionLabel("true_issue"), "True issue");
  assert.equal(decisionLabel("something_new"), "something_new");
});

test("queue default shows unscreened corpus items: result status all, missing judgments included", () => {
  assert.equal(DEFAULT_FILTER.verdict, "all");
  assert.ok(DEFAULT_FILTER.judgments.includes("missing"));
  assert.equal(restoreFilter(null).verdict, "all");
  assert.equal(restoreFilter({ verdict: "bogus" }).verdict, "all");
  // A reviewer's own saved choice is kept.
  assert.equal(restoreFilter({ verdict: "unexplained" }).verdict, "unexplained");
});

test("paper pane layout: two articles only when both cross-paper sides read as XML", () => {
  const a = panel("PMC1"), b = panel("PMC2");
  const papers = [{ dir: "PMC1" }, { dir: "PMC2" }];
  assert.equal(paperPaneLayout(cross(a, b, papers)), "two_articles");
  assert.equal(readsAsXml(cross(a, b, papers), a), true);
  // A PDF on either side keeps the single pane that follows the selected side.
  assert.equal(paperPaneLayout(cross(a, b, [{ dir: "PMC1", pdf: "PMC1.pdf" }, { dir: "PMC2" }])), "single");
  assert.equal(paperPaneLayout(cross(a, panel("PMC2", "main", { document: { id: "d", path: "PMC2.pdf", role: "main", status: "ok" } }), papers)), "single");
  // A side whose document cannot be located in an article (a supplement member).
  assert.equal(paperPaneLayout(cross(a, panel("PMC2", "supplement"), papers)), "single");
  // Within-paper items, one-panel items and one paper on both sides.
  assert.equal(paperPaneLayout({ ...cross(a, b, papers), kind: "within" }), "single");
  assert.equal(paperPaneLayout({ ...cross(a, b, papers), panels: [a] }), "single");
  assert.equal(paperPaneLayout(cross(a, panel("PMC1"), [{ dir: "PMC1" }])), "single");
});

test("cross context: one line per recorded fact, absence is never printed as no", () => {
  assert.deepEqual(crossFacts(undefined), []);
  assert.deepEqual(crossFacts({}), []);
  const facts = crossFacts({ shared_surnames: ["Li", "Wang"], same_journal: false, journals: ["J One", "J Two"],
    years: [2019, null], article_types: ["research-article", "correction"], related_article_link: true,
    cites_other: null, labels: ["same_authors"], byte_identical: true });
  const by = Object.fromEntries(facts.map((f) => [f.key, f]));
  assert.equal(by.authors.text, "Shared author surnames: Li, Wang");
  assert.equal(by.journal.text, "Journals: A J One · B J Two");
  assert.equal(by.years.text, "Years: A 2019 · B not recorded");
  assert.equal(by.types.text, "Article types: A Research article · B Correction");
  assert.equal(by.types.highlight, true);
  assert.equal(by.related.highlight, true);
  assert.equal(by.cites.text, "Citation between them not checked");
  assert.equal(by.bytes.text, "Byte-identical image files");
  const plain = Object.fromEntries(crossFacts({ shared_surnames: [], same_journal: true, journals: ["J", "J"],
    article_types: ["research-article", "research-article"], related_article_link: false, cites_other: false,
    byte_identical: false }).map((f) => [f.key, f]));
  assert.equal(plain.authors.text, "No shared author surnames");
  assert.equal(plain.journal.text, "Same journal: J");
  assert.equal(plain.types.highlight, false);
  assert.equal(plain.cites.text, "Neither cites the other");
  assert.equal(crossFacts({ cites_other: true })[0].text, "One cites the other");
  assert.deepEqual(crossLabels({ labels: ["a", "", 3, "b"] }), ["a", "b"]);
  assert.equal(isNoticeType("retraction"), true);
  assert.equal(isNoticeType("research-article"), false);
  assert.equal(articleTypeLabel("review-article"), "Review article");
});

test("model triage: plain-word categories, unknown ones shown as stored", () => {
  assert.equal(triageCategoryLabel("possible_improper_reuse"), "Possible improper re-use");
  assert.equal(triageCategoryLabel("look_alike_not_same_image"), "Look-alike, not the same image");
  assert.equal(triageCategoryLabel("brand_new_class"), "brand new class");
  assert.equal(triageCategoryLabel(""), "No category recorded");
  assert.deepEqual(triageOpinions(null), []);
  assert.equal(triageOpinions([{ model: "m", category: "cannot_tell", confidence: "low", reason: "r" }, {}, null]).length, 1);
});
