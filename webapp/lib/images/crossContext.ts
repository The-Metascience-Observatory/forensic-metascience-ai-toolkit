/** Wording for the cross-paper context strip: the scan's facts about the two
 *  papers and the models' opinions, as short lines. Pure, so the strip's
 *  wording is testable without rendering. */
import type { CrossContext, ModelTriage } from "@/lib/types/images";

/** The value the queue stores for an item no model has given an opinion on. */
export const NOT_SCREENED = "not_screened";

/** The current (v2, `reuse-scan-triage-v2`) categories, in the order the
 *  queue's Model opinion filter lists them. */
export const TRIAGE_CATEGORIES_V2: [string, string][] = [
  ["possible_improper_reuse", "Possible improper re-use"],
  ["cannot_tell", "Cannot tell"],
  ["look_alike_not_same_image", "Look-alike, not the same image"],
  ["furniture_or_template", "Furniture or template"],
  ["version_or_correction", "Version or correction"],
  ["credited_reproduction", "Credited reproduction"],
  ["own_earlier_figure", "Own earlier figure"],
];

export const TRIAGE_CATEGORIES: Record<string, string> = {
  ...Object.fromEntries(TRIAGE_CATEGORIES_V2),
  // v1 names, which items triaged before the sidecar still carry.
  shared_furniture_or_template: "Shared furniture or template",
  legitimate_repeat: "Legitimate repeat",
  [NOT_SCREENED]: "Not screened",
};

/** The Model opinion filter's choices: the v2 categories, "Not screened",
 *  then any other category the run actually holds or the reviewer has
 *  selected (a v1 name on an item the sidecar did not replace), so no stored
 *  value is unreachable and no saved choice is invisible. */
export function modelOpinionOptions(counts: Record<string, number> | undefined,
                                    selected: string[] | undefined): [string, string][] {
  const known = [...TRIAGE_CATEGORIES_V2.map(([value]) => value), NOT_SCREENED];
  const extra = [...new Set([...Object.keys(counts || {}), ...(selected || [])])]
    .filter((value) => !known.includes(value)).sort();
  return [...known, ...extra].map((value) => [value, triageCategoryLabel(value)]);
}

/** The dropdown's one-line summary: the chosen labels, or "Any". */
export function modelOpinionSummary(selected: string[] | undefined): string {
  return (selected || []).map((value) => triageCategoryLabel(value)).join(", ") || "Any";
}

/** An unknown category is shown as stored (underscores to spaces), never dropped. */
export function triageCategoryLabel(category: string | null | undefined): string {
  const value = String(category || "").trim();
  if (!value) return "No category recorded";
  return TRIAGE_CATEGORIES[value] ?? value.replaceAll("_", " ");
}

/** JATS article types that explain a shared image by themselves: a correction
 *  or a retraction notice re-prints the original's figures. */
export function isNoticeType(type: string | null | undefined): boolean {
  return /correct|retract|errat|corrigend|addend|concern|withdraw/i.test(String(type || ""));
}

/** `research-article` -> `Research article`; empty stays empty. */
export function articleTypeLabel(type: string | null | undefined): string {
  const text = String(type || "").replace(/[-_]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

export type CrossFact = { key: string; text: string; highlight?: boolean };

/** One line per recorded fact. A field the scan did not record adds no line:
 *  absence is never printed as "no". */
export function crossFacts(context: CrossContext | null | undefined): CrossFact[] {
  if (!context || typeof context !== "object") return [];
  const facts: CrossFact[] = [];
  const pair = (values: unknown[] | undefined, show: (v: unknown) => string) =>
    [0, 1].map((i) => `${"AB"[i]} ${show(values?.[i]) || "not recorded"}`).join(" · ");
  if (Array.isArray(context.shared_surnames)) {
    const names = context.shared_surnames.filter(Boolean);
    facts.push(names.length
      ? { key: "authors", text: `Shared author surnames: ${names.join(", ")}`, highlight: true }
      : { key: "authors", text: "No shared author surnames" });
  }
  const journals = Array.isArray(context.journals) ? context.journals : undefined;
  if (context.same_journal === true)
    facts.push({ key: "journal", text: `Same journal${journals?.[0] ? `: ${journals[0]}` : ""}` });
  else if (journals?.some(Boolean) || context.same_journal === false)
    facts.push({ key: "journal", text: `Journals: ${pair(journals, (v) => String(v || ""))}` });
  if (Array.isArray(context.years))
    facts.push({ key: "years", text: `Years: ${pair(context.years, (v) => (v == null ? "" : String(v)))}` });
  if (Array.isArray(context.article_types))
    facts.push({ key: "types", text: `Article types: ${pair(context.article_types, (v) => articleTypeLabel(v as string))}`,
                 highlight: context.article_types.some(isNoticeType) });
  if (typeof context.related_article_link === "boolean")
    facts.push(context.related_article_link
      ? { key: "related", text: "Linked as related articles", highlight: true }
      : { key: "related", text: "No related-article link" });
  if (context.cites_other === true) facts.push({ key: "cites", text: "One cites the other", highlight: true });
  else if (context.cites_other === false) facts.push({ key: "cites", text: "Neither cites the other" });
  else if ("cites_other" in context) facts.push({ key: "cites", text: "Citation between them not checked" });
  if (typeof context.byte_identical === "boolean")
    facts.push(context.byte_identical
      ? { key: "bytes", text: "Byte-identical image files", highlight: true }
      : { key: "bytes", text: "Image files are not byte-identical" });
  return facts;
}

export function crossLabels(context: CrossContext | null | undefined): string[] {
  return Array.isArray(context?.labels) ? context.labels.filter((l) => typeof l === "string" && l) : [];
}

/** Only well-formed opinions: a row with no model name cannot be attributed. */
export function triageOpinions(triage: ModelTriage[] | null | undefined): ModelTriage[] {
  return Array.isArray(triage) ? triage.filter((t) => t && typeof t === "object" && !!t.model) : [];
}
