"use client";

import { RunSelector } from "@/app/RunSelector";
import {useSearchParams,useRouter} from "next/navigation";
import { ReviewJudgments } from "@/app/CacheStatus";
import { useSplitPane } from "@/app/useSplitPane";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { citationParts, displayFirstAuthor, doiLink, pmcLink, pubpeerSearchLink, pubpeerTitleSearchLink }
  from "@/lib/citation";
import { renderInlineMarkup, stripInlineMarkup } from "@/lib/inlineMarkup";
import { caughtUpHref, reviewHref, type NavRef } from "@/lib/nav";
import { primaryJumpTarget, surfaceOf, type Target } from "@/lib/targets";
import {
  availableViews, BESIDE_PDF_KEY, BESIDE_XML_KEY, besidePdf, canToggle, defaultView,
  extraPdfArtefact, findingAnchors, parseStoredView, sheetArtefact, VIEW_KEY, type Surface,
} from "@/lib/sourceView";
import { DraftPane } from "./DraftPane";
import { CopyButton } from "./CopyButton";
import { pubpeerMarkdownOf } from "@/lib/draftLinks";
import { EmailSentPanel, MarkEmailSentButton, MarkPubpeerDoneButton } from "./MarkEmailSent";
import { PaperVerdictButtons } from "./PaperVerdictButtons";
import { verdictLabel, whenLabel, type PaperReviewState } from "@/lib/paperVerdict";
import { SidePane } from "./SidePane";
import { IssueList } from "./IssueList";
import { LoadMore } from "./LoadMore";
import { ReadmePane } from "./ReadmePane";
import { FiguresPane } from "./FiguresPane";
import { RepoActions, RepoSummary } from "./RepoSummary";
import { ReviewNotes } from "./ReviewNotes";
import { SourcePane } from "./SourcePane";
import { PaneCaption, ReuseSourcePane } from "./ReuseSourcePane";
import { authorLine, reuseSource, type ReuseSource } from "@/lib/reuseSource";
import { FigureScreenshot } from "./FigureScreenshot";
import { PaperAuthorEmails, paperEmailSource } from "../../images/[item]/AuthorEmails";
import { mediaUrl } from "@/lib/mediaUrl";
import { figureShotPages, groupShotPages } from "@/lib/vectorFigure";
import type { OtherBox } from "@/app/components/pdf/paintHits";
import { errorMessage, getJson, postJson } from "@/lib/getJson";
import { readReviewer } from "@/app/ReviewerChip";
import type { Issue } from "@/lib/types/review";
import { usePaperReview } from "./usePaperReview";
import { useReviewKeys } from "./useReviewKeys";
import { useRepo } from "@/lib/useRepo";
import { usePublisher } from "@/lib/usePublisher";
import { AddDataToWebsite } from "./AddDataToWebsite";
import { rngCards } from "@/lib/websiteCards";
import { useDrafts, type DraftKind, type DraftsView } from "@/lib/useDrafts";

// The findings/source split is a standing preference (localStorage), unlike
// the image item's session-scoped panes; see `useSplitPane`.
const SPLIT_KEY = "metascience.split";
/** Keep in step with `.side-pane` and `.pane-row > .split-right` in globals.css. */
const SIDE_PANE_MIN = 180, PAPER_MIN = 240;
/** The cell view / PDF split when the PDF sits beside a cell finding. */
const PDF_SPLIT_KEY = "metascience.split.besidePdf";
const REUSE_SPLIT_KEY = "metascience.split.reuse";

export function Reviewer({ project, slug, dir }: {
  project: string; slug: string; dir?: string | null;
}) {
  const [focusTargetId, setFocusTargetId] = useState<string | null>(null);
  /** Counts clicks on findings, so the source panes return to the finding's place. */
  const [jumpSeq, setJumpSeq] = useState(0);
  const [forceSurface, setForceSurface] = useState<Surface | null>(null);
  /** The reviewer's sticky XML-vs-PDF choice; null until read from storage. */
  const [viewPref, setViewPref] = useState<Surface | null>(null);
  const searchParams = useSearchParams(), router = useRouter();
  const run = searchParams.get("run");
  // `?finding=<id>` (a queue link): the service serves the page holding it
  // and names its index; consumed once that page is on screen, so paging
  // and j/k afterwards are the reader's own.
  const focusFinding = searchParams.get("finding");
  // `?folder=<group>` (opened from the list with a grouping folder chosen):
  // Previous and Next stay inside that folder, and keep it in their links.
  const folder = searchParams.get("folder");
  const setRun = (value:string) => { const q=new URLSearchParams(searchParams.toString()); q.set("run",value); router.push(`?${q}`); };
  /** Panes between the findings and the paper, each its own resizable
   *  column: the email draft, the PubPeer draft, the README. A pane once
   *  opened stays mounted while closed, so an unsaved edit survives. */
  const [readmeOpen, setReadmeOpen] = useState(false);
  /** The repo's overlay figures: a pane on the far right, after the paper. */
  const [figuresOpen, setFiguresOpen] = useState(false);
  const [draftOpen, setDraftOpen] = useState<Record<DraftKind, boolean>>({ email: false, pubpeer: false });
  // "Mark email sent" / "Mark PubPeer done": one form open at a time, over one list of marks.
  const [markOpen, setMarkOpen] = useState<"email" | "pubpeer" | null>(null);
  // "Mark email sent" / "Mark PubPeer done" record into the optional findings publisher.
  const publisher = usePublisher();
  // "Add to website" for a copy/paste paper (AddDataToWebsite), open or not.
  const [dataWebsiteOpen, setDataWebsiteOpen] = useState(false);
  const toggleMark = (m: "email" | "pubpeer") => setMarkOpen((o) => (o === m ? null : m));
  const [draftMounted, setDraftMounted] = useState<Record<DraftKind, boolean>>({ email: false, pubpeer: false });
  const paneRowRef = useRef<HTMLDivElement>(null);
  const split = useSplitPane({ storageKey: SPLIT_KEY, axis: "x", def: 50, min: 20, max: 80,
                               label: "Resize findings and source panes", storage: "local" });
  const pdfSplit = useSplitPane({ storageKey: PDF_SPLIT_KEY, axis: "x", def: 50, min: 20, max: 80,
                                  label: "Resize cell view and PDF panes", storage: "local" });
  const reuseSplit = useSplitPane({ storageKey: REUSE_SPLIT_KEY, axis: "x", def: 50, min: 20, max: 80,
                                    label: "Resize the two papers' PDF panes", storage: "local" });
  /** The reviewer hid the PDF beside cell findings (a standing preference). */
  const [pdfHidden, setPdfHidden] = useState(false);
  useEffect(() => {
    try { setPdfHidden(window.localStorage.getItem(BESIDE_PDF_KEY) === "hidden"); } catch { /* fine */ }
  }, []);
  /** The article (XML) beside a spreadsheet finding when the paper has no
   *  PDF: off until the reviewer opens it (a standing preference). */
  const [xmlBesideShown, setXmlBesideShown] = useState(false);
  useEffect(() => {
    try { setXmlBesideShown(window.localStorage.getItem(BESIDE_XML_KEY) === "shown"); } catch { /* fine */ }
  }, []);
  const toggleXmlBeside = () => {
    setXmlBesideShown((s) => {
      try { window.localStorage.setItem(BESIDE_XML_KEY, s ? "hidden" : "shown"); } catch { /* fine */ }
      return !s;
    });
  };
  const togglePdfBeside = () => {
    setPdfHidden((h) => {
      try { window.localStorage.setItem(BESIDE_PDF_KEY, h ? "shown" : "hidden"); } catch { /* fine */ }
      return !h;
    });
  };
  const { data, err, issues, review, at, setAt, hasMore, loadMore, loadingMore, grouped, onGrouped,
          detailError, save, readOnly } = usePaperReview({ project, slug, dir, run, focusFinding, folder });
  // A copy/paste paper, and every paper of an RNG screen project, gets "Add to website…"
  // (AddDataToWebsite; the website card it adds to: lib/websiteCards.ts).
  const rngPaper = rngCards(project).length > 0;
  const copyPaper = issues.some((i: Issue) => i.producer === "copy_paste");
  const dataPaper = copyPaper || rngPaper;

  // A fresh page read (same keys as the paper fetch in `usePaperReview`)
  // starts with no jump and on the reviewer's own surface.
  useEffect(() => {
    setFocusTargetId(null); setForceSurface(null);
  }, [project, slug, dir, run, grouped]);
  // The paper's reproduction repository (summary, README, GitHub state). An
  // archive-only paper (`@<id>`) has no folder on this machine to hold one.
  const repoDir = data ? (data.paper?.dir || dir || slug) : null;
  const repoView = useRepo(project, repoDir && !String(repoDir).startsWith("@") ? repoDir : null);
  const repoFigures = repoView.info?.figures ?? [];
  // Another paper may have none: the pane closes, the preference stays.
  const figuresShown = figuresOpen && repoFigures.length > 0;
  const sidePanesOpen = Number(draftOpen.email) + Number(draftOpen.pubpeer) + Number(readmeOpen) + Number(figuresShown);
  const draftsView = useDrafts(project, repoDir && !String(repoDir).startsWith("@") ? repoDir : null);
  // A public repository is linked even when the draft predates its going public.
  const publicRepoUrl = repoView.info?.repo?.visibility === "PUBLIC" ? repoView.info.repo.url : "";
  const pubpeerMd = useMemo(() => pubpeerMarkdownOf(draftsView.view?.drafts, publicRepoUrl, rngPaper),
                            [draftsView.view, publicRepoUrl, rngPaper]);
  // Findings a reviewer ruled out stay out of a draft.
  const ruledOut = useMemo(() => Object.entries(review?.issues || {})
    .filter(([, r]) => String((r as { decision?: string })?.decision || "").startsWith("false_positive"))
    .map(([id]) => id), [review]);
  // "Write PubPeer comment": an empty draft, written by hand (no AI), opened
  // in the PubPeer pane. The draft exists before the pane mounts, so the pane
  // does not start an AI draft of its own.
  const [writing, setWriting] = useState(false);
  const [writeErr, setWriteErr] = useState("");
  const writePubpeer = async () => {
    setWriting(true); setWriteErr("");
    try {
      draftsView.set(await postJson<DraftsView>("/api/drafts", {
        project, dir: String(repoDir), kind: "pubpeer", blank: true, reviewer: readReviewer() }));
      setDraftMounted((m) => ({ ...m, pubpeer: true }));
      setDraftOpen((o) => ({ ...o, pubpeer: true }));
    } catch (e) { setWriteErr(errorMessage(e)); }
    finally { setWriting(false); }
  };
  const toggleDraft = (kind: DraftKind) => {
    setDraftMounted((m) => ({ ...m, [kind]: true }));
    setDraftOpen((o) => ({ ...o, [kind]: !o[kind] }));
  };

  const locators = data?.locators?.locators;
  const locById = useMemo(() => {
    const m = new Map<string, any>();
    for (const loc of locators || []) {
      m.set(loc.issue_id, loc);
    }
    return m;
  }, [locators]);

  useEffect(() => {
    setViewPref(parseStoredView(window.localStorage.getItem(VIEW_KEY)));
  }, []);

  const jump = useCallback((t: Target) => {
    setFocusTargetId(t.id); setJumpSeq((n) => n + 1);
    setForceSurface(surfaceOf(t));
  }, []);

  /** Focus this issue's best target ON THE VIEW THE REVIEWER CHOSE.
   *
   * It used to call `primaryJumpTarget` with no preference, and
   * `coveringSurface` breaks ties to PDF — so every issue change silently
   * yanked the pane back to the PDF. The surface is now the reviewer's to
   * pick; moving to a new finding returns to it rather than overriding it.
   */
  // The last automatic jump (finding, target, view): a background refresh of the
  // findings (every 30 s, and on window focus, e.g. after a screenshot tool) makes
  // a new jumpPrimary and re-runs the effect below; repeating the same jump would
  // scroll the reader's spreadsheet or PDF back to the finding.
  const lastAutoJump = useRef("");
  const jumpPrimary = useCallback((issueId: string | undefined, auto = false) => {
    const issue = issueId ? issues.find((i: any) => i.id === issueId) : null;
    const article = data?.article;
    const available = availableViews(
      article,
      !!sheetArtefact(issue)?.found,
      !!extraPdfArtefact(issue, article)?.found,
    );
    const targets = issueId ? locById.get(issueId)?.targets : undefined;
    const pref = defaultView(available, viewPref, findingAnchors(targets));
    const t = primaryJumpTarget(targets, pref === "none" ? null : pref);
    const key = `${issueId ?? ""}|${t ? t.id : ""}|${pref}`;
    if (auto && key === lastAutoJump.current) return;
    lastAutoJump.current = key;
    setFocusTargetId(t ? t.id : null); setJumpSeq((n) => n + 1);
    setForceSurface(null);
  }, [locById, issues, data, viewPref]);

  const currentId = issues[at]?.id as string | undefined;

  useEffect(() => {
    jumpPrimary(currentId, true);
  }, [currentId, jumpPrimary]);
  // Every other finding's located figure on the PDF, drawn dimmer behind the
  // open finding's (the PDF pane's ▦ button hides them).
  const otherBoxes = useMemo<OtherBox[]>(() => issues.flatMap((iss: Issue) => iss.id === currentId ? [] :
    figureShotPages(iss.kind, locById.get(iss.id)?.targets).flatMap(({ page, boxes }) =>
      boxes.map(([x0, y0, x1, y1]) => ({ page, x0, y0, x1, y1, label: `F${iss.priority ?? ""}`,
                                         severity: iss.severity as string | undefined })))),
  [issues, currentId, locById]);

  // Every finding's spreadsheets become tabs above the grid. The copy/paste
  // groups Sonnet called concerning, and the findings the reviewer marked
  // correct (minor or significant issue), are each drawn in their own colour
  // on the whole sheet, whichever finding is open.
  const sheetLayers = useMemo(() => {
    const confirmed = new Set(Object.entries(review?.issues || {})
      .filter(([, r]) => ["correct_minor", "correct_significant"].includes(
        String((r as { decision?: string })?.decision || "")))
      .map(([id]) => id));
    return issues
      .filter((iss: Issue) => !!sheetArtefact(iss))
      .map((iss: Issue) => ({ id: iss.id as string, label: `F${iss.priority ?? ""}`,
                              title: iss.title as string | undefined, artefacts: iss.artefacts,
                              concerning: confirmed.has(iss.id as string)
                                || (iss.extras as Record<string, unknown> | undefined)?.model_verdict === "concerning" }));
  }, [issues, review]);

  // A data-reuse finding opens the EARLIER paper's PDF beside this one. Keyed
  // on its content: the 30 s refresh hands back new issue objects, and a new
  // locator object would scroll that pane back to the shared values.
  const reuseKey = (() => { const r = reuseSource(issues[at] ?? null); return r ? JSON.stringify(r) : ""; })();
  const reuse = useMemo<ReuseSource | null>(() => (reuseKey ? JSON.parse(reuseKey) : null), [reuseKey]);

  const goPaper = useCallback((next: NavRef | null | "caught-up") => {
    if (next === "caught-up") {
      window.location.href = caughtUpHref(project);
      return;
    }
    if (!next) return;
    const destination = new URL(reviewHref(project, next.slug, next.dir), window.location.origin);
    // A run ID belongs to one paper; only an execution (a batch spanning
    // papers) means anything on the next one. Otherwise review its latest.
    destination.searchParams.set("run", run === "latest" || !run ? "latest" : data?.issues?.source?.execution_id || "latest");
    if (folder) destination.searchParams.set("folder", folder);
    window.location.href = destination.toString();
  }, [project, run, folder, data?.issues?.source?.execution_id]);

  useReviewKeys({ issues, grouped, setAt, goPaper, data });

  if (err) {
    return <div className="page"><p style={{ color: "var(--sev-impossible)" }}>{err}</p></div>;
  }
  if (!data) {
    return <div className="page">Loading…</div>;
  }

  const paper = data.paper;
  const current = issues[at] ?? null;
  const loc = current ? locById.get(current.id) : null;
  const paperStatus = review?.paper?.status || "unreviewed";
  const available = availableViews(
    data.article,
    !!sheetArtefact(current)?.found,
    !!extraPdfArtefact(current, data.article)?.found,
  );
  const beside = besidePdf(
    available,
    (loc?.targets || []).some((t: any) => t.kind === "xml_cell"),
    pdfHidden,
  );
  // No PDF: the article's XML (or its HTML / text) can sit beside the sheet.
  const xmlSide: Surface | null = beside.eligible || !available.includes("sheet") ? null
    : available.includes("xml") ? "xml" : data.article?.html ? "none" : null;
  const besideSide: Surface | null = beside.shown ? "pdf" : xmlSide && xmlBesideShown ? xmlSide : null;
  const besideMain: Surface | null = beside.shown ? beside.main : besideSide ? "sheet" : null;
  // The "view PDF / view article" switch beside the spreadsheet's download link.
  const articleToggle = beside.eligible
    ? { label: beside.shown ? "hide PDF" : "view PDF", shown: beside.shown, onToggle: togglePdfBeside,
        title: beside.shown ? "Hide the paper's PDF pane" : "Show the paper's PDF in a pane on the right" }
    : xmlSide
      ? { label: xmlBesideShown ? "hide article" : "view article", shown: xmlBesideShown, onToggle: toggleXmlBeside,
          title: xmlBesideShown ? "Hide the article pane" : "Show the paper's article text (XML) in a pane on the right" }
      : undefined;
  // With the article beside, the middle pane keeps the cell view; a jump to a
  // target on the article's surface lands in that pane instead.
  const surface: Surface = besideSide && besideMain
    ? (forceSurface && forceSurface !== besideSide ? forceSurface : besideMain)
    : forceSurface ?? defaultView(available, viewPref, findingAnchors(loc?.targets));
  const onSurface = (s: Surface) => {
    setViewPref(s);
    window.localStorage.setItem(VIEW_KEY, s);
    setForceSurface(null);
  };
  const paperReview = review?.paper as PaperReviewState | undefined;
  const verdictText = paperReview?.verdict_conflict ? "reviewers disagree" : verdictLabel(paperReview?.verdict);
  const reviewedLine = paperStatus === "complete" && paperReview?.reviewed_by
    ? `${verdictText ? `${verdictText} · ` : ""}reviewed by ${paperReview.reviewed_by} on ${whenLabel(paperReview.reviewed_at)}`
    : paperStatus === "complete" ? "reviewed" : paperStatus === "in_progress" ? "in progress" : "not yet reviewed";
  const first = displayFirstAuthor(paper.first_author || paper.authors);
  const cite = citationParts(paper);
  const byline: ReactNode[] = [];
  if (first) byline.push(first);
  if (cite.journal || cite.loc || cite.year) {
    byline.push(
      <span key="cite">
        {cite.journal ? <span className="journal-title">{cite.journal}</span> : null}
        {cite.loc ? `${cite.journal ? " " : ""}${cite.loc}` : ""}
        {cite.year ? `${cite.journal || cite.loc ? " " : ""}(${cite.year})` : ""}
      </span>,
    );
  }
  // The paper_id fallback: a directory name is the DOI with the slash written
  // `--`, which is the only DOI a paper without metadata has.
  const rawDoi = paper.doi
    || (typeof paper.paper_id === "string" && paper.paper_id.includes("--")
      ? paper.paper_id.replace("--", "/")
      : null);
  const doi = doiLink(rawDoi);
  if (doi) {
    byline.push(
      <a key="doi" href={doi.href} target="_blank" rel="noreferrer">{doi.label}</a>,
    );
  }
  // No DOI (some journals never register one): the PMC page, from the
  // record's PMCID or a folder named after it, and a PubPeer title search.
  const pmc = doi ? null : pmcLink(
    (typeof paper.pmcid === "string" && paper.pmcid) || (typeof paper.paper_id === "string" && paper.paper_id) || paper.dir);
  if (pmc) {
    byline.push(
      <a key="pmc" href={pmc.href} target="_blank" rel="noreferrer" title="No DOI on record: the PMC article page">{pmc.label}</a>,
    );
  }
  const pubpeer = pubpeerSearchLink(rawDoi) || pubpeerTitleSearchLink(typeof paper.title === "string" ? paper.title : null);
  if (pubpeer) {
    byline.push(
      <a key="pubpeer" href={pubpeer.href} target="_blank" rel="noreferrer"
         title={`Search PubPeer for this ${doi ? "DOI" : "title"}. An empty result is not evidence the paper is clean.`}>
        {pubpeer.label}
      </a>,
    );
  }
  if (reviewedLine) byline.push(reviewedLine);
  // The reference line above this paper's PDF on a data-reuse finding.
  const thisAuthors = authorLine(
    (Array.isArray(paper.authors_list) ? paper.authors_list : [])
      .map((a: { full?: string }) => (typeof a?.full === "string" ? a.full : "")).filter(Boolean).length
      ? (paper.authors_list as { full?: string }[]).map((a) => String(a.full || ""))
      : String(paper.authors || "").split(/,\s*/));
  const thisCitation = [cite.journal, cite.loc, cite.year ? `(${cite.year})` : ""].filter(Boolean).join(" ");

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <header style={{
        display: "flex", alignItems: "center", gap: 10, padding: "6px 12px",
        // Black, like the site bar's rule above it (grey `--line` before).
        borderBottom: "1px solid var(--header-rule)", background: "var(--panel)",
        flexShrink: 0,
      }}>
        {/* Back to the project's paper queue (its Non-image findings tab). */}
        <a href={`/project/${encodeURIComponent(project)}?view=findings`}
           style={{ fontSize: 12, flexShrink: 0, whiteSpace: "nowrap" }}>← queue</a>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 13, overflow: "hidden",
                        textOverflow: "ellipsis", whiteSpace: "nowrap" }}
               title={stripInlineMarkup(paper.title) || paper.paper_id}>
            {paper.title ? renderInlineMarkup(paper.title) : paper.paper_id}
          </div>
          <div className="muted" style={{ fontSize: 11, overflow: "hidden",
                                          textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {byline.map((bit, i) => (
              <span key={i}>{i > 0 ? " · " : ""}{bit}</span>
            ))}
          </div>
        </div>
        {detailError && <p role="alert">{detailError}</p>}
        {current?.component_item && <a href={current.producer==="copy_paste" ? `/project/${encodeURIComponent(project)}/copypaste?run=${encodeURIComponent(current.run)}&item=${encodeURIComponent(current.id)}&owner=${encodeURIComponent(current.run)}` : `/project/${encodeURIComponent(project)}/images/${encodeURIComponent(current.id)}?run=${encodeURIComponent(current.run)}`}>Open preserved evidence and adjudication</a>}
        {data.issues?.source?.detail && <p>{data.issues.source.detail}</p>}
        {data.issues?.source?.pipeline && !data.issues.source.pipeline.complete_review && (
          <p role="note" data-partial-run>
            {data.issues.source.partial_fallback
              ? "This paper has no complete review. Showing its newest partial run"
              : "Partial run"}{" "}
            ({data.issues.source.pipeline.label}): not adjudicated, so every severity is the analyst&apos;s own.
          </p>
        )}
        {data.issues?.source?.kind === "archive" && <details><summary>Recorded component execution</summary><pre style={{whiteSpace:"pre-wrap"}}>{JSON.stringify(data.issues.source,null,2)}</pre></details>}
        {Array.isArray(data.issues?.available_runs)
          && data.issues.available_runs.length > 0 && (
          <RunSelector value={run === "latest" || !run ? "latest" : data.issues.latest_run || run} options={data.issues.run_options || data.issues.available_runs.map((name:string)=>({id:name,label:name}))} onChange={setRun}/>

        )}
        {beside.eligible && (
          <button onClick={togglePdfBeside} aria-pressed={beside.shown}
                  title={beside.shown ? "Hide the PDF pane beside the cells" : "Show the paper's PDF beside the cells"}>
            {beside.shown ? "Hide PDF" : "Show PDF"}
          </button>
        )}
        <button onClick={() => goPaper(data.nav?.next ?? "caught-up")}
                title={data.nav?.next
                  ? "Next paper with findings (→)"
                  : "No more papers with findings (→)"}
                className="primary">
          Next paper ›
        </button>
        <button disabled={!data.nav?.prev} onClick={() => goPaper(data.nav.prev)}
                title="Previous paper with findings (←)">‹ Previous paper</button>
      </header>

      <div className={`split${split.dragging ? " dragging" : ""}`} ref={split.containerRef}>
        <section className="split-left" style={{ width: `${split.pct}%` }}>
          {/* Paper actions first: they are what a reviewer does with the page. */}
          <div className="paper-actions" data-paper-actions>
            <div className="paper-actions-row" data-paper-nav-row>
              <button disabled={!data.nav?.prev} onClick={() => goPaper(data.nav.prev)}
                      title={data.nav?.prev ? "Previous paper with findings (←)" : "No earlier paper with findings (←)"}>
                ← Previous paper
              </button>
              <button
                className="edge-strong"
                onClick={() => goPaper(data.nav?.next ?? "caught-up")}
                title={data.nav?.next
                  ? "Next paper with findings (→)"
                  : "No more papers with findings (→)"}
              >
                Next paper →
              </button>
            </div>
            {/* The drafting and outreach buttons, under the paper navigation, in a
                grid: email (draft, mark sent); PubPeer (write, mark done); then
                draft PubPeer. Fixed cells, so a missing mark button leaves a gap. */}
            <div className="paper-actions-row" style={{ marginTop: 8 }}>
             <div data-outreach-grid
                  style={{ display: "grid", gridTemplateColumns: "max-content max-content", gap: 8, justifyItems: "stretch" }}>
              <button style={{ gridRow: 1, gridColumn: 1 }} onClick={() => toggleDraft("email")} aria-pressed={draftOpen.email}
                      disabled={!draftsView.view && !draftsView.error}
                      title={readOnly ? "Show the email drafted for this paper, if there is one"
                        : "Draft one email to the journal's editors, with the authors in copy. You send it from your own mail program."}>
                {readOnly ? "View email draft" : "Draft email"}
              </button>
              <button style={{ gridRow: 3, gridColumn: 1 }} onClick={() => toggleDraft("pubpeer")} aria-pressed={draftOpen.pubpeer}
                      disabled={!draftsView.view && !draftsView.error}
                      title={readOnly ? "Show the PubPeer comment drafted for this paper, if there is one"
                        : "Draft a PubPeer comment. You paste and post it on PubPeer yourself."}>
                {readOnly ? "View PubPeer draft" : "Draft PubPeer comment"}
              </button>
              <CopyButton style={{ gridRow: 3, gridColumn: 2 }} label="Copy PubPeer Markdown" done="Copied"
                          text={pubpeerMd?.text ?? ""} disabled={!pubpeerMd}
                          title={pubpeerMd
                            ? pubpeerMd.edited ? `Copy the PubPeer Markdown you edited in ${pubpeerMd.from}${pubpeerMd.sent ? " (sent)" : ""} (its PubPeer Markdown tab). Paste it on PubPeer.`
                              : `Copy the PubPeer comment in Markdown, made from ${pubpeerMd.from}${pubpeerMd.sent ? " (sent)" : ""}: no greeting, citation, plan to post or sign-off; code fenced. Paste it on PubPeer.`
                            : "No email or PubPeer draft for this paper yet"} />
              {!readOnly && <button style={{ gridRow: 2, gridColumn: 1 }} onClick={writePubpeer} data-write-pubpeer
                      disabled={writing || (!draftsView.view && !draftsView.error)}
                      title="Write a PubPeer comment yourself, without AI drafting: opens an empty comment that saves as you type. You paste and post it on PubPeer yourself.">
                {writing ? "Opening…" : "Write PubPeer comment"}
              </button>}
              {!readOnly && repoDir && publisher && <span style={{ gridRow: 1, gridColumn: 2, display: "grid" }}>
                <MarkEmailSentButton open={markOpen === "email"} onToggle={() => toggleMark("email")} /></span>}
              {!readOnly && repoDir && publisher && <span style={{ gridRow: 2, gridColumn: 2, display: "grid" }}>
                <MarkPubpeerDoneButton open={markOpen === "pubpeer"} onToggle={() => toggleMark("pubpeer")} /></span>}
              {publisher && dataPaper && !readOnly && (
                <button type="button" style={{ gridRow: 4, gridColumn: 1 }} aria-pressed={dataWebsiteOpen}
                        onClick={() => setDataWebsiteOpen((o) => !o)}
                        title={`Put this paper's ${rngPaper ? "random-number-generator" : "copy-paste"} finding on the Observatory website: a one-line finding, optional text and images.`}>
                  Add to website…
                </button>
              )}
             </div>
              {writeErr && <p role="alert" style={{ flexBasis: "100%", margin: 0, fontSize: 12, color: "var(--sev-impossible)" }}>{writeErr}</p>}
              {repoDir && publisher && <EmailSentPanel project={project} dir={String(repoDir)} open={markOpen !== null}
                                          mode={markOpen || "email"} onClose={() => setMarkOpen(null)} />}
              {publisher && dataPaper && dataWebsiteOpen && (
                <div style={{ flexBasis: "100%", marginTop: 8 }}>
                  <AddDataToWebsite project={project} dir={String(paper.dir)} onClose={() => setDataWebsiteOpen(false)} />
                </div>
              )}
            </div>
            {/* The verdict sits under the actions, above the repo card. */}
            <div className="paper-actions-row" style={{ marginTop: 8 }}>
              <PaperVerdictButtons paper={review?.paper as PaperReviewState | undefined} readOnly={readOnly}
                                   onVerdict={(v) => save({ decision: v, paper: { status: "complete", verdict: v } })} />
            </div>
            {/* The repo buttons, under the verdict and out of the summary box. */}
            <div style={{ marginTop: 8 }}>
              <RepoActions info={repoView.info} readmeOpen={readmeOpen}
                           onReadme={() => setReadmeOpen((o) => !o)}
                           figuresOpen={figuresShown} onFigures={() => setFiguresOpen((o) => !o)}
                           project={project} dir={repoDir ? String(repoDir) : undefined}
                           onInfo={repoView.set} />
            </div>
            {review?.paper?.pubpeer_url && (
              <p style={{ fontSize: 12, margin: "6px 0 0" }}>
                <a href={review.paper.pubpeer_url} target="_blank" rel="noreferrer">
                  View on PubPeer
                </a>
              </p>
            )}
            {review?.paper?.pubpeer_note && (
              <p className="muted" style={{ fontSize: 12, margin: "4px 0 0" }}>
                {review.paper.pubpeer_note}
              </p>
            )}
            {/* The authors' addresses, read from the paper's PDF (or its XML), as
                on an image finding: always wanted for the email and PubPeer. */}
            {data.article && (() => {
              const pdf = data.article.pdf_relpath, xml = data.article.xml_relpath;
              const d = String(paper.dir);
              return <PaperAuthorEmails readKey={`${project}\u0000${d}\u0000${pdf ?? ""}\u0000${xml ?? ""}`}
                sources={[paperEmailSource(d, pdf ? mediaUrl(project, d, pdf) : null, xml ? mediaUrl(project, d, xml) : null)]} />;
            })()}
          </div>
          <ReviewJudgments reviews={current?.reviews} small/>
          {data.issues?.headline?.statement && (
            <p style={{
              fontSize: 13, margin: "0 0 10px", padding: "8px 10px",
              background: "var(--panel)", borderRadius: 4,
              borderLeft: "3px solid var(--accent)",
            }}>
              {data.issues.headline.statement}
            </p>
          )}
          <RepoSummary actions={false} info={repoView.info} readmeOpen={readmeOpen}
                       onReadme={() => setReadmeOpen((o) => !o)}
                       project={project} dir={repoDir ? String(repoDir) : undefined}
                       onInfo={repoView.set} />
          <ReviewNotes notes={repoView.info?.review_notes} />
          <div className="findings-card" data-findings-card>
          <IssueList
            issues={issues}
            source={data.issues?.source ?? null}
            at={at}
            review={review}
            onFocus={(i) => {
              setAt(i);
              jumpPrimary(issues[i]?.id);
            }}
            onSave={save}
            readOnly={readOnly}
            locById={locById}
            onJump={jump}
            focusTargetId={focusTargetId}
            preferredSurface={surface === "none" ? null : surface}
            grouped={!!grouped}
            onGrouped={onGrouped}
            figureTool={data.article?.pdf_relpath ? (iss, targets) =>
              figureShotPages(iss.kind, targets).map(({ page, boxes }) => (
                <FigureScreenshot key={page} project={project} dir={paper.dir}
                                  pdfRelpath={data.article.pdf_relpath} page={page}
                                  boxes={boxes} findingId={iss.id} />
              )) : undefined}
            groupFigureTool={data.article?.pdf_relpath ? (gid, members) => {
              const targetsOf = (id: string) => locById.get(id)?.targets as Target[] | undefined;
              // A member's targets: loaded already, or read from its detail now.
              const load = async (m: Issue): Promise<Target[]> => targetsOf(m.id) || (m.detail_key == null ? [] :
                ((await getJson<{ locators?: { locators?: { targets?: Target[] }[] } }>(`/api/workbench?${new URLSearchParams({ method: "issue_detail", project,
                  finding: String(m.detail_key), ...(m.run ? { run: m.run } : {}) })}`))?.locators?.locators || [])
                  .flatMap((l) => l.targets || []));
              return groupShotPages(members, targetsOf).map((page) => (
                <FigureScreenshot key={page} project={project} dir={paper.dir}
                                  pdfRelpath={data.article.pdf_relpath} page={page} findingId={gid}
                                  boxes={async () => {
                                    const on = members.filter((m) => m.kind !== "image" && (targetsOf(m.id)
                                      ? figureShotPages(m.kind, targetsOf(m.id)).some((x) => x.page === page)
                                      : ((m.location_basis as { pages?: number[] } | undefined)?.pages || []).includes(page)));
                                    const all = await Promise.all(on.map(load));
                                    return all.flatMap((t, k) => figureShotPages(on[k].kind, t)
                                      .filter((x) => x.page === page).flatMap((x) => x.boxes));
                                  }} />
              ));
            } : undefined}
          />
          <LoadMore hasMore={hasMore} loading={loadingMore} onMore={loadMore} />
          </div>
        </section>
        <div {...split.separatorProps} />
        {/* Each open side pane claims its minimum width, taken from the
            findings pane, so the paper always keeps a readable column. */}
        <div className="pane-row" ref={paneRowRef}
             style={{ minWidth: sidePanesOpen ? sidePanesOpen * (SIDE_PANE_MIN + 8) + PAPER_MIN : undefined }}>
          {repoDir && (["email", "pubpeer"] as const).map((kind) => draftMounted[kind] && (
            <SidePane key={kind} id={kind} rowRef={paneRowRef} hidden={!draftOpen[kind]}
                      label={kind === "email" ? "Resize the email draft pane" : "Resize the PubPeer comment pane"}>
              <DraftPane project={project} dir={String(repoDir)} kind={kind}
                         view={draftsView.view} exclude={ruledOut} readOnly={readOnly}
                         onView={draftsView.set} onClose={() => setDraftOpen((o) => ({ ...o, [kind]: false }))} />
            </SidePane>
          ))}
          {repoView.info?.repo && repoView.info.readme !== null && (
            <SidePane id="readme" rowRef={paneRowRef} hidden={!readmeOpen} label="Resize the README pane">
              <ReadmePane project={project} dir={String(repoDir)} info={repoView.info}
                          onInfo={repoView.set} onReload={repoView.reload}
                          onClose={() => setReadmeOpen(false)} />
            </SidePane>
          )}
        <section className="split-right">
          {reuse ? (
            <div className={`split${reuseSplit.dragging ? " dragging" : ""}`} ref={reuseSplit.containerRef}>
              <section className="split-pane source-col" style={{ width: `${reuseSplit.pct}%` }}>
                <PaneCaption who="This paper" authors={reuse.paperAuthors.length ? authorLine(reuse.paperAuthors) : thisAuthors} title={String(paper.title || "")}
                             citation={thisCitation} doi={rawDoi} pmcid={reuse.paperPmcid || paper.dir} />
                <div style={{ flex: 1, minHeight: 0 }}>
                  <SourcePane
                    project={project}
                    slug={slug}
                    dir={paper.dir}
                    article={data.article}
                    issue={current}
                    locator={loc}
                    extras={current?.extras}
                    surface="pdf"
                    canSwitch={false}
                    onSurface={onSurface}
                    focusTargetId={focusTargetId}
                    jumpNonce={jumpSeq}
                    otherBoxes={otherBoxes}
                  sheetLayers={sheetLayers}
                  />
                </div>
              </section>
              <div {...reuseSplit.separatorProps} />
              <section className="split-right">
                <ReuseSourcePane project={project} dir={paper.dir} source={reuse}
                                 label={current ? `F${current.priority ?? ""}` : ""}
                                 severity={current?.severity as string | undefined} />
              </section>
            </div>
          ) : besideSide ? (
            <div className={`split${pdfSplit.dragging ? " dragging" : ""}`} ref={pdfSplit.containerRef}>
              <section className="split-pane" style={{ width: `${pdfSplit.pct}%` }}>
                <SourcePane
                  project={project}
                  slug={slug}
                  dir={paper.dir}
                  article={data.article}
                  issue={current}
                  locator={loc}
                  extras={current?.extras}
                  surface={surface}
                  articleToggle={articleToggle}
                  canSwitch={false}
                  onSurface={onSurface}
                  focusTargetId={focusTargetId}
                  jumpNonce={jumpSeq}
                  otherBoxes={otherBoxes}
                  sheetLayers={sheetLayers}
                />
              </section>
              <div {...pdfSplit.separatorProps} />
              <section className="split-right">
                <SourcePane
                  project={project}
                  slug={slug}
                  dir={paper.dir}
                  article={data.article}
                  issue={current}
                  locator={loc}
                  extras={current?.extras}
                  surface={besideSide}
                  canSwitch={false}
                  onSurface={onSurface}
                  focusTargetId={focusTargetId}
                  jumpNonce={jumpSeq}
                  otherBoxes={otherBoxes}
                  sheetLayers={sheetLayers}
                />
              </section>
            </div>
          ) : (
            <SourcePane
              project={project}
              slug={slug}
              dir={paper.dir}
              article={data.article}
              issue={current}
              locator={loc}
              extras={current?.extras}
              surface={surface}
              articleToggle={articleToggle}
              canSwitch={canToggle(available) && surface !== "sheet"}
              onSurface={onSurface}
              focusTargetId={focusTargetId}
              jumpNonce={jumpSeq}
              otherBoxes={otherBoxes}
              sheetLayers={sheetLayers}
            />
          )}
        </section>
          {/* Last column, right of the paper: the gutter is on its left. */}
          {repoDir && figuresShown && (
            <SidePane id="figures" side="right" def={55} rowRef={paneRowRef} label="Resize the figures pane">
              <FiguresPane project={project} dir={String(repoDir)} figures={repoFigures}
                           onClose={() => setFiguresOpen(false)} />
            </SidePane>
          )}
        </div>
      </div>
    </div>
  );
}
