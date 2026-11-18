import type { Item } from "./types/images.ts";

/** What an email or PubPeer draft about one image finding is written from:
 *  the panels and their captions, how they match, and the reviewer's call.
 *  Plain data for `drafts.py --image-finding`; no geometry, no paths. */
export function imageDraftFinding(item: Item, transform: string | null): Record<string, unknown> {
  const cut = (s: unknown, n = 1500) => (typeof s === "string" ? s.slice(0, n) : s ?? null);
  return {
    item_id: item.id,
    run_id: item.run_id,
    kind: item.kind === "cross" ? "between two papers" : "within one paper",
    detector_kind: item.detector_kind,
    sentence: cut(item.sentence),
    how_they_match: transform || null,
    region_coverage: item.region_coverage ?? null,
    panels: item.panels.map((p, i) => ({
      side: "AB"[i] ?? String(i),
      paper: p.paper_dir,
      figure_label: p.figure_label,
      subfigure: p.subfigure?.normalized || p.subfigure?.raw || null,
      pages: [...new Set(p.placements.map((x) => x.page))],
      caption: cut(p.caption || (p.caption_key ? item.captions?.[p.caption_key]?.caption : null)
        || (p.figure_label ? item.captions?.[p.figure_label]?.caption : null) || null),
    })),
    papers: item.kind === "cross"
      ? item.papers.map((p) => ({ dir: p.dir, title: p.title ?? null, doi: p.doi ?? null })) : undefined,
    adjudication: item.adjudication
      ? { verdict: item.adjudication.verdict ?? null, explanation: cut(item.adjudication.explanation) } : null,
    screening: item.screening
      ? { decision: item.screening.decision, explanation: cut(item.screening.explanation), evidence_quote: cut(item.screening.evidence_quote, 600) }
      : null,
    reviewer_decision: item.decision?.decision ?? null,
    reviewer_note: cut(item.decision?.note, 1500),
  };
}
