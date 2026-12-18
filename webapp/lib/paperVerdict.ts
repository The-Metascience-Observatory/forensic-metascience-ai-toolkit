/** A reviewer's verdict on a paper as a whole: the decision of its
 *  `__paper__` review event (`workbench/repository.paper_state`). */
export const PAPER_VERDICTS = ["true_issue", "correct_minor", "very_minor", "borderline_disclosure", "unsure", "false_positive"] as const;
export type PaperVerdict = (typeof PAPER_VERDICTS)[number];

export const VERDICT_LABEL: Record<PaperVerdict, string> = {
  true_issue: "Actual issue",
  correct_minor: "Minor issue",
  very_minor: "Very minor issue",
  borderline_disclosure: "Borderline disclosure issue",
  unsure: "Unsure",
  false_positive: "Not an issue",
};

export const VERDICT_HELP: Record<PaperVerdict, string> = {
  true_issue: "Actual issue: the data appear different from what the paper states",
  correct_minor: "Minor issue: a real problem, but small, or one that does not change the paper's results",
  // Dan, 2026-12-16.
  very_minor: "Very minor issue: real, but so small it hardly matters (shown on the site with a \"Very minor issue\" badge)",
  // Dan, 2026-12-11.
  borderline_disclosure: "Borderline disclosure issue: the data may be what the paper means, but how they "
    + "were made (e.g. simulated or generated) is not stated, or only partly or unclearly",
  unsure: "Unsure: reviewed, but no conclusion yet",
  false_positive: "Not an issue / innocent: the data are what the paper says they are",
};

export type VerdictRecord = { reviewer?: string | null; verdict: string; at?: string | null; note?: string | null };

/** The paper-level review fields the page and the project list read. */
export type PaperReviewState = {
  status?: string;
  verdict?: string | null;
  verdicts?: VerdictRecord[];
  verdict_conflict?: boolean;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
};

export const isVerdict = (v: unknown): v is PaperVerdict =>
  typeof v === "string" && (PAPER_VERDICTS as readonly string[]).includes(v);

export const verdictLabel = (v: unknown) => (isVerdict(v) ? VERDICT_LABEL[v] : "");

/** "2026-11-18 14:02" from an ISO time. */
export const whenLabel = (at?: string | null) => String(at || "").replace("T", " ").slice(0, 16);
