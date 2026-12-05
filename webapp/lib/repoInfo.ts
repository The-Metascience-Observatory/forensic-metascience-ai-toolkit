import "server-only";

import fsp from "node:fs/promises";
import path from "node:path";

import { readmeSummary, triageNote } from "./readmeSummary.ts";
import {
  TRIAGE_NOTE, embargoMarker, findRepo, listFigures, listReviewNotes, readReadme, repoState, visibility,
  type RepoState, type Run, type Visibility,
} from "./reproRepo.ts";
import type { ReviewNote } from "./reviewNotes.ts";
import { paperAbsDir } from "./store.ts";

/** What the review page shows about a paper's reproduction repository. */
export interface RepoInfo {
  repo: (RepoState & { visibility: Visibility }) | null;
  /** The README's text, and the hash a save must name. */
  readme: string | null;
  sha256: string | null;
  /** The README's Summary bullets (markdown), `""` when it has none. */
  summary_md: string;
  /** The triage note, shown when there is no summary. */
  triage_md: string;
  /** File names of the repository's overlay figures (`overlays/*.png`): each
   *  published figure with the reproduced points marked. `[]` when none. */
  figures: string[];
  /** An EMBARGO.json covers this paper folder. */
  embargoed: boolean;
  /** The paper folder's review notes (`REVIEW_NOTE*.md`). `[]` when none. */
  review_notes: ReviewNote[];
  /** The paper folder on the server. The route sends it to admins only (and
   *  in local mode): a hosted reviewer is not shown the server's folders. */
  paper_path?: string;
}

export async function paperRepo(project: string, dir: string): Promise<{ paperAbs: string; repoAbs: string | null }> {
  const paperAbs = await paperAbsDir(project, dir);
  return { paperAbs, repoAbs: await findRepo(paperAbs) };
}

/** As `paperRepo`, for a write: the paper must have a repository. */
export async function requireRepo(project: string, dir: string): Promise<{ paperAbs: string; repoAbs: string }> {
  const found = await paperRepo(project, dir);
  if (!found.repoAbs) throw new Error("This paper has no reproduction repository");
  return { paperAbs: found.paperAbs, repoAbs: found.repoAbs };
}

export async function repoInfo(paperAbs: string, repoAbs: string | null, run?: Run): Promise<RepoInfo> {
  const triage = await fsp.readFile(path.join(paperAbs, TRIAGE_NOTE), "utf8").catch(() => "");
  const info: RepoInfo = {
    repo: null, readme: null, sha256: null, summary_md: "", figures: [],
    triage_md: triageNote(triage), embargoed: !!embargoMarker(paperAbs),
    review_notes: await listReviewNotes(paperAbs),
  };
  // A paper with no reproduction repo (e.g. one triaged as a screen
  // artefact) can still have overlay figures, drawn in its own folder.
  if (!repoAbs) {
    info.figures = await listFigures(paperAbs);
    return info;
  }
  const [state, readme, figures] = await Promise.all([repoState(repoAbs, run), readReadme(repoAbs), listFigures(repoAbs)]);
  info.figures = figures;
  const vis: Visibility = state.inOrg ? await visibility(state.name, run) : "unknown";
  info.repo = { ...state, visibility: vis };
  if (readme) {
    info.readme = readme.text;
    info.sha256 = readme.sha256;
    info.summary_md = readmeSummary(readme.text);
  }
  return info;
}
