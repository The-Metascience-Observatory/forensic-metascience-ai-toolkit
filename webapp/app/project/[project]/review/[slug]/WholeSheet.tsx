"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/** One copy/paste group drawn on the sheet: its colour slot and its label. */
export type SheetLayer = { g: number; id: string; label: string; title?: string; color: number };

/** The whole-sheet grid `/api/sheet` returns with `whole: true`. */
export type WholeGrid = {
  rows: string[][]; column_labels: string[];
  highlights?: { r: number; c: number; k?: string; g?: number }[];
};

/** COLOUR CONVENTION (Dan, 2026-12-03): identical copied values are blue or
 *  other cool colours, one per group; values that differ in their digits are
 *  warm (orange for one digit, red-pink for two or more). So the group hues
 *  below avoid red, orange, yellow and pink, and no warm colour means "same". */
const HUES = [210, 140, 270, 185, 235, 110, 290, 160, 250, 195, 125, 220];
/** The open finding when Sonnet did not call it concerning: slate grey-blue. */
const NEUTRAL = -1;

export function layerColor(color: number, role = "a"): string {
  if (color === NEUTRAL) {
    return role === "b" || role === "edit" || role === "edit2" ? "rgba(90, 110, 140, 0.45)" : "rgba(120, 140, 170, 0.28)";
  }
  const h = HUES[color % HUES.length];
  // Second copy darker than the first; past the palette, a lighter ring.
  const light = color >= HUES.length ? 68 : 55;
  return `hsla(${h}, 80%, ${light}%, ${role === "b" || role === "edit" || role === "edit2" ? 0.55 : 0.28})`;
}

/** Cells that differ between the two copies in their digits, on both copies:
 *  orange for one digit, red-pink for two or more (a swap, an added or dropped
 *  digit). Warm colours are kept for these only. */
export const EDIT_FILL =
  "rgba(255, 165, 50, 0.60)";
export const EDIT2_FILL =
  "rgba(235, 55, 95, 0.55)";
export const EDIT_OUTLINE = "1px solid rgb(205, 95, 40)";
/** The fill for an edited cell's role, or null for any other role. */
export const editFill = (k: string) =>
  k === "edit" || k === "edit_a" ? EDIT_FILL : k === "edit2" || k === "edit2_a" ? EDIT2_FILL : null;

/** The open whole-sheet view's "picture of what is on screen", for "Add to
 *  website": the rows and columns in view drawn as a PNG, with the same
 *  colours and ring, on a white page. Null when no whole sheet is open. */
export const sheetCapture: { current: null | (() => Promise<{ blob: Blob; caption: string }>) } = { current: null };

/** Where the reader left each sheet (`memoKey`: finding, file, sheet, jump). A
 *  rebuilt pane comes back to it instead of re-centring on the finding. */
const scrollMemo = new Map<string, { top: number; left: number }>();

const OVERSCAN = 40;
/** Empty rows drawn below the sheet's last row, so the last rows can be
 *  scrolled up the pane (and screenshotted with room below them). */
const BLANK_ROWS = 60;
const COL_OVERSCAN = 6;
const COL_MIN = 34, COL_MAX = 220, CHAR_W = 6.7, PAD = 14, ROWHEAD_W = 52;

/** Every row of the sheet, drawn only where it is in view. Cells of each
 *  layer take its colour; the selected layer's cells are ringed with a bold
 *  line along the set's outer edge, and the set is brought to the middle of
 *  the pane on every new selection (`jumpNonce`). */
/** Display rows in truncated mode: a sheet row, a gap standing for hidden
 *  rows, or an empty filler row below the last region. */
const GAP = -1, FILLER = -2;
/** Width of the narrow column standing for folded columns. */
const COLGAP_W = 26;

/** Fold a line of rows or columns down to `keep`: display index -> sheet
 *  index (or GAP), what each gap hides, and sheet index -> display index. */
function fold(keep: Set<number>) {
  const items: number[] = []; const gaps = new Map<number, [number, number]>();
  const index = new Map<number, number>();
  let prev = -1;
  for (const r of [...keep].sort((a, b) => a - b)) {
    if (prev >= 0 && r > prev + 1) { gaps.set(items.length, [prev + 1, r - 1]); items.push(GAP); }
    index.set(r, items.length); items.push(r); prev = r;
  }
  return { items, gaps, index };
}

export function WholeSheet({ grid, layers, selected, jumpNonce, caption = "", memoKey: baseKey = "", truncate = false }: {
  grid: WholeGrid;
  layers: SheetLayer[];
  /** Layer (`g`) of the open finding, or null. */
  selected: number | null;
  jumpNonce: number;
  /** Names the file and sheet under a captured picture. */
  caption?: string;
  /** Keys the remembered scroll position (changes on a new jump). */
  memoKey?: string;
  /** Show only the open finding's rows and columns, each region with one row
   *  and one column of context around it; the rows between regions fold into
   *  one gap row, the columns between them into one narrow gap column. */
  truncate?: boolean;
}) {
  const memoKey = truncate ? `${baseKey}|truncated` : baseKey;
  const box = useRef<HTMLDivElement | null>(null);
  const head = useRef<HTMLTableSectionElement | null>(null);
  const probe = useRef<HTMLTableRowElement | null>(null);
  const [rowH, setRowH] = useState(19);
  const [view, setView] = useState({ top: 0, height: 600, left: 0, width: 1200 });

  // Truncated layout: display index -> sheet row (or GAP / FILLER), the
  // rows each gap hides, and sheet row -> display index. Null: every row.
  // `colLayout` is the same for columns.
  const [layout, colLayout] = useMemo(() => {
    if (!truncate || selected == null) return [null, null];
    const lastR = grid.rows.length - 1, lastC = grid.column_labels.length - 1;
    const rows = new Set<number>(), cols = new Set<number>();
    for (const h of grid.highlights || []) {
      if ((h.g ?? 0) !== selected) continue;
      for (let d = -1; d <= 1; d++) {
        if (h.r + d >= 0 && h.r + d <= lastR) rows.add(h.r + d);
        if (h.c + d >= 0 && h.c + d <= lastC) cols.add(h.c + d);
      }
    }
    return [rows.size ? fold(rows) : null, cols.size ? fold(cols) : null];
  }, [grid, selected, truncate]);
  /** The sheet row at a display index (GAP, FILLER, or a row past the data). */
  const rowAt = (i: number) => !layout ? i : i < layout.items.length ? layout.items[i] : FILLER;
  const indexOf = (r: number) => (layout ? layout.index.get(r) : r) ?? r;
  /** The sheet column at a display column (or GAP), and the reverse. */
  const colOf = (d: number) => colLayout ? colLayout.items[d] : d;
  const colIndexOf = (c: number) => (colLayout ? colLayout.index.get(c) : c) ?? c;
  const colGapTitle = (d: number) => {
    const [a, b] = colLayout?.gaps.get(d) || [0, 0];
    return a === b ? `column ${grid.column_labels[a]} hidden` : `columns ${grid.column_labels[a]}–${grid.column_labels[b]} hidden`;
  };

  // Column widths from the longest text in each column: fixed, so the
  // columns do not jump as rows scroll in and out of view. One per display
  // column (every sheet column unless some are folded away).
  const sheetWidths = useMemo(() => {
    const n = grid.column_labels.length;
    const w = new Array<number>(n).fill(0);
    for (const row of grid.rows) {
      for (let c = 0; c < n; c++) { const l = row[c]?.length || 0; if (l > w[c]) w[c] = l; }
    }
    return w.map((l, c) => Math.max(COL_MIN, Math.min(COL_MAX,
      Math.max(l, grid.column_labels[c].length) * CHAR_W + PAD)));
  }, [grid]);
  const widths = useMemo(() => !colLayout ? sheetWidths
    : colLayout.items.map((c) => c === GAP ? COLGAP_W : sheetWidths[c]), [sheetWidths, colLayout]);
  const lefts = useMemo(() => {
    const out = [ROWHEAD_W]; for (const w of widths) out.push(out[out.length - 1] + w); return out;
  }, [widths]);

  const color = useMemo(() => new Map(layers.map((l) => [l.g, l.color])), [layers]);
  // Cell -> its layers' roles; the order of `layers` decides which colour a
  // shared cell shows, unless the selected layer is among them.
  const marks = useMemo(() => {
    const m = new Map<string, { g: number; k: string }[]>();
    for (const h of grid.highlights || []) {
      const g = h.g ?? 0; if (!color.has(g)) continue;
      const key = `${h.r}:${h.c}`; const list = m.get(key) || [];
      list.push({ g, k: h.k || "a" }); m.set(key, list);
    }
    return m;
  }, [grid, color]);
  const chosen = useMemo(() => {
    const s = new Set<string>();
    if (selected == null) return s;
    for (const h of grid.highlights || []) if ((h.g ?? 0) === selected) s.add(`${h.r}:${h.c}`);
    return s;
  }, [grid, selected]);

  useLayoutEffect(() => {
    const h = probe.current?.getBoundingClientRect().height;
    if (h && Math.abs(h - rowH) > 0.5) setRowH(h);
  });

  useEffect(() => {
    const el = box.current; if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      if (memoRef.current) scrollMemo.set(memoRef.current, { top: el.scrollTop, left: el.scrollLeft });
      setView({ top: el.scrollTop, height: el.clientHeight, left: el.scrollLeft, width: el.clientWidth });
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(read); };
    read();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll); ro.observe(el);
    return () => { el.removeEventListener("scroll", onScroll); ro.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, []);

  // Centre the selected set: its bounding box when it fits in the pane,
  // otherwise its top-left corner a little in from the pane's edge. Once per
  // finding, sheet and jump: a pane rebuilt later returns to where the reader
  // scrolled, and a re-measured row height re-centres only if they have not
  // scrolled since.
  const memoRef = useRef(memoKey);
  memoRef.current = memoKey;
  const centred = useRef<{ key: string; top: number; left: number } | null>(null);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const key = `${memoKey}|${selected}`;
    if (centred.current?.key === key
        && (Math.abs(el.scrollTop - centred.current.top) > 2 || Math.abs(el.scrollLeft - centred.current.left) > 2)) return;
    const saved = centred.current?.key === key ? null : scrollMemo.get(memoKey);
    if (saved) {
      el.scrollTop = saved.top; el.scrollLeft = saved.left;
      centred.current = { key, top: -1e9, left: -1e9 };  // never re-centre this one
      return;
    }
    if (selected == null) return;
    let r0 = Infinity, r1 = -1, c0 = Infinity, c1 = -1;
    for (const h of grid.highlights || []) {
      if ((h.g ?? 0) !== selected) continue;
      r0 = Math.min(r0, h.r); r1 = Math.max(r1, h.r); c0 = Math.min(c0, h.c); c1 = Math.max(c1, h.c);
    }
    if (r1 < 0) return;
    const headH = head.current?.getBoundingClientRect().height || rowH;
    const top = headH + indexOf(r0) * rowH, bottom = headH + (indexOf(r1) + 1) * rowH;
    const visH = el.clientHeight - headH;
    el.scrollTop = bottom - top <= visH
      ? (top + bottom) / 2 - headH - visH / 2
      : top - headH - rowH * 2;
    const left = lefts[colIndexOf(c0)], right = lefts[colIndexOf(c1) + 1];
    const visW = el.clientWidth - ROWHEAD_W;
    el.scrollLeft = right - left <= visW
      ? (left + right) / 2 - ROWHEAD_W - visW / 2
      : left - ROWHEAD_W - 40;
    centred.current = { key, top: el.scrollTop, left: el.scrollLeft };
  }, [grid, selected, jumpNonce, rowH, lefts, memoKey, layout]);

  const n = (layout ? layout.items.length : grid.rows.length) + BLANK_ROWS;
  const first = Math.max(0, Math.floor(view.top / rowH) - OVERSCAN);
  const last = Math.min(n, Math.ceil((view.top + view.height) / rowH) + OVERSCAN);
  const ring = "var(--fg)";
  // Columns in view, found by binary search over the fixed column edges.
  const nCols = widths.length;
  const colAt = (x: number) => {
    let lo = 0, hi = nCols;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (lefts[mid + 1] <= x) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const cFirst = Math.max(0, colAt(view.left + ROWHEAD_W) - COL_OVERSCAN);
  const cLast = Math.min(nCols, colAt(view.left + view.width) + 1 + COL_OVERSCAN);
  const padLeft = lefts[cFirst] - ROWHEAD_W, padRight = lefts[nCols] - lefts[cLast];
  const shown = Array.from({ length: Math.max(0, cLast - cFirst) }, (_, i) => cFirst + i);
  const span = shown.length + 3;

  const cellStyle = (r: number, c: number): React.CSSProperties | undefined => {
    const key = `${r}:${c}`; const list = marks.get(key);
    if (!list) return undefined;
    const pick = list.find((x) => x.g === selected) || list[0];
    const style: React.CSSProperties = { background: layerColor(color.get(pick.g) ?? NEUTRAL, pick.k) };
    const edited = editFill(pick.k);
    if (edited) {
      // Cells that differ in their digits, on both copies: the same blues for
      // every group (light: one digit, darker: two or more).
      style.background = edited;
      style.outline = EDIT_OUTLINE;
    }
    if (chosen.has(key)) {
      const s: string[] = [];
      if (!chosen.has(`${r - 1}:${c}`)) s.push(`inset 0 3px 0 0 ${ring}`);
      if (!chosen.has(`${r + 1}:${c}`)) s.push(`inset 0 -3px 0 0 ${ring}`);
      if (!chosen.has(`${r}:${c - 1}`)) s.push(`inset 3px 0 0 0 ${ring}`);
      if (!chosen.has(`${r}:${c + 1}`)) s.push(`inset -3px 0 0 0 ${ring}`);
      if (s.length) style.boxShadow = s.join(", ");
      style.fontWeight = 700;
    }
    return style;
  };

  // What a capture needs, current on every render.
  const live = useRef({ grid, marks, chosen, color, selected, widths, lefts, rowH, caption, layout, colLayout, n });
  live.current = { grid, marks, chosen, color, selected, widths, lefts, rowH, caption, layout, colLayout, n };
  useEffect(() => {
    const capture = async () => {
      const el = box.current; const L = live.current;
      if (!el) throw new Error("The spreadsheet is not open.");
      const headH = head.current?.getBoundingClientRect().height || L.rowH;
      const r0 = Math.max(0, Math.floor(el.scrollTop / L.rowH));
      const at = (i: number) => !L.layout ? i : i < L.layout.items.length ? L.layout.items[i] : FILLER;
      const r1 = Math.min(L.n, r0 + 150,
        Math.ceil((el.scrollTop + el.clientHeight - headH) / L.rowH));
      let lo = 0; while (lo < L.widths.length - 1 && L.lefts[lo + 1] <= el.scrollLeft + ROWHEAD_W) lo++;
      let hi = lo; while (hi < L.widths.length && L.lefts[hi] < el.scrollLeft + el.clientWidth && hi - lo < 60) hi++;
      // Display columns in view, and the sheet column (or GAP) each one shows.
      const cols = Array.from({ length: hi - lo }, (_, i) => lo + i);
      const sc = (d: number) => L.colLayout ? L.colLayout.items[d] : d;
      const GAPFILL = "#f4f6f8";
      const H = 20, scale = 2;
      const width = ROWHEAD_W + cols.reduce((a, c) => a + L.widths[c], 0);
      const height = H * (r1 - r0 + 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(width * scale); canvas.height = Math.ceil(height * scale);
      const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("The browser could not draw the picture.");
      ctx.scale(scale, scale);
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, width, height);
      ctx.font = "11px ui-monospace, Menlo, Consolas, monospace"; ctx.textBaseline = "middle";
      const xs: number[] = []; { let x = ROWHEAD_W; for (const c of cols) { xs.push(x); x += L.widths[c]; } }
      const cell = (x: number, y: number, w: number, text: string, fill: string | null, bold = false, muted = false) => {
        if (fill) { ctx.fillStyle = fill; ctx.fillRect(x, y, w, H); }
        ctx.strokeStyle = "#d5dde5"; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w, H);
        ctx.save(); ctx.beginPath(); ctx.rect(x + 3, y, w - 6, H); ctx.clip();
        ctx.fillStyle = muted ? "#5c6770" : "#1a1f26";
        ctx.font = `${bold ? "700 " : ""}11px ui-monospace, Menlo, Consolas, monospace`;
        ctx.fillText(text, x + 5, y + H / 2); ctx.restore();
      };
      cell(0, 0, ROWHEAD_W, "", "#eef1f5");
      cols.forEach((c, i) => cell(xs[i], 0, L.widths[c], sc(c) === GAP ? "⋯" : L.grid.column_labels[sc(c)], "#eef1f5", sc(c) !== GAP, true));
      const shownRows: number[] = [];
      for (let i = r0; i < r1; i++) {
        const r = at(i), y = H * (i - r0 + 1);
        if (r === FILLER) { cell(0, y, ROWHEAD_W, "", "#eef1f5"); cols.forEach((c, j) => cell(xs[j], y, L.widths[c], "", sc(c) === GAP ? GAPFILL : null)); continue; }
        if (r === GAP) {
          const [a, b] = L.layout?.gaps.get(i) || [0, 0];
          cell(0, y, ROWHEAD_W, "⋯", "#eef1f5", false, true);
          cell(ROWHEAD_W, y, width - ROWHEAD_W, a === b ? `row ${a + 1} hidden` : `rows ${a + 1}–${b + 1} hidden`, "#f4f6f8", false, true);
          continue;
        }
        shownRows.push(r);
        cell(0, y, ROWHEAD_W, String(r + 1), "#eef1f5", false, true);
        cols.forEach((d, i) => {
          const c = sc(d);
          if (c === GAP) { cell(xs[i], y, L.widths[d], "", GAPFILL); return; }
          const list = L.marks.get(`${r}:${c}`);
          const pick = list && (list.find((m) => m.g === L.selected) || list[0]);
          const fill = !pick ? null : editFill(pick.k) ?? layerColor(L.color.get(pick.g) ?? NEUTRAL, pick.k);
          cell(xs[i], y, L.widths[d], L.grid.rows[r]?.[c] ?? "", fill, L.chosen.has(`${r}:${c}`));
        });
      }
      // The open finding's ring, along the outer edge of its cells.
      ctx.strokeStyle = "#1a1f26"; ctx.lineWidth = 2.5;
      for (let d = r0; d < r1; d++) cols.forEach((dc, i) => {
        const r = at(d), c = sc(dc);
        if (r < 0 || c < 0 || !L.chosen.has(`${r}:${c}`)) return;
        const x = xs[i], y = H * (d - r0 + 1), w = L.widths[dc];
        const line = (a: number, b: number, cc: number, d: number) => { ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(cc, d); ctx.stroke(); };
        if (!L.chosen.has(`${r - 1}:${c}`)) line(x, y + 1, x + w, y + 1);
        if (!L.chosen.has(`${r + 1}:${c}`)) line(x, y + H - 1, x + w, y + H - 1);
        if (!L.chosen.has(`${r}:${c - 1}`)) line(x + 1, y, x + 1, y + H);
        if (!L.chosen.has(`${r}:${c + 1}`)) line(x + w - 1, y, x + w - 1, y + H);
      });
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
      if (!blob) throw new Error("The browser could not make the PNG.");
      const shownCols = cols.map(sc).filter((c) => c !== GAP);
      const colsFolded = shownCols.length < cols.length;
      const where = shownCols.length && shownRows.length
        ? `${L.grid.column_labels[shownCols[0]]}${shownRows[0] + 1}:${L.grid.column_labels[shownCols[shownCols.length - 1]]}${shownRows[shownRows.length - 1] + 1}${L.layout ? ` (rows${colsFolded ? " and columns" : ""} between regions hidden)` : ""}`
        : "";
      return { blob, caption: [L.caption, where].filter(Boolean).join(", ") };
    };
    sheetCapture.current = capture;
    return () => { if (sheetCapture.current === capture) sheetCapture.current = null; };
  }, []);

  return (
    <div ref={box} data-sheet-scroller style={{ overflow: "auto", flex: 1, minHeight: 0 }}>
      <table className="sheet sheet-whole" style={{ tableLayout: "fixed", width: lefts[lefts.length - 1] }}>
        <colgroup>
          <col style={{ width: ROWHEAD_W }} />
          <col style={{ width: padLeft }} />
          {shown.map((c) => <col key={c} style={{ width: widths[c] }} />)}
          <col style={{ width: padRight }} />
        </colgroup>
        <thead ref={head}>
          <tr>
            <th>Row</th><th className="pad" />
            {shown.map((d) => colOf(d) === GAP
              ? <th key={d} className="colgap" title={colGapTitle(d)}>⋯</th>
              : <th key={d}>{grid.column_labels[colOf(d)]}</th>)}
            <th className="pad" />
          </tr>
        </thead>
        <tbody>
          {first > 0 && <tr aria-hidden className="pad" style={{ height: first * rowH }}><td colSpan={span} /></tr>}
          {Array.from({ length: Math.max(0, last - first) }, (_, i) => {
            const d = first + i, r = rowAt(d);
            if (r === GAP) {
              const [a, b] = layout?.gaps.get(d) || [0, 0];
              return (
                <tr key={`gap${d}`} className="gap">
                  <td className="rowhead">⋯</td>
                  <td colSpan={span - 1} className="muted">
                    <span style={{ position: "sticky", left: ROWHEAD_W + 6 }}>
                      {a === b ? `row ${a + 1} hidden` : `rows ${a + 1}–${b + 1} hidden`}
                    </span>
                  </td>
                </tr>
              );
            }
            const row = r === FILLER ? [] : grid.rows[r] ?? [];
            return (
              <tr key={d} ref={i === 0 ? probe : undefined}>
                <td className="rowhead">{r === FILLER ? "" : r + 1}</td>
                <td className="pad" />
                {shown.map((d) => {
                  const c = colOf(d);
                  if (c === GAP) return <td key={d} className="colgap" title={colGapTitle(d)} />;
                  const cell = row[c] ?? "";
                  return <td key={d} style={r < 0 ? undefined : cellStyle(r, c)} title={cell.length > 30 ? cell : undefined}>{cell}</td>;
                })}
                <td className="pad" />
              </tr>
            );
          })}
          {last < n && <tr aria-hidden className="pad" style={{ height: (n - last) * rowH }}><td colSpan={span} /></tr>}
        </tbody>
      </table>
    </div>
  );
}
