/** Which Observatory website cards (findings-publisher projects) a review project's
 *  "Add to website…" (AddDataToWebsite, `/api/copypaste/website`) adds to. Must match
 *  `findings_publisher.data_finding.PROJECTS` in the website repo.
 *
 *  - A copy-paste project: the Europe PMC supplementary files scan card.
 *  - The RNG screen of supplementary files and article tables: its two cards; the form
 *    picks the one that already has the paper unless the reviewer chooses (Dan, 2026-12-07).
 *  - The RNG screen of article PDFs: its own card. */
export const COPYPASTE_CARD = "europepmc-supplementary-files-scan";

const RNG_CARDS: Record<string, string[]> = {
  rng_europepmc_screen: ["europepmc-supplements-rng", "europepmc-tables-rng"],
  rng_europepmc_screen_pdfs: ["europepmc-pdfs-rng"],
};

/** The cards' names as the form shows them. */
export const CARD_LABELS: Record<string, string> = {
  [COPYPASTE_CARD]: "Europe PMC supplementary files scan (copy-paste)",
  "europepmc-supplements-rng": "RNG: Europe PMC supplementary files",
  "europepmc-tables-rng": "RNG: Europe PMC article tables",
  "europepmc-pdfs-rng": "RNG: Europe PMC article PDFs",
};

/** The RNG cards of a review project, or none when it is not an RNG screen. */
export function rngCards(project: string): string[] {
  return RNG_CARDS[project] ?? [];
}

/** The cards "Add to website…" may add this review project's papers to. */
export function websiteCards(project: string): string[] {
  const rng = rngCards(project);
  return rng.length ? rng : [COPYPASTE_CARD];
}
