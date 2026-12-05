"use client";

import { readReviewer } from "@/app/ReviewerChip";
import {
  PAPER_VERDICTS, VERDICT_HELP, VERDICT_LABEL, verdictLabel, whenLabel,
  type PaperReviewState, type PaperVerdict,
} from "@/lib/paperVerdict";

/** The reviewer's verdict on the paper as a whole. Choosing one marks the
 *  paper reviewed; the server stamps the reviewer and the time. It can be
 *  changed: every earlier verdict stays in the paper's review history. */
export function PaperVerdictButtons({ paper, onVerdict }: {
  paper: PaperReviewState | undefined;
  onVerdict: (v: PaperVerdict) => void;
}) {
  const me = readReviewer();
  const mine = paper?.verdicts?.find((v) => v.reviewer === me)?.verdict;
  const others = (paper?.verdicts || []).filter((v) => v.reviewer !== me);
  return (
    <div className="paper-verdict" data-paper-verdict
         style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", flexBasis: "100%" }}>
      <span className="paper-verdict-label" style={{ fontWeight: 600 }}>Paper verdict:</span>
      {PAPER_VERDICTS.map((v) => (
        <button key={v} type="button" title={VERDICT_HELP[v]} aria-pressed={mine === v}
                className={mine === v ? `primary verdict-${v}` : `verdict-${v}`}
                onClick={() => mine !== v && onVerdict(v)}>
          {VERDICT_LABEL[v]}
        </button>
      ))}
      {others.length > 0 && (
        <span className="muted paper-verdict-others">
          {others.map((o) => `${o.reviewer}: ${verdictLabel(o.verdict)} (${whenLabel(o.at)})`).join(" · ")}
          {paper?.verdict_conflict && <strong style={{ color: "var(--sev-impossible)" }}> · reviewers disagree</strong>}
        </span>
      )}
      {(paper?.verdicts || []).filter((v) => v.note).map((v) => (
        <p key={`note-${v.reviewer}`} className="paper-verdict-note" data-paper-verdict-note
           style={{ flexBasis: "100%", margin: "4px 0 0", whiteSpace: "pre-wrap" }}>
          <strong>{v.reviewer}{v.reviewer === me ? " (you)" : ""}, {verdictLabel(v.verdict)}:</strong> {v.note}
        </p>
      ))}
    </div>
  );
}
