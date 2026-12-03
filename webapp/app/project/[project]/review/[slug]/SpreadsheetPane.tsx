"use client";

import type { Artefact } from "@/lib/types/review";
import { mediaUrl } from "@/lib/mediaUrl";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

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

export function SpreadsheetPane({ project, slug, dir, artefact, label, jumpNonce = 0 }: {
  project: string;
  slug: string;
  dir: string;
  artefact: SheetArtefact;
  label: string;
  /** Goes up on every click on a finding: the finding's own sheet comes back
   *  to the front, even after the reviewer opened another tab. */
  jumpNonce?: number;
}) {
  const [grid, setGrid] = useState<SheetGrid | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const identity = `${project}:${dir}:${artefact.relpath || artefact.basename}:${artefact.sheet || ""}:${jumpNonce}`;
  const [selection, setSelection] = useState({ identity, sheet: artefact.sheet || "" });
  const sheet = selection.identity === identity ? selection.sheet : artefact.sheet || "";
  const setSheet = (value: string) => setSelection({ identity, sheet: value });

  const highlights = useMemo(
    () => JSON.stringify(artefact.cells || []),
    [artefact.cells],
  );

  useEffect(() => {
    const q = new URLSearchParams({
      project, slug, dir, f: artefact.relpath || artefact.basename || "",
    });
    if (sheet) q.set("sheet", sheet);
    if (highlights && highlights !== "[]") q.set("highlights", highlights);
    const controller = new AbortController();
    let cancel = false;
    setGrid(null); setErr(null);
    fetch(`/api/sheet?${q}`, { signal: controller.signal })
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
  }, [project, slug, dir, artefact.relpath, artefact.basename, sheet, highlights]);

  // Cell -> highlight role. A copy/paste grid names each cell's role (`k`:
  // `a` first copy, `b` second, `edit` second with an edited digit, `v` a
  // recurring value); every other grid has none and keeps the plain mark.
  const mark = useMemo(() => {
    const s = new Map<string, string>();
    for (const h of grid?.highlights || []) s.set(`${h.r}:${h.c}`, h.k ? `hit hit-${h.k}` : "hit");
    return s;
  }, [grid]);

  // Bring the first marked cell to the middle of the grid, across as well as
  // down: the marked columns are often far to the right of column A. Only the
  // grid scrolls, never the page around it.
  useEffect(() => {
    const box = scroller.current;
    const cell = box?.querySelector<HTMLElement>("td.hit");
    if (!box || !cell) return;
    const b = box.getBoundingClientRect(), c = cell.getBoundingClientRect();
    box.scrollTop += c.top - b.top - (b.height - c.height) / 2;
    box.scrollLeft += c.left - b.left - (b.width - c.width) / 2;
  }, [grid, jumpNonce]);

  const download = (rel: string) => mediaUrl(project, dir, rel, null, { download: true });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{
        display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
        padding: "6px 10px", borderBottom: "1px solid var(--line)",
        background: "var(--panel)", fontSize: 12,
      }}>
        <strong className="mono" title={artefact.basename}
                style={{ overflow: "hidden", textOverflow: "ellipsis",
                         whiteSpace: "nowrap", maxWidth: "46%" }}>
          {artefact.basename}
        </strong>
        {label && <span className="pill">{label}</span>}
        <span className="muted">
          {artefact.sheet ? `sheet ${artefact.sheet}` : ""}
          {artefact.confidence === "file" ? " · file located; cells not recorded" : ""}
        </span>
        <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          {artefact.relpath && (
            <a href={download(artefact.relpath)}
               download={artefact.basename || true}>download</a>
          )}
          {artefact.highlight_relpath && (
            <a href={download(artefact.highlight_relpath)}
               download={artefact.highlight_relpath.split("/").pop() || true}>
              highlighted xlsx
            </a>
          )}
        </span>
      </div>
      {grid?.sheets && grid.sheets.length > 1 && (
        <div style={{ display: "flex", gap: 4, padding: "4px 10px",
                      borderBottom: "1px solid var(--line)", overflowX: "auto" }}>
          {grid.sheets.map((name: string) => (
            <button key={name} onClick={() => setSheet(name)}
                    style={{
                      fontSize: 11,
                      background: name === grid.sheet ? "var(--accent)" : "transparent",
                      color: name === grid.sheet ? "var(--on-accent)" : "inherit",
                    }}>{name}</button>
          ))}
        </div>
      )}
      {err && <p style={{ color: "var(--sev-impossible)", padding: 12 }}>{err}</p>}
      {grid?.error && <p style={{ color: "var(--sev-impossible)", padding: 12 }}>{grid.error}</p>}
      {grid?.preview_note && <p className="muted" style={{padding: "4px 10px", fontSize: 11}}>{grid.preview_note}</p>}
      {grid?.truncated && !grid?.preview_note && (
        <p className="muted" style={{ padding: "4px 10px", fontSize: 11 }}>
          Showing the first {grid.n_rows} rows.
        </p>
      )}
      {grid?.rows && (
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
