"use client";

import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadPdfjs } from "@/lib/pdfjs";
import { mediaUrl } from "@/lib/mediaUrl";
import { figureRect, pdfGraphicRects, pdfTextRects } from "@/lib/vectorFigure";
import type { Rect } from "@/lib/geometry/types";
import { NEON, useCropEditor } from "@/app/project/[project]/images/[item]/summary/CropEditor";
import { blank, flatten, placePiece, strokeBox } from "@/app/project/[project]/images/[item]/summary/CanvasDraw";
import { saveBlob, toBlob } from "@/app/project/[project]/images/[item]/summary/ExportPng";
import { MAX_CANVAS_PX, TARGET_PX } from "@/app/project/[project]/images/[item]/summary/RenderedFigure";

type View = "figure" | "page";
const MARK = NEON[0][1];

/** The page rendered by pdf.js and cropped to the plot around the finding's
 *  boxes ("figure") or kept whole ("page"), with the boxes outlined when
 *  `mark` is on. Vector figures render sharp at any scale, so the crop is
 *  drawn at TARGET_PX on its longer side. */
async function renderShot(url: string, pageNo: number, boxes: Rect[], view: View, mark: boolean):
  Promise<{ canvas: HTMLCanvasElement; detected: boolean }> {
  const pdfjs = await loadPdfjs();
  const pdf = await pdfjs.getDocument({ url, withCredentials: false }).promise;
  try {
    const page = await pdf.getPage(pageNo);
    const base = page.getViewport({ scale: 1 });
    let frame: Rect = [0, 0, base.width, base.height], detected = false;
    if (view === "figure") {
      const [ops, text] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
      frame = figureRect(boxes, pdfGraphicRects(ops, pdfjs.OPS, base),
        pdfTextRects(text.items as never, base), base);
      const seed = boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
      detected = frame[2] - frame[0] > seed[2] - seed[0] + 20 || frame[3] - frame[1] > seed[3] - seed[1] + 20;
    }
    const [x0, y0, x1, y1] = frame;
    const scale = Math.min(TARGET_PX / Math.max(x1 - x0, y1 - y0), MAX_CANVAS_PX / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const full = blank(viewport.width, viewport.height);
    await page.render({ canvasContext: full.getContext("2d")!, viewport }).promise;
    const out = blank((x1 - x0) * scale, (y1 - y0) * scale);
    const ctx = out.getContext("2d")!;
    ctx.drawImage(full, x0 * scale, y0 * scale, out.width, out.height, 0, 0, out.width, out.height);
    full.width = 0; full.height = 0;
    if (mark) {
      const pad = 3 * scale;
      for (const [bx0, by0, bx1, by1] of boxes)
        strokeBox(ctx, { x0: (bx0 - x0) * scale - pad, y0: (by0 - y0) * scale - pad,
                         x1: (bx1 - x0) * scale + pad, y1: (by1 - y0) * scale + pad }, MARK, out.width);
    }
    return { canvas: out, detected };
  } finally { void pdf.destroy(); }
}

/** "Screenshot figure" for a finding located by a detector's box on a PDF
 *  page (a plotted-values finding in a vector figure): renders the plot
 *  around the box and opens the image findings' crop editor on it, to crop
 *  down, blank, draw boxes, then download or copy a PNG. */
export function FigureScreenshot({ project, dir, pdfRelpath, page, boxes, findingId }: {
  project: string; dir: string; pdfRelpath: string; page: number;
  /** The finding's boxes on this page, or a loader for them (a closed group
   *  knows its findings' pages before their details, and boxes, are read). */
  boxes: Rect[] | (() => Promise<Rect[]>);
  findingId: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [view, setView] = useState<View>("figure");
  const [mark, setMark] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const editor = useCropEditor(shown);
  const { open, content, history, setHistory, floating, setFloating, selection, setSelection, brand, setBrand,
    copied, setCopied, boxColor, setBoxColor, canvasRef, settle, selected, usable, erase, crop, undo,
    onPointerDown, onPointerMove, onPointerUp, sel, edited, hint } = editor;

  // A new finding or page starts from nothing.
  const key = `${project}:${dir}:${findingId}:${page}`;
  const lastKey = useRef(key);
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    setShown(false); setHistory([]); setFloating(null); setSelection(null); setError(null); setNote(null);
  }, [key, setHistory, setFloating, setSelection]);

  async function generate(nextView = view, nextMark = mark, force = false) {
    if (!force && content) { setShown(true); return; } // reopen, edits kept
    setBusy(true); setError(null);
    try {
      const seeds = typeof boxes === "function" ? await boxes() : boxes;
      if (!seeds.length) throw new Error(`No box was recorded for the findings on p. ${page}.`);
      const { canvas, detected } = await renderShot(mediaUrl(project, dir, pdfRelpath), page, seeds, nextView, nextMark);
      setFloating(null); setSelection(null); setCopied(false);
      setHistory([canvas]); setView(nextView); setMark(nextMark);
      setNote(nextView === "figure" && !detected
        ? "No drawing was found around the marked values, so only their box is shown: try “whole page”." : null);
      setShown(true);
    } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    finally { setBusy(false); }
  }

  const close = useCallback(() => {
    if (floating) { const { canvas } = placePiece(floating); setHistory(h => [...h, canvas]); setFloating(null); }
    setSelection(null); setShown(false);
  }, [floating, setHistory, setFloating, setSelection]);

  const name = `${dir.replace(/[^\w.-]+/g, "_")}_p${page}_figure`;
  async function exportBlob(from = settle()): Promise<Blob> {
    if (!from) throw new Error("nothing to export");
    const flat = flatten(from, brand);
    try { return await toBlob(flat); } finally { flat.width = 0; flat.height = 0; }
  }
  async function download() {
    try { saveBlob(await exportBlob(), `${name}.png`); } catch (e) { setError(`Download failed: ${String(e)}`); }
  }
  async function copy() {
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": exportBlob() })]); setCopied(true); }
    catch (e) { setError(`Copy failed: ${String(e)}`); }
  }
  async function cropAndDownload() {
    const s = selected();
    if (!usable(s)) return;
    const out = crop(s);
    if (!out) return;
    try { saveBlob(await exportBlob(out), `${name}_crop.png`); } catch (e) { setError(`Crop failed: ${String(e)}`); }
  }

  // While open, the review page's keys (j/k, arrows) must not act behind the
  // dialog. Esc: drop the box tool, then a lifted piece, then the selection,
  // then close. Enter places; Delete blanks; Ctrl+Z undoes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) {
        e.stopPropagation(); return;
      }
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); return; }
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      if (e.key === "Escape") {
        if (boxColor) setBoxColor(null); else if (floating) setFloating(null); else if (selection) setSelection(null); else close();
      }
      else if (e.key === "Enter" && floating) settle();
      else if (e.key === "Delete" || e.key === "Backspace") { const s = selected(); if (usable(s)) erase(s); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarH, setToolbarH] = useState(40);
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setToolbarH(el.getBoundingClientRect().height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  return (
    <>
      <button type="button" data-figure-screenshot={page} disabled={busy} onClick={() => void generate()}
              title={content ? "Reopen the screenshot with its edits"
                : "Render the plot around the marked values from the PDF, to crop and download as a PNG"}>
        {busy && !open ? "rendering…" : content ? `open screenshot p. ${page}${history.length > 1 ? " (edited)" : ""}` : `Screenshot figure p. ${page}`}
      </button>
      {error && !open && <span role="alert" style={{ color: "var(--sev-impossible)", fontSize: 12 }}>{error}</span>}
      {open && createPortal(
        <div role="dialog" aria-modal="true" aria-label="Figure screenshot" onClick={close}
             style={{ position: "fixed", inset: 0, zIndex: 50, background: "rgba(0,0,0,.6)",
                      display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div onClick={e => e.stopPropagation()}
               style={{ background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 6, padding: 12,
                        maxWidth: "100%", maxHeight: "100%", overflow: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
            <div ref={toolbarRef} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <b>Figure screenshot, p. {page}{edited ? " (edited)" : ""}</b>
              <span className="muted">{hint}</span>
              {note && <span className="muted" data-figure-note>{note}</span>}
              {error && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{error}</span>}
              <span style={{ flex: 1 }} />
              <span role="group" aria-label="Area" style={{ display: "inline-flex", gap: 3 }}
                    title="Changing the area renders again and discards edits">
                <button type="button" aria-pressed={view === "figure"} disabled={busy}
                        className={view === "figure" ? "primary" : undefined}
                        onClick={() => void generate("figure", mark, true)}>plot</button>
                <button type="button" aria-pressed={view === "page"} disabled={busy}
                        className={view === "page" ? "primary" : undefined}
                        onClick={() => void generate("page", mark, true)}>whole page</button>
              </span>
              <label title="Outline the values the finding is about (renders again, discarding edits)"
                     style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <input type="checkbox" checked={mark} disabled={busy}
                       onChange={e => void generate(view, e.target.checked, true)} /> mark values
              </label>
              <span style={{ display: "inline-flex", gap: 3, alignItems: "center" }} title="Draw a box: pick a colour, then drag on the image">
                <button type="button" onClick={() => setBoxColor(null)} aria-pressed={!boxColor}
                        style={{ fontWeight: boxColor ? undefined : "bold" }}>select</button>
                {NEON.map(([cname, hex]) => (
                  <button key={hex} type="button" onClick={() => { setBoxColor(hex); setSelection(null); }}
                          aria-label={`draw ${cname} box`} aria-pressed={boxColor === hex} title={`draw a ${cname} box`}
                          style={{ width: 22, height: 22, padding: 0, background: hex, border: boxColor === hex ? "3px solid #111" : "1px solid #555",
                                   borderRadius: 4, cursor: "pointer" }} />
                ))}
              </span>
              {floating && <button type="button" onClick={() => settle()} title="Put the piece down here (Enter)">place</button>}
              <button type="button" onClick={() => { if (usable(sel)) erase(sel); }} disabled={!usable(sel)}
                      title="Blank the selection to white (Delete)">blank</button>
              <button type="button" onClick={() => { if (usable(sel)) crop(sel); }} disabled={!usable(sel)}
                      title="Crop to the selection">crop</button>
              <button type="button" onClick={cropAndDownload} disabled={!usable(sel)}
                      title="Crop to the selection, keep the crop here, and download it">crop &amp; download</button>
              <button type="button" onClick={undo} disabled={!edited} title="Undo the last edit (Ctrl+Z)">undo</button>
              <button type="button" disabled={!edited} title="Back to the image as rendered, discarding every edit"
                      onClick={() => { setFloating(null); setSelection(null); setHistory(h => h.slice(0, 1)); }}>reset</button>
              <label title="Credit line in the bottom-right corner" style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <input type="checkbox" checked={brand} onChange={e => setBrand(e.target.checked)} /> logo
              </label>
              <button type="button" onClick={() => void download()}>download PNG</button>
              <button type="button" onClick={() => void copy()}>{copied ? "copied" : "copy"}</button>
              <button type="button" onClick={close}>close</button>
            </div>
            <div style={{ alignSelf: "center", minHeight: 0, lineHeight: 0, overflow: "hidden", touchAction: "none" }}>
              <canvas ref={canvasRef} role="img" aria-label="Figure screenshot from the PDF"
                      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
                      style={{ display: "block", maxWidth: "100%", maxHeight: `calc(100vh - ${Math.ceil(toolbarH) + 84}px)`,
                               width: "auto", height: "auto", userSelect: "none" }} />
            </div>
          </div>
        </div>, document.body)}
    </>
  );
}
