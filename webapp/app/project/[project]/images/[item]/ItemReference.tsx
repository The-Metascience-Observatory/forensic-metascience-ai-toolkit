import Link from "next/link";
import type { ReactNode } from "react";

import { citationParts, displayFirstAuthor, doiLink, pubpeerLink } from "@/lib/citation";
import { decisionLabel } from "@/lib/images/labels";
import { queueHref } from "@/lib/images/urls";
import { whenLabel } from "@/lib/paperVerdict";
import type { Decision, Item, PaperHead } from "@/lib/types/images";

/** The paper's DOI: its record's, else the folder name with the slash written
 *  `--` (the only DOI a paper without metadata has). */
export function paperDoi(paper: PaperHead | null | undefined): string | null {
  return paper?.doi || (paper?.dir?.includes("--") ? paper.dir.replace("--", "/") : null);
}

/** The reference block of the image item bar, as on the paper review page:
 *  the title, then first author · journal volume(issue) (year) · DOI ·
 *  PubPeer · the decision. Follows the paper of the side shown, so on a
 *  cross-paper item it names the paper whose panel is on screen. */
export function ItemReference({ paper, decision }: { paper: PaperHead | null | undefined; decision: Decision | null | undefined }) {
  if (!paper) return <div style={{ minWidth: 0, flex: 1 }} />;
  const rawDoi = paperDoi(paper);
  const bits: ReactNode[] = [];
  const first = displayFirstAuthor(paper.authors);
  if (first) bits.push(first);
  const cite = citationParts(paper);
  if (cite.journal || cite.loc || cite.year) {
    bits.push(
      <span key="cite">
        {cite.journal ? <span className="journal-title">{cite.journal}</span> : null}
        {cite.loc ? `${cite.journal ? " " : ""}${cite.loc}` : ""}
        {cite.year ? `${cite.journal || cite.loc ? " " : ""}(${cite.year})` : ""}
      </span>,
    );
  }
  const doi = doiLink(rawDoi);
  if (doi) bits.push(<a key="doi" href={doi.href} target="_blank" rel="noreferrer">{doi.label}</a>);
  const pubpeer = pubpeerLink(rawDoi, paper.pubpeer_url, paper.title);
  if (pubpeer) {
    bits.push(
      <a key="pubpeer" href={pubpeer.href} target="_blank" rel="noreferrer"
         title={pubpeer.label === "PubPeer page" ? "Open this paper's PubPeer discussion"
           : "Search PubPeer for this paper. An empty result is not evidence the paper is clean."}>
        {pubpeer.label}
      </a>,
    );
  }
  bits.push(decision?.decision
    ? `${decisionLabel(decision.decision)}${decision.reviewer ? ` · reviewed by ${decision.reviewer}` : ""}${decision.at ? ` on ${whenLabel(decision.at)}` : ""}`
    : "not yet reviewed");
  return (
    <div style={{ minWidth: 0, flex: 1 }}>
      <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
           title={paper.title || paper.dir}>
        {paper.title || paper.dir}
      </div>
      <div className="muted" style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
        {bits.map((bit, i) => <span key={i}>{i > 0 ? " · " : ""}{bit}</span>)}
      </div>
    </div>
  );
}

/** The finding's paper folder in bold, never cut off, then "(k/N)": this
 *  finding's place among that paper's findings in the run. The full id is
 *  the tooltip. The count links to the queue filtered to that paper. */
export function FindingTag({ item, project, selection }: {
  item: Pick<Item, "id" | "paper" | "paper_findings">; project: string; selection: string;
}) {
  const dir = item.paper?.dir || item.id;
  const n = item.paper_findings;
  return (
    <div title={item.id} style={{ fontSize: 12, flexShrink: 0, whiteSpace: "nowrap" }}>
      <b className="mono">{dir}</b>
      {n && n.total > 0 ? <>{" "}<Link href={queueHref(project, selection, item.paper?.dir)}
        title={`All ${n.total} findings from this paper in the queue`}>({n.index}/{n.total})</Link></> : null}
    </div>
  );
}
