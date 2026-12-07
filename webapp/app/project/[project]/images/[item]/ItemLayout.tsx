"use client";

import dynamic from "next/dynamic";

import Link from "next/link";
import { RunSelector } from "@/app/RunSelector";
import type { useRouter } from "next/navigation";
import { Fragment, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { pubpeerLink } from "@/lib/citation";
import { FindingTag, ItemReference, paperDoi } from "./ItemReference";
import { useSplitPane } from "@/app/useSplitPane";
import { usePublisher } from "@/lib/usePublisher";
const PdfPane=dynamic(()=>import("@/app/components/pdf/PdfPane").then(m=>m.PdfPane),{ssr:false,loading:()=> <p>Loading paper…</p>});
import { PdfZoomControls } from "@/app/project/[project]/review/[slug]/PdfZoomControls";
import { Comparator } from "./Comparator";
const VideoTools=dynamic(()=>import("./VideoGeneration").then(m=>m.VideoTools),{loading:()=> <span>Loading video tools…</span>});
const ImageDetails=dynamic(()=>import("./ImageDetails").then(m=>m.ImageDetails),{loading:()=> <p>Loading details…</p>});
const XmlPaperPane=dynamic(()=>import("./XmlPaperPane").then(m=>m.XmlPaperPane),{ssr:false,loading:()=> <p>Loading paper…</p>});
import { canReadXml } from "@/lib/xmlFigures";
import { NativeImagePane } from "./NativeImagePane";
import { nativeSides, summaryGroups } from "@/lib/summaryGroups";
import type { ImageSize } from "@/lib/imageXmlBoxes";
// The 760-line figure editor loads on the first click, not with every item.
const SummaryFigureButton=dynamic(()=>import("./summary").then(m=>m.SummaryFigureButton),{loading:()=> <span>Loading the figure editor…</span>});
/** "generate summary figure" (`only="generate"`, above the PDF) or "add to
 *  website" (`only="website"`, in the left bar under "Mark PubPeer done":
 *  Dan, 2026-12-04). Each is its own figure editor. */
function SummaryFigureLauncher({ project, item, boxes, sizes, only }: { project: string; item: Item; boxes: ImagePdfBox[]; sizes: (ImageSize | null)[];
                                 only: "generate" | "website" }) {
  const [start, setStart] = useState<"generate" | "website" | null>(null);
  const publisher = usePublisher();  // "add to website" needs the optional findings publisher
  const { readOnly } = useMe();
  if (start) return <SummaryFigureButton project={project} item={item} boxes={boxes} sizes={sizes} autoStart={start} only={only} />;
  const pdf = summaryGroups(item, boxes);
  const none = !pdf.length && !nativeSides(item, pdf).length;
  return (<>
    {only === "generate" && <button type="button" disabled={none} onClick={() => setStart("generate")}
            title={none ? "No PDF placement or figure image for this finding"
              : pdf.length ? "Render the whole figure(s) from the PDF with the duplication boxes drawn on"
              : "Render the whole figure image(s) with the duplication boxes drawn on"}>generate summary figure</button>}
    {only === "website" && publisher && !readOnly && <button type="button" disabled={none} onClick={() => setStart("website")}
            title="Generate the summary figure and put it, with its PubPeer comment, on the Observatory website's findings pages">add to website</button>}
  </>);
}
import { AuthorEmails } from "./AuthorEmails";
import { WriteLock } from "@/app/components/WriteLock";
import { useMe } from "@/lib/useMe";
import { EmailSentPanel, MarkEmailSentButton, MarkPubpeerDoneButton } from "@/app/project/[project]/review/[slug]/MarkEmailSent";
import { DraftPane } from "@/app/project/[project]/review/[slug]/DraftPane";
import { SidePane } from "@/app/project/[project]/review/[slug]/SidePane";
import { imageDraftFinding } from "@/lib/imageDraft";
import { useDrafts, type DraftKind } from "@/lib/useDrafts";
import { ExportedBadge } from "./ExportedBadge";
import { MissedDuplicationPanel, missedBoxes, regionFor, type MissedDraft } from "./MissedDuplication";
import { PaperReference } from "./PaperReferences";
import { CrossContextStrip } from "./CrossContextStrip";
import { paperPaneLayout } from "@/lib/images/crossLayout";
import type { ImagePdfBox } from "@/lib/imagePdfBoxes";
import { describeTransform, type placementOrientation } from "@/lib/affine";
import { zoomIn, zoomOut } from "@/lib/sourceView";
import {
  buildPaneLocator, DECISIONS, decisionLabel, decisionsForItem, type Item,
  itemHref, mediaUrl, paneDocument, queueHref,
} from "@/app/images/lib";
import type { ItemData } from "./useItemData";
import { usePaperPdfBoxes } from "./usePaperPdfBoxes";
import { withOrientationMarkers } from "@/lib/paperPdfBoxes";

const LEFT_KEY = "metascience.images.split.left.v2";
const TOP_KEY = "metascience.images.split.top";
const CROSS_KEY = "metascience.images.split.cross";
function paperOf(it: Item, dir: string) {
  return it.papers.find((p) => p.dir === dir) || it.paper;
}

/** The pair's measurements re-expressed as printed (`ImageItem`'s `printed` memo). */
export type Printed = {
  reads: ReturnType<typeof placementOrientation>[];
  ms: Record<string, unknown>;
  notes: (string | null)[];
  raw: string | null;
};

export type ItemLayoutProps = ItemData & {
  project: string; itemId: string; selection: string;
  router: ReturnType<typeof useRouter>;
  /** The item on screen: the one in the URL, or the previous one while it loads. */
  item: Item;
  detailsOpen: boolean; setDetailsOpen: Dispatch<SetStateAction<boolean>>;
  videoOpen: boolean; setVideoOpen: Dispatch<SetStateAction<boolean>>;
  selectedVideo: string | null; setSelectedVideo: Dispatch<SetStateAction<string | null>>;
  side: 0 | 1; jumpTo: (s: 0 | 1) => void; focusTid: string | null;
  /** Select a side without scrolling its pane (a click inside that article). */
  selectSide: (s: 0 | 1) => void;
  /** Per side, bumped by `jumpTo`: that article returns to its figure and takes focus. */
  paneJump: [number, number];
  zoom: number; applyZoom: (z: number) => void; refitPdf: () => void; pdfRefit: number;
  paperReady: boolean;
  missed: MissedDraft | null; setMissed: Dispatch<SetStateAction<MissedDraft | null>>;
  note: string; setNote: Dispatch<SetStateAction<string>>;
  panelErrors: string[];
  panelSizes: ([number, number] | null)[];
  printed: Printed;
  printedImages: (HTMLImageElement | HTMLCanvasElement | null)[];
  pdfMatches: ImagePdfBox[];
};

/** Header, then the notes column beside the evidence column, which holds
 *  the panel comparison above the paper pane: two session-sticky dividers
 *  (README "Pane sizes"). */
export function ItemLayout({
  project, itemId, selection, router,
  item, stale, filter, nav, navError, prev, next, nextUndecided, go,
  carryOffers, outbox, decide, readOnly,
  err, setErr, notice, setNotice, saving, revealing, setRevealing, activeKey,
  detailsOpen, setDetailsOpen, videoOpen, setVideoOpen, selectedVideo, setSelectedVideo,
  side, jumpTo, selectSide, paneJump, focusTid, zoom, applyZoom, refitPdf, pdfRefit, paperReady,
  missed, setMissed, note, setNote,
  panelErrors, panelSizes, printed, printedImages, pdfMatches,
}: ItemLayoutProps) {
  // PDF text highlighter: the toggle, a clear request, and the current count.
  const [highlighting, setHighlighting] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [clearHighlights, setClearHighlights] = useState(0);
  const [highlightCount, setHighlightCount] = useState(0);
  // Two dividers, both session-sticky, so a posture chosen on one finding
  // survives client navigation to the next finding.
  const cols = useSplitPane({ storageKey: LEFT_KEY, axis: "x", def: 16, min: 12, max: 70,
                              label: "Resize the notes and evidence panes" });
  // Cross-paper item, both papers read from XML: the two articles side by
  // side, with their own divider (`paperPaneLayout`).
  const twoArticles = paperPaneLayout(item) === "two_articles";
  // Two articles and the context strip need more of the column than one PDF
  // pane does (measured on the first corpus item: 46% left the articles a
  // 130 px slit at 1050 px), so that posture has its own default and memory.
  const rows = useSplitPane({ storageKey: twoArticles ? `${TOP_KEY}.cross` : TOP_KEY, axis: "y",
                              // min 3: the PDF pane can take nearly the whole column (Dan, 2026-12-04).
                              def: twoArticles ? 30 : 46, min: 3, max: 85,
                              label: "Resize the panel comparison and PDF panes" });
  const articles = useSplitPane({ storageKey: CROSS_KEY, axis: "x", def: 50, min: 15, max: 85,
                                  label: "Resize the two article panes" });

  const pa = item.panels[0], pb = item.panels[1];
  const srcA = pa?.image ? mediaUrl(project, pa.paper_dir, pa.image) : null;
  const srcB = pb?.image ? mediaUrl(project, pb.paper_dir, pb.image) : null;
  const ms = printed.ms;
  const boxA = (ms.inlier_box_a as number[] | undefined) || null;
  const boxB = (ms.inlier_box_b as number[] | undefined) || null;
  const regions = (ms.regions as { role: string; bbox: number[] }[] | undefined) || null;
  const exhibit = item.exhibit ? mediaUrl(project, item.paper.dir, item.exhibit) : null;
  const videoRef = selectedVideo || item.video;
  const video = videoRef ? mediaUrl(project, item.paper.dir, videoRef)
    + (item.video_revision ? `&v=${encodeURIComponent(item.video_revision)}` : "") : null;
  const shownPanel = item.panels[side] || pa;
  const shownPaper = shownPanel ? paperOf(item, shownPanel.paper_dir) : item.paper;
  // The main PDF stands in ONLY for a main/unknown-role document; a
  // publisher render or SI member shows on its native image instead of
  // beside a page it was never printed on (`paneDocument`).
  const pane = paneDocument(shownPanel, shownPaper);
  const documentPath = pane.kind === "pdf" ? pane.path : undefined;
  const pdfUrl = pane.kind === "pdf" && shownPaper ? mediaUrl(project, shownPaper.dir, pane.path) : null;
  const pubpeer = pubpeerLink(paperDoi(shownPaper), shownPaper?.pubpeer_url, shownPaper?.title);
  const paneTargets = item.targets.filter((t) => t.paper_dir === shownPanel?.paper_dir
    && (!t.document_path || t.document_path === documentPath
      || shownPanel?.placements.some(p => p.document_path === t.document_path)));
  const onShownPdf = (b: ImagePdfBox) => b.paperDir === shownPanel?.paper_dir && b.documentPath === documentPath;
  // "show all on this PDF": every finding of this paper, one colour per pair.
  const manyFindings = (item.paper_findings?.total ?? 0) > 1;
  const paperAll = usePaperPdfBoxes(project, selection, item, pdfMatches, panelSizes, showAll && manyFindings && !!pdfUrl);
  // One finding's overlay takes the same orientation arrows as "show all"
  // (drawn only near a half-turn), in place of the flip arrow.
  const ownMarked = useMemo(() => withOrientationMarkers(item, pdfMatches, panelSizes), [item, pdfMatches, panelSizes]);
  const matchBoxes = showAll && manyFindings && !paperAll.loading && !paperAll.error
    ? paperAll.boxes.filter(onShownPdf) : ownMarked.filter(onShownPdf);
  // Carries `method`, so a page-only image placement reads "Figure on
  // p. N" in the pane rather than the numeric-token sentence.
  const locator = buildPaneLocator(paneTargets);
  // Recording a missed duplication: the PDF pane draws boxes A then B.
  const drawRegion = missed && missed.step !== "details" && pdfUrl && shownPaper && documentPath
    ? (r: { page: number; bbox: [number, number, number, number] }) => {
        const regions = [...missed.regions, regionFor(item, shownPaper.dir, documentPath, r.page, r.bbox)];
        setMissed({ ...missed, regions, step: regions.length >= 2 ? "details" : "B" });
      } : null;
  const focus = focusTid || paneTargets[0]?.id || null;

  // Email and PubPeer drafts, as on the paper page: about this finding, for
  // the paper it belongs to (on a cross-paper item, paper A's).
  const draftDir = item.paper?.dir && !item.paper.dir.startsWith("@") ? item.paper.dir : null;
  const draftsView = useDrafts(project, draftDir);
  // "Mark email sent" / "Mark PubPeer done", as on a paper review page: the marks go into the
  // findings database (keyed by the paper's DOI) and show on the website's paper page.
  const hasPublisher = usePublisher();
  const [markOpen, setMarkOpen] = useState<"email" | "pubpeer" | null>(null);
  const toggleMark = (m: "email" | "pubpeer") => setMarkOpen((o) => (o === m ? null : m));
  const [draftOpen, setDraftOpen] = useState<Record<DraftKind, boolean>>({ email: false, pubpeer: false });
  const [draftMounted, setDraftMounted] = useState<Record<DraftKind, boolean>>({ email: false, pubpeer: false });
  const paneRowRef = useRef<HTMLDivElement>(null);
  const transform = describeTransform(ms);
  const imageFinding = useMemo(() => imageDraftFinding(item, transform), [item, transform]);
  // The email pane drafts, or only gets the addresses ("Get emails").
  const [emailMode, setEmailMode] = useState<"draft" | "addresses">("draft");
  const toggleDraft = (kind: DraftKind, mode: "draft" | "addresses" = "draft") => {
    setDraftMounted((m) => ({ ...m, [kind]: true }));
    if (kind === "email" && mode !== emailMode) {
      setEmailMode(mode);
      setDraftOpen((o) => ({ ...o, email: true }));
      return;
    }
    setDraftOpen((o) => ({ ...o, [kind]: !o[kind] }));
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <header style={{ display: "flex", alignItems: "center", gap: 10, padding: "6px 12px",
                       borderBottom: "1px solid var(--header-rule)", background: "var(--panel)", flexShrink: 0 }}>

        {/* First in the bar, at the far left: back to the queue. */}
        <Link href={queueHref(project, selection)} style={{ fontSize: 12, flexShrink: 0, whiteSpace: "nowrap" }}>← queue</Link>
        <RunSelector project={project} component="image_forensics" value={selection} options={[]} onChange={s=>router.push(itemHref(project, itemId, s))} />
        {/* Follows the SHOWN side: on a cross-paper item A and B are different papers. */}
        <ItemReference paper={shownPaper} decision={item.decision} />
        <ExportedBadge item={item} />
        <FindingTag item={item} project={project} selection={selection} />
        <button type="button" disabled={!prev} onClick={() => go(prev)} title="previous (k)">‹ prev</button>
        <div style={{ fontSize: 12 }}>{nav?.position ? `${nav.position} of ${nav.total}` : nav ? "Outside current filters" : ""}</div>
        <button type="button" disabled={!next} onClick={() => go(next)} title="next (j)">next ›</button>
        <button type="button" disabled={!nextUndecided} onClick={() => go(nextUndecided)} title="n">next undecided ›</button>
      </header>
      {(err || navError) && <p role="alert" style={{padding:"4px 12px"}}>{err || navError}</p>}
      {stale && <p className="muted" role="status" style={{ padding: "4px 12px", margin: 0 }}>Loading the next item… decisions wait until it is shown.</p>}
      {outbox.failures.map(f => (
        <p key={f.body.event_id} role="alert" style={{ padding: "4px 12px", margin: 0 }}>
          Decision “{f.body.decision}” on <Link href={itemHref(project, f.body.item, selection)}>{f.body.item}</Link> was NOT saved: {f.error}{" "}
          <button type="button" onClick={() => { void outbox.submit(f.body).catch(() => undefined); }}>Retry</button>
        </p>
      ))}
      {outbox.pending.size > 0 && <p className="muted" role="status" style={{ padding: "0 12px", margin: 0, fontSize: 11 }}>Saving {outbox.pending.size} decision{outbox.pending.size === 1 ? "" : "s"}…</p>}
      {notice && <p className="muted" role="status" style={{ padding: "4px 12px", margin: 0 }}>{notice}</p>}

      {/* Dan, 2026-09-08: explanation and feedback on the LEFT, the PDF and
          image evidence on the RIGHT, navigation at the right end of the
          header -- the same reading order as the paper page. */}
      <div className={`split${cols.dragging ? " dragging" : ""}`} ref={cols.containerRef}>
        <aside className="split-left" style={{ flex: `0 0 ${detailsOpen ? Math.max(30,cols.pct) : cols.pct}%`, fontSize: 12, minHeight: 0 }}>
          <div style={{ marginBottom: 6 }}>
            <button type="button" disabled={!next} onClick={() => go(next)} title="next (j)">next ›</button>
          </div>
          <WriteLock locked={readOnly}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
            {decisionsForItem(item).map(([key, k, label]) => {
              const on = item.decision?.decision === key;
              return (
                <button key={key} type="button" onClick={() => decide(key)} disabled={saving}
                        style={{ fontWeight: on ? 700 : 400, outline: on ? "2px solid var(--accent)" : undefined }}
                        title={`key ${k}`}>
                  <span className="muted">{k}</span> {label}
                </button>
              );
            })}
          </div>
          {!readOnly && <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="note (saved with the next decision)"
                    style={{ width: "100%", minHeight: 44, fontSize: 12 }} />}
          </WriteLock>
          {item.decision && (
            <p className="muted" style={{ margin: "4px 0 8px" }}>
              decided <b title={item.decision.decision}>{decisionLabel(item.decision.decision)}</b> by {item.decision.reviewer} at {item.decision.at}
            </p>
          )}

          {!readOnly && carryOffers && carryOffers.offers.length > 0 && (
            <div role="group" aria-label="Decision on an earlier run" style={{ border: "1px solid var(--line)", padding: 6, margin: "6px 0" }}>
              {carryOffers.offers.slice(0, 1).map(o => (
                <p key={o.event_id} style={{ margin: 0 }}>
                  Decided <b>{o.decision}</b> by {o.reviewer} on run <span className="mono">{o.run}</span>{o.at ? ` (${String(o.at).slice(0, 10)})` : ""}.
                  Same evidence: the panels&apos; archived pixels and crop boxes match.{" "}
                  <button type="button" onClick={() => decide(o.decision, false, undefined, o.run)}>Confirm for this run</button>
                </p>
              ))}
            </div>
          )}
          {carryOffers && !carryOffers.offers.length && carryOffers.unproven > 0 && (
            <p className="muted" style={{ margin: "4px 0" }}>Decided on {carryOffers.unproven} earlier run(s) of this item id, but the evidence differs or cannot be proved the same; not carried over.</p>
          )}
          {!readOnly && filter.spot_check && (
            <div role="group" aria-label="Spot-check this demotion" style={{ border: "1px solid var(--line)", padding: 6, margin: "6px 0" }}>
              <p style={{ margin: "0 0 4px" }}>Spot check: the detector demoted this as <b>{item.detector_kind}</b>. Was it right?</p>
              {/* Right: it is context, i.e. a false positive. Wrong: it is
                  evidence the rule hid; recorded as unsure, to be decided. */}
              <button type="button" onClick={() => decide("false_positive", false, { demotion_check: { verdict: "right", kind: item.detector_kind, seed: filter.spot_check } })}>Demotion right</button>{" "}
              <button type="button" onClick={() => decide("unsure", false, { demotion_check: { verdict: "wrong", kind: item.detector_kind, seed: filter.spot_check } })}>Demotion wrong</button>
            </div>
          )}
          {item.review_conflict && (
            <div role="group" aria-label="Resolve conflicting reviews" style={{ border: "1px solid var(--line)", padding: 6, margin: "6px 0" }}>
              <p role="status" style={{ margin: "0 0 4px" }}>Conflicting reviews:{" "}
                {(item.reviews?.reviewers || []).map((r) => `${r.reviewer}: ${r.decision}`).join(" · ") || "two versions of one imported event"}
              </p>
              {/* A resolution is a new event that names what it settles; both
                  original reviews stay in the history and the export. */}
              {!readOnly && <><span className="muted">Resolve as: </span>
              {DECISIONS.slice(0, 3).map(([key, , label]) => (
                <button key={key} type="button" disabled={saving} onClick={() => decide(key, true)}>{label}</button>
              ))}</>}
            </div>
          )}
          <p className="muted">{item.publication_status} · {item.screening_status}</p>
          {item.screening_status === "failed" && <p role="status">Screening failed — no validated decision.</p>}
          {draftDir && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "6px 0" }} data-image-drafts>
              <button type="button" onClick={() => toggleDraft("email")} aria-pressed={draftOpen.email && emailMode === "draft"}
                      disabled={!draftsView.view && !draftsView.error}
                      title={readOnly ? "Show the email drafted about this finding, if there is one"
                        : "Draft one email about this finding to the journal's editors, with the authors in copy. You send it from your own mail program."}>
                {readOnly ? "View email draft" : "Draft email"}
              </button>
              {!readOnly && <button type="button" onClick={() => toggleDraft("email", "addresses")}
                      aria-pressed={draftOpen.email && emailMode === "addresses"}
                      disabled={!draftsView.view && !draftsView.error}
                      title="Look up the authors' addresses in the paper and the journal editors' (web search), and start an email with only the citation line. Nothing is drafted.">
                Get emails
              </button>}
              <button type="button" onClick={() => toggleDraft("pubpeer")} aria-pressed={draftOpen.pubpeer}
                      disabled={!draftsView.view && !draftsView.error}
                      title={readOnly ? "Show the PubPeer comment drafted about this finding, if there is one"
                        : "Draft a PubPeer comment about this finding. You paste and post it on PubPeer yourself."}>
                {readOnly ? "View PubPeer draft" : "Draft PubPeer comment"}
              </button>
              {hasPublisher && !readOnly && <>
                <MarkEmailSentButton open={markOpen === "email"} onToggle={() => toggleMark("email")} />
                <MarkPubpeerDoneButton open={markOpen === "pubpeer"} onToggle={() => toggleMark("pubpeer")} />
              </>}
            </div>
          )}
          <div style={{ display: "flex", gap: 6, margin: "0 0 6px" }}>
            <SummaryFigureLauncher project={project} item={item} boxes={pdfMatches} sizes={panelSizes} only="website" />
          </div>
          {draftDir && hasPublisher && (
            <EmailSentPanel key={draftDir} project={project} dir={draftDir} open={markOpen !== null}
                            mode={markOpen === "pubpeer" ? "pubpeer" : "email"} onClose={() => setMarkOpen(null)} />
          )}
          <AuthorEmails project={project} item={item} />
          {!readOnly && <MissedDuplicationPanel project={project} item={item} draft={missed} setDraft={setMissed} canDraw={!!pdfUrl} />}
          <button type="button" aria-expanded={detailsOpen} onClick={()=>setDetailsOpen(v=>!v)}>{detailsOpen ? "Hide details" : "Details"}</button>
          {item.kind !== "cross" && <PaperReference paper={shownPaper} />}
          {detailsOpen && <ImageDetails project={project} run={item.run_id} itemId={item.id}/>}
        </aside>

        <div {...cols.separatorProps} />

        <div className="pane-row" ref={paneRowRef}>
        {draftDir && (["email", "pubpeer"] as const).map((kind) => draftMounted[kind] && (
          <SidePane key={kind} id={kind} rowRef={paneRowRef} hidden={!draftOpen[kind]}
                    label={kind === "email" ? "Resize the email draft pane" : "Resize the PubPeer comment pane"}>
            <DraftPane key={`${draftDir}:${kind === "email" ? emailMode : ""}`} project={project} dir={draftDir} kind={kind}
                       addressesOnly={kind === "email" && emailMode === "addresses"} readOnly={readOnly}
                       view={draftsView.view} exclude={[]} image={imageFinding}
                       onView={draftsView.set} onClose={() => setDraftOpen((o) => ({ ...o, [kind]: false }))} />
          </SidePane>
        ))}
        <div className={`split-right${rows.dragging ? " dragging" : ""}`} ref={rows.containerRef}>
          {/* `0 1` not `0 0`: at the top of its range the basis plus the
              toolbar can exceed the column, and the pane that must give way
              is this one -- the PDF pane's basis is 0, so it has no shrink
              weight of its own. */}
          <div style={{ padding: 10, overflow: "auto", flex: `0 1 ${rows.pct}%`, minHeight: 0, boxSizing: "border-box" }}>
            {panelErrors.length>0 && (
              <p style={{ color: "var(--sev-impossible)", margin: "4px 0" }}>
                Panel images could not be served: {panelErrors.join("; ")}
              </p>
            )}
            {item.raw_label_check?.sentence && (
              <p className="muted" data-testid="raw-label-check"
                 style={{ margin: "2px 0 4px", fontSize: 12,
                          color: item.raw_label_check.status === "labels_differ" ? "var(--sev-impossible)" : undefined }}
                 title={item.raw_label_check.same_label_files?.length
                   ? `Same printed labels: ${item.raw_label_check.same_label_files.join(", ")}` : undefined}>
                Authors&apos; raw file{item.raw_label_check.extracted_from ? ` (${item.raw_label_check.extracted_from})` : ""}: {item.raw_label_check.sentence} Not a clearance.
              </p>
            )}
            {printed.notes.length > 0 && (
              <p className="muted" style={{ margin: "2px 0 4px", fontSize: 12 }}>
                Shown as printed: {printed.notes.join("; ")}.{printed.raw ? ` Detector's reading on the stored pixels: ${printed.raw}.` : ""}
              </p>
            )}
            <Comparator key={JSON.stringify([project, item.run_id, item.id])} imgA={printedImages[0] || null} imgB={printedImages[item.detector_kind === "intra_panel_clone" ? 0 : 1] || null} srcA={srcA} srcB={item.kind === "within" && item.detector_kind === "intra_panel_clone" ? null : srcB}
                        boxA={boxA as never} boxB={boxB as never} affine={ms.affine}
                        labelA={pa?.figure_label || ""}
                        labelB={pb?.figure_label || ""}
                        exhibit={exhibit} regions={regions as never}
                        measurements={ms} flip={ms.flip === true} transformNote={describeTransform(ms)}
                        video={videoOpen ? video : null}
                        videoActions={videoOpen ? <VideoTools project={project} item={item} onVideo={setSelectedVideo} /> : <button onClick={()=>setVideoOpen(true)}>Video…</button>}
                        fitNonce={cols.settled + rows.settled} />
          </div>
          <div {...rows.separatorProps} />
          <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "4px 10px",
                        fontSize: 12, flexShrink: 0 }}>
            <span>Paper:</span>
            {item.panels.map((p, i) => (
              <button key={p.uid + i} type="button" onClick={() => jumpTo(i as 0 | 1)}
                      style={{ fontWeight: side === i ? 700 : 400 }}
                      title={i === 0 ? "a" : "B (shift+b)"}>
                {"AB"[i]} · {p.paper_dir} {p.figure_label || "(no label)"}
                {p.placements.length ? ` p. ${p.placements.map((x) => x.page).join(", ")}`
                  : p.source_file ? ` · supplement file "${p.source_file.original_name}"`
                    + (p.source_file.extracted_from ? ` from ${p.source_file.extracted_from}` : "")
                    + " (no PDF page)"
                  : " · no page"}
              </button>
            ))}
            <SummaryFigureLauncher project={project} item={item} boxes={pdfMatches} sizes={panelSizes} only="generate" />
            {manyFindings && pdfUrl && (
              <button type="button" aria-pressed={showAll} onClick={() => setShowAll(v => !v)}
                      style={showAll ? { fontWeight: 700 } : undefined}
                      title={showAll ? "Back to this finding's boxes only"
                        : `Draw the boxes of all ${item.paper_findings?.total} findings from this paper on the PDF, one colour per pair`}>
                {showAll && paperAll.loading ? "loading all…" : "show all on this PDF"}
              </button>
            )}
            {showAll && paperAll.error && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{paperAll.error}</span>}
            {shownPaper?.dir && (
              <span style={{ marginLeft: "auto", display: "inline-flex", gap: 10 }}>
                {pdfUrl && (
                  <a href={`${pdfUrl}&download=1`} download title="download this paper's PDF">download PDF</a>
                )}
                <button type="button" title="open the paper's folder in the file browser" disabled={revealing}
                        onClick={async () => {
                          const requestKey = activeKey.current;
                          setRevealing(true); setErr(null); setNotice(null);
                          try {
                            const response = await fetch("/api/reveal", {
                              method: "POST", headers: { "content-type": "application/json" },
                              body: JSON.stringify({ component:"image_forensics", project, dir: shownPaper.dir, f: shownPaper.pdf || undefined }),
                            });
                            const result = await response.json();
                            if (!response.ok || result.error) throw new Error(result.error || response.statusText);
                            if (activeKey.current === requestKey) setNotice(result.note || "Opened in the file browser.");
                          } catch (error) {
                            if (activeKey.current === requestKey) setErr(String(error));
                          } finally { if (activeKey.current === requestKey) setRevealing(false); }
                        }}>{revealing ? "opening…" : "show in folder"}</button>
                {pubpeer && (
                  <a href={pubpeer.href} target="_blank" rel="noreferrer"
                     title={pubpeer.label === "PubPeer page" ? "Open this paper's PubPeer discussion" : "Search PubPeer for this paper (by DOI, or by title when it has none)"}>
                    {pubpeer.label}
                  </a>
                )}
              </span>
            )}
          </div>
          <CrossContextStrip item={item} />
          <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
            {!paperReady ? <p>Loading paper…</p> : twoArticles ? (
              <div className={`split${articles.dragging ? " dragging" : ""}`} ref={articles.containerRef}
                   data-two-articles style={{ height: "100%" }}>
                {([0, 1] as const).map((i) => (
                  <Fragment key={i}>
                    {i === 1 && <div {...articles.separatorProps} />}
                    {/* A click inside an article selects that side (its find
                        bar, PubPeer link and folder), without moving it. */}
                    <div data-article-side={"AB"[i]} data-active={side === i ? "true" : undefined}
                         onPointerDownCapture={() => { if (side !== i) selectSide(i); }}
                         style={{ flex: i === 0 ? `0 0 ${articles.pct}%` : 1, minWidth: 0, minHeight: 0, height: "100%",
                                  boxSizing: "border-box",
                                  borderTop: `2px solid ${side === i ? "var(--accent)" : "transparent"}` }}>
                      <XmlPaperPane project={project} panel={item.panels[i]} run={item.run_id}
                        item={item} sizes={panelSizes} label={"AB"[i]} active={side === i} jump={paneJump[i]}
                        component="image_forensics" revision={String(item.record_revision || '')}
                        reason="No PDF location." />
                    </div>
                  </Fragment>
                ))}
              </div>
            ) : pdfUrl ? (
              <>
                <PdfZoomControls
                  zoom={zoom}
                  onZoomOut={() => applyZoom(zoomOut(zoom))}
                  onZoomIn={() => applyZoom(zoomIn(zoom))}
                  onFit={refitPdf}
                  style={{ right: 12 }}
                >
                  <button type="button" aria-pressed={highlighting} onClick={() => setHighlighting(v => !v)}
                          title="Highlight text: while on, select text in the PDF to mark it yellow (kept for this paper in this browser)"
                          style={highlighting ? { background: "rgba(255, 221, 0, 0.55)", fontWeight: 700 } : undefined}>
                    🖍 Highlight
                  </button>
                  {highlightCount > 0 && (
                    <button type="button" onClick={() => setClearHighlights(n => n + 1)}
                            title="Remove every highlight on this PDF">clear {highlightCount}</button>
                  )}
                </PdfZoomControls>
                <PdfPane url={pdfUrl} locator={locator} label={"AB"[side]} focusTargetId={focus}
                         zoom={zoom} refitNonce={cols.settled + pdfRefit}
                         imageBoxes={missed ? [...matchBoxes, ...missedBoxes(missed, shownPaper?.dir, documentPath)] : matchBoxes}
                         onDrawRegion={drawRegion}
                         highlighting={highlighting} clearHighlightsNonce={clearHighlights}
                         onHighlightCount={setHighlightCount} />
              </>
            ) : shownPanel && canReadXml(shownPanel) && !shownPaper?.pdf ? (
              <XmlPaperPane project={project} panel={shownPanel} run={item.run_id}
                item={item} sizes={panelSizes}
                component="image_forensics" revision={String(item.record_revision || '')}
                reason={pane.kind === 'native' || pane.kind === 'none' ? pane.reason : 'No PDF location.'} />
            ) : pane.kind === "native" && shownPanel ? (
              <NativeImagePane item={item} project={project} panel={shownPanel} documentPath={pane.path} reason={pane.reason} />
            ) : (
              <p className="muted" style={{ padding: 12 }}>{pane.kind === "none" ? pane.reason : `No PDF on disk for ${shownPaper?.dir}.`}</p>
            )}
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
