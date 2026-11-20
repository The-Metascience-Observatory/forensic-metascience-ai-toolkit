"use client";

import { useState } from "react";

import { figureSaveName } from "@/lib/figureName";
import { figureUrl } from "@/lib/useRepo";

/** "figure_5_overlay.png" -> "Figure 5"; "figure_5_zoom_cvvh_day7.png" ->
 *  "Figure 5, close-up: cvvh day7"; "figure_p9_overlay.png" -> "Page 9". */
export function figureLabel(name: string): string {
  const m = /^figure_([A-Za-z0-9]+)_(overlay|zoom)_?(.*)\.png$/.exec(name);
  if (!m) return name.replace(/\.png$/, "").replace(/_/g, " ");
  const page = /^p(\d+)$/.exec(m[1]);
  const fig = page ? `Page ${page[1]}` : `Figure ${m[1]}`;
  return m[2] === "overlay" ? fig : `${fig}, close-up${m[3] ? `: ${m[3].replace(/_/g, " ")}` : ""}`;
}

/** The reproduction repo's overlay figures, in a pane right of the paper:
 *  each published figure beside the same figure with the points a generator
 *  reproduces marked on it. One figure at a time, fitted to the pane's width;
 *  a click on it shows it at full size, scrollable.
 *
 *  An overlay image holds two panels, the published figure on the left and
 *  the marked one on the right. The paper is open beside this pane, so by
 *  default only the marked half is shown, twice as large. */
export function FiguresPane({ project, dir, figures, onClose }: {
  project: string; dir: string; figures: string[]; onClose: () => void;
}) {
  const [at, setAt] = useState(0);
  const [full, setFull] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [both, setBoth] = useState(false);
  if (!figures.length) return null;
  const i = Math.min(at, figures.length - 1);
  const name = figures[i];
  const src = figureUrl(project, dir, name);
  // A close-up is one panel; only a whole-figure overlay has two halves.
  const twoPanels = /_overlay\.png$/.test(name);
  const half = twoPanels && !both;
  const go = (n: number) => { setAt((n + figures.length) % figures.length); setFailed(null); };

  return (
    <div className="figures-pane" data-figures-pane>
      <header className="readme-bar">
        {figures.length > 1 && (
          <>
            <button onClick={() => go(i - 1)} aria-label="Previous figure" title="Previous figure">‹</button>
            <select value={i} onChange={(e) => go(Number(e.target.value))} aria-label="Figure">
              {figures.map((f, k) => <option key={f} value={k}>{figureLabel(f)}</option>)}
            </select>
            <button onClick={() => go(i + 1)} aria-label="Next figure" title="Next figure">›</button>
            <span className="muted" style={{ fontSize: 12 }}>{i + 1} of {figures.length}</span>
          </>
        )}
        {figures.length === 1 && <strong style={{ fontSize: 13 }}>{figureLabel(name)}</strong>}
        {twoPanels && (
          <button onClick={() => setBoth((b) => !b)} aria-pressed={both}
                  title={both ? "Show only the figure with the markers" : "Show the published figure and the marked figure side by side"}>
            {both ? "Marked only" : "Side by side"}
          </button>
        )}
        <button onClick={() => setFull((f) => !f)} aria-pressed={full}
                title={full ? "Fit the figure to the pane's width" : "Show the figure at full size and scroll it"}>
          {full ? "Fit width" : "Full size"}
        </button>
        <a className="button-link" href={src} target="_blank" rel="noreferrer" title="Open the figure in a new tab">Open in new tab</a>
        <a className="button-link" data-figure-download href={figureUrl(project, dir, name, true)}
           download={figureSaveName(dir, name)} title={`Download as ${figureSaveName(dir, name)}`}>Download</a>
        <span className="readme-state" />
        <button onClick={onClose} aria-label="Close the figures" title="Close the figures">✕</button>
      </header>
      <p className="figures-key muted">
        {both && twoPanels ? "Left: the figure as published. Right: the same figure with a " : "The published figure with a "}
        red ring on each point the generator reproduces, a black + at the generated value, and a grey ring on each
        point that is not reproduced.
      </p>
      <div className={`figures-body${full ? " full" : ""}${half ? " half" : ""}`}>
        {failed === name
          ? <p role="alert" style={{ color: "var(--sev-impossible)" }}>The figure could not be loaded.</p>
          // eslint-disable-next-line @next/next/no-img-element -- a file of the paper's repository, served by /api/repo/figure
          : <div className="figures-frame"><img key={name} src={src} alt={`${figureLabel(name)} with the reproduced points marked`}
                 onClick={() => setFull((f) => !f)} onError={() => setFailed(name)}
                 title={full ? "Click to fit the pane's width" : "Click for full size"} /></div>}
      </div>
    </div>
  );
}
