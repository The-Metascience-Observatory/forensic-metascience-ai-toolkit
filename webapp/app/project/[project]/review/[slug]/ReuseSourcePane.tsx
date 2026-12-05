"use client";

import { useCallback, useState } from "react";
import type { ReactNode } from "react";

import { PdfPane } from "@/app/components/pdf/PdfPane";
import { doiLink, pmcLink } from "@/lib/citation";
import { mediaUrl } from "@/lib/mediaUrl";
import { authorLine, type ReuseSource } from "@/lib/reuseSource";
import { zoomIn, zoomOut, ZOOM_FIT } from "@/lib/sourceView";
import { PdfZoomControls } from "./PdfZoomControls";

/** The caption above each of the two PDFs of a data-reuse finding: which
 *  paper it is, its full reference, and its DOI and PMC links. Wraps (up to
 *  three lines) rather than cutting the reference off. */
export function PaneCaption({ who, authors, title, citation, doi, pmcid }: {
  who: string; authors?: string; title?: string; citation?: ReactNode; doi?: string | null; pmcid?: string | null;
}) {
  const d = doiLink(doi);
  const pmc = pmcLink(pmcid);
  return (
    <div style={{ padding: "4px 10px", fontSize: 12, lineHeight: 1.35, borderBottom: "1px solid var(--line)",
                  background: "var(--panel)", maxHeight: "4.3em", overflowY: "auto", flexShrink: 0 }}>
      <b>{who}</b>
      {authors ? <> · {authors}</> : null}
      {title ? <> {authors ? "" : "· "}<span>{title.replace(/\.?\s*$/, ".")}</span></> : null}
      {citation ? <> <span className="muted">{citation}</span></> : null}
      {d && <> · <a href={d.href} target="_blank" rel="noreferrer">{d.label}</a></>}
      {pmc && <> · <a href={pmc.href} target="_blank" rel="noreferrer">{pmc.label}</a></>}
    </div>
  );
}

/** The EARLIER paper's PDF of a data-reuse finding, opened at the page with
 *  the shared values, every shared sequence boxed. Its own zoom (the two
 *  papers' layouts differ), not saved: the paper's PDF pane keeps the
 *  reviewer's stored zoom. */
export function ReuseSourcePane({ project, dir, source, label, severity }: {
  project: string;
  dir: string;
  source: ReuseSource;
  label: string;
  severity?: string;
}) {
  const [zoom, setZoom] = useState(ZOOM_FIT);
  const [refitNonce, setRefitNonce] = useState(0);
  const [rotation, setRotation] = useState(0);
  const refit = useCallback(() => { setZoom(ZOOM_FIT); setRefitNonce((n) => n + 1); }, []);
  const url = mediaUrl(project, dir, source.pdf);
  return (
    <div className="source-col">
      <PaneCaption who="Earlier paper" authors={authorLine(source.authors)} title={source.title}
                   citation={source.citation} doi={source.doi} pmcid={source.pmcid} />
      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        <PdfZoomControls zoom={zoom} onZoomOut={() => setZoom(zoomOut(zoom))}
                         onZoomIn={() => setZoom(zoomIn(zoom))} onFit={refit} style={{ right: 12 }}>
          <button type="button"
                  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                  onClick={() => { window.location.href = `${url}&download=1`; }}
                  title="Download the earlier paper's PDF" aria-label="Download the earlier paper's PDF">
            ⤓
          </button>
          <button type="button" onClick={() => setRotation((r) => (r + 90) % 360)}
                  title={`Rotate the PDF 90° clockwise${rotation ? ` (now ${rotation}°)` : ""}`}
                  aria-label="Rotate the PDF 90 degrees clockwise" aria-pressed={rotation !== 0}>
            ⟳
          </button>
        </PdfZoomControls>
        <PdfPane
          key={url}
          url={url}
          locator={source.locator}
          label={label}
          severity={severity}
          focusTargetId={source.focusId}
          zoom={zoom}
          refitNonce={refitNonce}
          rotation={rotation}
        />
      </div>
    </div>
  );
}
