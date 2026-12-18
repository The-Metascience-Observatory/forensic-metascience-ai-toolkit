"use client";

import type { Artefact } from "@/lib/types/review";
import { mediaUrl } from "@/lib/mediaUrl";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { EDIT2_FILL, EDIT_FILL, EDIT_OUTLINE, WholeSheet, layerColor, type SheetLayer, type WholeGrid } from "./WholeSheet";

/** A finding whose cells are drawn on the whole sheet beside the open one
 *  (copy/paste groups Sonnet called concerning). */
export type SheetLayerSource = {
  id: string; label: string; title?: string; artefacts?: unknown[];
  /** Sonnet called it concerning: drawn as a coloured layer. Every source
   *  (concerning or not) gives the pane a tab for each file and sheet. */
  concerning?: boolean;
};

/** The switch that shows the paper's PDF (or, with none, its article text)
 *  in a pane on the right, drawn beside the "download" link. */
export type ArticleToggle = { label: string; title: string; shown: boolean; onToggle: () => void };

/** The tab each pane identity (finding, jump) was left on; see `selection`. */
const pickedTabs = new Map<string, { identity: string; file: string; basename: string; sheet: string }>();
/** The "Truncate" switch, kept while the pane is rebuilt (e.g. for a screenshot). */
const truncatePref = { on: false };

/** One tab above the grid: a file and sheet some finding names. */
type SheetTab = { file: string; basename: string; sheet: string; colors: number[] };

/** `/api/sheet`: one worksheet as a grid, with the finding's cells marked. */
type SheetGrid = {
  sheets?: string[]; sheet?: string; error?: string; preview_note?: string; truncated?: boolean;
  n_rows?: number; column_labels?: string[]; rows?: string[][]; row_numbers?: number[];
  highlights?: { r: number; c: number; k?: string }[];
};

/** The spreadsheet a finding names: `Artefact` with the fields this pane reads. */
type SheetArtefact = Artefact & {
  relpath?: string; basename?: string; sheet?: string | null; cells?: unknown[];
  confidence?: string; highlight_relpath?: string;
};

export function SpreadsheetPane({ project, slug, dir, artefact, label, jumpNonce = 0,
  issueId, layerSources, articleToggle }: {
  project: string;
  slug: string;
  dir: string;
  artefact: SheetArtefact;
  label: string;
  /** Goes up on every click on a finding: the finding's own sheet comes back
   *  to the front, even after the reviewer opened another tab. */
  jumpNonce?: number;
  /** The open finding's id, to ring its cells among the layers. */
  issueId?: string;
  /** Other findings drawn on the same sheet, each in its own colour. */
  layerSources?: SheetLayerSource[];
  articleToggle?: ArticleToggle;
}) {
  const [grid, setGrid] = useState<SheetGrid | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const identity = `${project}:${dir}:${artefact.relpath || artefact.basename}:${artefact.sheet || ""}:${jumpNonce}`;
  const ownFile = artefact.relpath || artefact.basename || "";
  // What the pane shows: the open finding's file and sheet, until the
  // reviewer picks a tab; a click on a finding brings its own sheet back.
  // The pick is also kept outside the component (`pickedTabs`), so a rebuilt
  // pane shows the tab the reader chose until they click a finding again.
  const [selection, setPicked] = useState(() => pickedTabs.get(identity) ?? {
    identity, file: ownFile, basename: artefact.basename || "", sheet: artefact.sheet || "" });
  const setSelection = (v: typeof selection) => { pickedTabs.set(identity, v); setPicked(v); };
  const view = selection.identity === identity ? selection
    : pickedTabs.get(identity) ?? { identity, file: ownFile, basename: artefact.basename || "", sheet: artefact.sheet || "" };
  const sheet = view.sheet;
  const setSheet = (value: string) => setSelection({ ...view, identity, sheet: value });

  // Copy/paste cells carry a role: those findings get the whole sheet, with
  // every concerning group's cells as a layer of its own colour.
  const whole = (artefact.cells || []).some((c: any) => c && typeof c === "object" && c.role);
  const file = view.file;

  // The cells to mark on the ordinary (one-finding) sheet view: the open
  // finding's, plus every other finding's cells in the SAME file. The server
  // keeps the ones on the sheet in view, so a reviewer who switches to another
  // sheet tab sees that sheet's findings marked rather than a bare grid
  // (2026-12-16: four RNG findings on four sheets of one Source_data.xlsx,
  // and the Fig5k / Fig6c tabs showed nothing while Fig5a was the open one).
  const highlights = useMemo(() => {
    const own = (artefact.cells || []).filter((c) => c && typeof c === "object");
    const seen = new Set(own.map((c) => JSON.stringify(c)));
    const others: unknown[] = [];
    for (const src of layerSources || []) {
      if (src.id === issueId) continue;
      for (const a of (src.artefacts || []) as SheetArtefact[]) {
        if (!a || (a.relpath || a.basename) !== ownFile) continue;
        for (const c of a.cells || []) {
          if (!c || typeof c !== "object") continue;
          const k = JSON.stringify(c);
          if (seen.has(k)) continue;
          seen.add(k); others.push(c);
        }
      }
    }
    return JSON.stringify([...own, ...others]);
  }, [artefact.cells, layerSources, issueId, ownFile]);
  // The open finding's own cells, as "r:c" keys of the sheet in view, to tell
  // them from another finding's (drawn lighter). A record is one cell
  // (`row` 1-based, `col` 0-based) or an inclusive range (`row_end`/`col_end`).
  const active = grid?.sheet || sheet;
  const ownKeys = useMemo(() => {
    const out = new Set<string>();
    for (const c of (artefact.cells || []) as { row?: number; col?: number; row_end?: number; col_end?: number; sheet?: string }[]) {
      if (!c || typeof c.row !== "number" || typeof c.col !== "number") continue;
      if (c.sheet && active && String(c.sheet) !== String(active)) continue;
      const r2 = typeof c.row_end === "number" ? Math.max(c.row, c.row_end) : c.row;
      const c2 = typeof c.col_end === "number" ? Math.max(c.col, c.col_end) : c.col;
      if ((r2 - c.row + 1) * (c2 - c.col + 1) > 200_000) continue;
      for (let r = c.row; r <= r2; r++) for (let cc = c.col; cc <= c2; cc++) out.add(`${r >= 1 ? r - 1 : r}:${cc}`);
    }
    return out;
  }, [artefact.cells, active]);
  // Sheets of this file that some finding names cells on (a dot on their tabs).
  const markedSheets = useMemo(() => {
    const out = new Set<string>();
    for (const c of JSON.parse(highlights) as { sheet?: string }[]) if (c?.sheet) out.add(String(c.sheet));
    return out;
  }, [highlights]);
  const tabs = useMemo(() => {
    const out = new Map<string, SheetTab>();
    let n = 0;
    for (const src of layerSources || []) {
      const color = src.concerning ? n++ : -1;
      for (const a of (src.artefacts || []) as SheetArtefact[]) {
        const f = a?.relpath; if (!f || !a.found) continue;
        const key = `${f}\u0000${a.sheet || ""}`;
        const tab = out.get(key) || { file: f, basename: a.basename || f, sheet: a.sheet || "", colors: [] };
        if (color >= 0 && !tab.colors.includes(color)) tab.colors.push(color);
        out.set(key, tab);
      }
    }
    return [...out.values()];
  }, [layerSources]);
  const { layers, request } = useMemo(() => {
    const out: SheetLayer[] = []; const rects: unknown[] = [];
    const add = (id: string, lbl: string, title: string | undefined, color: number, cells: unknown[]) => {
      const g = out.length;
      out.push({ g, id, label: lbl, title, color });
      for (const c of cells) if (c && typeof c === "object") rects.push({ ...(c as object), g });
    };
    // A row pair whose stored cells were cut carries `row_match`: the server marks
    // every value those rows share, read from the sheet (copy_issues.whole_grid).
    const withMatch = (a: any) => [...(a.cells || []),
      ...(Array.isArray(a.row_match) ? [{ sheet: a.sheet, match_rows: a.row_match }] : [])];
    const cellsIn = (arts: unknown[] | undefined) => (arts || []).flatMap((a: any) =>
      a && (a.relpath || a.basename) === file ? withMatch(a) : []);
    (layerSources || []).filter((src) => src.concerning).forEach((src, i) => {
      const cells = cellsIn(src.artefacts);
      if (cells.length) add(src.id, src.label, src.title, i, cells);
    });
    // The open finding, when Sonnet did not call it concerning: still marked
    // (in the neutral colour) so the reviewer can see what they clicked.
    if (file === ownFile && !out.some((l) => l.id === issueId)) {
      add(issueId || "open", label, undefined, -1, withMatch(artefact));
    }
    return { layers: out, request: JSON.stringify(rects) };
  }, [layerSources, issueId, file, ownFile, label, artefact.cells]);
  // The legend names only the groups with cells on the sheet in view.
  const shownLayers = useMemo(() => {
    const on = new Set((grid?.highlights || []).map((h: any) => h.g ?? 0));
    return layers.filter((l) => on.has(l.g));
  }, [grid, layers]);
  const [truncate, setTruncateState] = useState(truncatePref.on);
  const setTruncate = (on: boolean) => { truncatePref.on = on; setTruncateState(on); };
  const selected = layers.find((l) => l.id === (issueId || "open"))?.g ?? null;

  useEffect(() => {
    if (!whole) return;
    const controller = new AbortController();
    let cancel = false;
    setGrid(null); setErr(null);
    fetch("/api/sheet", {
      method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project, slug, dir, f: file, sheet: sheet || undefined,
                             whole: true, highlights: JSON.parse(request) }),
    })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || r.statusText);
        return body;
      })
      .then((body) => { if (!cancel) setGrid(body); })
      .catch((e) => { if (!cancel) setErr(String(e.message || e)); });
    return () => { cancel = true; controller.abort(); };
  }, [whole, project, slug, dir, file, sheet, request]);

  useEffect(() => {
    if (whole) return;
    const controller = new AbortController();
    let cancel = false;
    setGrid(null); setErr(null);
    // POST: the cells of every finding in the file are too long for a URL.
    fetch("/api/sheet", {
      method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ project, slug, dir, f: artefact.relpath || artefact.basename || "",
                             sheet: sheet || undefined, highlights: JSON.parse(highlights) }),
    })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error || r.statusText);
        return body;
      })
      .then((body) => {
        if (cancel) return;
        setGrid(body);

      })
      .catch((e) => { if (!cancel) setErr(String(e.message || e)); });
    return () => { cancel = true; controller.abort(); };
  }, [whole, project, slug, dir, artefact.relpath, artefact.basename, sheet, highlights]);

  // Cell -> highlight role. A copy/paste grid names each cell's role (`k`:
  // `a` first copy, `b` second, `edit` second with an edited digit, `v` a
  // recurring value); every other grid has none and keeps the plain mark,
  // lighter (`hit-other`) for a cell only another finding names.
  const hasOwn = (artefact.cells || []).length > 0;
  const mark = useMemo(() => {
    const s = new Map<string, string>();
    for (const h of grid?.highlights || []) {
      const key = `${h.r}:${h.c}`;
      s.set(key, h.k ? `hit hit-${h.k}` : hasOwn && !ownKeys.has(key) ? "hit hit-other" : "hit");
    }
    return s;
  }, [grid, ownKeys, hasOwn]);

  // Bring the first marked cell to the middle of the grid, across as well as
  // down: the marked columns are often far to the right of column A. Only the
  // grid scrolls, never the page around it.
  useEffect(() => {
    if (whole) return;
    const box = scroller.current;
    const cell = box?.querySelector<HTMLElement>("td.hit:not(.hit-other)") || box?.querySelector<HTMLElement>("td.hit");
    if (!box || !cell) return;
    const b = box.getBoundingClientRect(), c = cell.getBoundingClientRect();
    box.scrollTop += c.top - b.top - (b.height - c.height) / 2;
    box.scrollLeft += c.left - b.left - (b.width - c.width) / 2;
  }, [grid, jumpNonce, whole]);

  const download = (rel: string) => mediaUrl(project, dir, rel, null, { download: true });
  // "download with highlighting": the file as an .xlsx coloured as on screen
  // (every sheet, every concerning group, the open finding outlined).
  const [saving, setSaving] = useState<string | null>(null);
  const downloadHighlighted = async () => {
    setSaving("preparing…");
    try {
      const r = await fetch("/api/sheet/xlsx", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ project, slug, dir, f: file, name: view.basename || undefined,
                               highlights: JSON.parse(request),
                               layers: layers.map(({ g, color, label }) => ({ g, color, label })),
                               selected }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const name = /filename\*=UTF-8''([^;]+)/.exec(r.headers.get("content-disposition") || "")?.[1];
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name ? decodeURIComponent(name) : "highlighted.xlsx";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      setSaving(null);
    } catch (e: any) {
      setSaving(`download failed: ${e?.message || e}`);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{
        display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
        padding: "6px 10px", borderBottom: "1px solid var(--line)",
        background: "var(--panel)", fontSize: 12,
      }}>
        {whole && tabs.length > 0 ? (
          <span style={{ display: "flex", gap: 4, flexWrap: "wrap", minWidth: 0 }}>
            {tabs.map((t) => {
              const on = t.file === file && t.sheet === (sheet || "");
              return (
                <button key={`${t.file}:${t.sheet}`} title={`${t.basename}${t.sheet ? ` · sheet ${t.sheet}` : ""}`}
                        onClick={() => setSelection({ identity, file: t.file, basename: t.basename, sheet: t.sheet })}
                        style={{ fontSize: 11, display: "inline-flex", alignItems: "center", gap: 4,
                                 background: on ? "var(--accent)" : "transparent",
                                 color: on ? "var(--on-accent)" : "inherit", maxWidth: 320 }}>
                  <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    &ldquo;{t.basename}&rdquo;{t.sheet ? ` · ${t.sheet}` : ""}
                  </span>
                  {t.colors.map((c) => (
                    <span key={c} style={{ width: 8, height: 8, borderRadius: 4, flex: "none",
                                           background: layerColor(c, "b") }} />
                  ))}
                </button>
              );
            })}
          </span>
        ) : (
          <>
            <strong className="mono" title={artefact.basename}
                    style={{ overflow: "hidden", textOverflow: "ellipsis",
                             whiteSpace: "nowrap", maxWidth: "46%" }}>
              {artefact.basename}
            </strong>
            <span className="muted">
              {grid?.sheet || artefact.sheet ? `sheet ${grid?.sheet || artefact.sheet}` : ""}
              {grid?.sheet && artefact.sheet && grid.sheet !== artefact.sheet
                ? ` (${label || "the open finding"} is on ${artefact.sheet})` : ""}
              {artefact.confidence === "file" ? " · file located; cells not recorded" : ""}
            </span>
          </>
        )}
        <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {whole ? (file && (<>
            <button type="button" onClick={downloadHighlighted} disabled={saving === "preparing…"}
                    title="Download this spreadsheet as .xlsx with the same highlighting as the viewer (every sheet), plus a key sheet"
                    style={{ fontSize: 11, padding: "0 6px" }}>
              {saving === "preparing…" ? "preparing…" : "download with highlighting"}
            </button>
            {saving && saving !== "preparing…" && (
              <span style={{ color: "var(--sev-impossible)" }} title={saving}>failed</span>
            )}
            <a href={download(file)} download={view.basename || true}
               title="The file exactly as the authors shared it">original</a>
          </>)) : artefact.relpath && (
            <a href={download(artefact.relpath)}
               download={artefact.basename || true}>download</a>
          )}
          {articleToggle && (
            <button type="button" onClick={articleToggle.onToggle} aria-pressed={articleToggle.shown}
                    title={articleToggle.title} style={{ fontSize: 11, padding: "0 6px" }}>
              {articleToggle.label}
            </button>
          )}
          {artefact.highlight_relpath && (
            <a href={download(artefact.highlight_relpath)}
               download={artefact.highlight_relpath.split("/").pop() || true}>
              highlighted xlsx
            </a>
          )}
        </span>
      </div>
      {!whole && grid?.sheets && grid.sheets.length > 1 && (
        <div style={{ display: "flex", gap: 4, padding: "4px 10px",
                      borderBottom: "1px solid var(--line)", overflowX: "auto" }}>
          {grid.sheets.map((name: string) => (
            <button key={name} onClick={() => setSheet(name)}
                    title={markedSheets.has(name) ? `${name}: a finding names cells on this sheet` : name}
                    style={{
                      fontSize: 11, display: "inline-flex", alignItems: "center", gap: 4,
                      background: name === grid.sheet ? "var(--accent)" : "transparent",
                      color: name === grid.sheet ? "var(--on-accent)" : "inherit",
                    }}>
              {name}
              {markedSheets.has(name) && (
                <span aria-label="has marked cells" style={{ width: 7, height: 7, borderRadius: 4, flex: "none",
                                                              background: "var(--sev-suspicious)" }} />
              )}
            </button>
          ))}
        </div>
      )}
      {err && <p style={{ color: "var(--sev-impossible)", padding: 12 }}>{err}</p>}
      {grid?.error && <p style={{ color: "var(--sev-impossible)", padding: 12 }}>{grid.error}</p>}
      {/* The whole-sheet view says nothing about its size unless it had to stop early. */}
      {grid?.preview_note && (!whole || grid.truncated) && <p className="muted" style={{padding: "4px 10px", fontSize: 11}}>{grid.preview_note}</p>}
      {grid?.truncated && !grid?.preview_note && (
        <p className="muted" style={{ padding: "4px 10px", fontSize: 11 }}>
          Showing the first {grid.n_rows} rows.
        </p>
      )}
      {whole && grid?.rows && shownLayers.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center",
                      padding: "4px 10px", borderBottom: "1px solid var(--line)", fontSize: 11 }}>
          <span className="muted">Groups marked:</span>
          {shownLayers.map((l) => (
            <span key={l.g} title={l.title || l.label}
                  style={{ display: "inline-flex", alignItems: "center", gap: 4,
                           fontWeight: l.g === selected ? 700 : 400 }}>
              <span style={{ width: 12, height: 12, display: "inline-block",
                             background: layerColor(l.color, "b"),
                             outline: l.g === selected ? "2px solid var(--fg)" : "1px solid var(--line)" }} />
              {l.label}{l.color < 0 ? " (open, not called concerning)" : ""}
            </span>
          ))}
          <span className="muted">· identical values: lighter = first copy, darker = the copy;</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 12, height: 12, display: "inline-block", background: EDIT_FILL,
                           outline: EDIT_OUTLINE }} />
            <span className="muted">one digit differs</span>
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 12, height: 12, display: "inline-block", background: EDIT2_FILL,
                           outline: EDIT_OUTLINE }} />
            <span className="muted">two or more digits differ (both copies); bold ring: the open finding</span>
          </span>
          {(() => {
            const here = selected != null && ((grid.highlights || []) as { g?: number }[]).some((h) => (h.g ?? 0) === selected);
            return (
              <button type="button" aria-pressed={truncate && here} disabled={!here}
                      title={here
                        ? "Show only the open finding's rows and columns, with one row and one column of context around each region; the rows and columns between regions are folded away (for screenshots)"
                        : "The open finding has no cells on this sheet"}
                      onClick={() => setTruncate(!truncate)}
                      className={truncate && here ? "primary" : undefined}
                      style={{ fontSize: 11, marginLeft: "auto" }}>
                {truncate && here ? "Show all" : "Truncate"}
              </button>
            );
          })()}
        </div>
      )}
      {whole && grid?.rows && (
        // The file (and sheet) on screen, right above the column letters, so a
        // screenshot of the grid names its source.
        <div className="mono" style={{ padding: "3px 10px", fontSize: 12, fontWeight: 600,
                                       borderBottom: "1px solid var(--line)", background: "var(--panel)" }}>
          &ldquo;{(view.basename || file).split("/").pop()}&rdquo;{grid.sheet ? ` · ${grid.sheet}` : ""}
        </div>
      )}
      {whole && grid?.rows && (
        <WholeSheet key={`${file}:${grid.sheet || ""}`} memoKey={`${identity}|${file}|${grid.sheet || ""}`} grid={grid as WholeGrid} layers={layers} selected={selected} jumpNonce={jumpNonce} truncate={truncate}
                    caption={`“${(view.basename || file).split("/").pop()}”${grid.sheet && grid.sheet !== (view.basename || file).split("/").pop()?.replace(/\.[^.]+$/, "") ? `, sheet ${grid.sheet}` : ""}`} />
      )}
      {!whole && grid?.rows && (
        <div ref={scroller} data-sheet-scroller style={{ overflow: "auto", flex: 1, minHeight: 0 }}>
          <table className="sheet">
            {grid.column_labels && <thead><tr><th>Row</th>{grid.column_labels.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>}
            <tbody>
              {grid.rows.map((row: string[], r: number) => {
                // A preview grid lists only some rows; say where it skips.
                const here = grid.row_numbers?.[r], before = grid.row_numbers?.[r - 1];
                const skipped = r > 0 && typeof here === "number" && typeof before === "number"
                  && here - before > 1;
                return (
                  <Fragment key={r}>
                    {skipped && (
                      <tr className="gap">
                        <td className="rowhead">⋯</td>
                        <td colSpan={row.length} className="muted">
                          {here - before - 1 === 1
                            ? `row ${before + 1} not shown`
                            : `rows ${before + 1}–${here - 1} not shown`}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td className="rowhead">{here ?? r + 1}</td>
                      {row.map((cell: string, c: number) => (
                        <td key={c} className={mark.get(`${r}:${c}`)}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
