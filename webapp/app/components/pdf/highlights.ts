/** Reviewer text highlights in `PdfPane`: a text selection becomes yellow
 *  rectangles on its pages. Rectangles are stored as fractions of the page
 *  (0..1), so they survive zoom and re-render, and are kept per PDF in this
 *  browser only (a per-viewer convenience, never shared or published). */

import type { PageSlot } from "./textLayer";

export type Highlight = { page: number; rects: [number, number, number, number][] };

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/** The selection's client rectangles, assigned to the page each falls on and
 *  converted to page fractions. Empty when nothing on a page is selected. */
export function highlightsFromRects(rects: Rect[], pageRects: { page: number; rect: Rect }[]): Highlight[] {
  const byPage = new Map<number, Highlight["rects"]>();
  for (const r of rects) {
    if (r.width < 1 || r.height < 1) continue;
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    const hit = pageRects.find(({ rect: p }) => cx >= p.left && cx <= p.right && cy >= p.top && cy <= p.bottom);
    if (!hit) continue;
    const p = hit.rect;
    const f = (v: number, lo: number, size: number) => Math.max(0, Math.min(1, (v - lo) / size));
    const list = byPage.get(hit.page) || [];
    list.push([f(r.left, p.left, p.width), f(r.top, p.top, p.height), f(r.right, p.left, p.width), f(r.bottom, p.top, p.height)]);
    byPage.set(hit.page, list);
  }
  return [...byPage].map(([page, list]) => ({ page, rects: list }));
}

/** The current selection inside `host`, as highlights; null when there is none. */
export function selectionHighlights(host: HTMLElement, slots: PageSlot[]): Highlight[] | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  if (!host.contains(range.commonAncestorContainer)) return null;
  const pageRects = slots.map((s, i) => ({ page: i + 1, rect: s.wrap.getBoundingClientRect() }));
  const found = highlightsFromRects([...range.getClientRects()], pageRects);
  return found.length ? found : null;
}

/** Repaint every page's highlight layer from `highlights`. */
export function paintHighlights(slots: PageSlot[], highlights: Highlight[]) {
  slots.forEach((slot, i) => {
    let layer = slot.wrap.querySelector<HTMLDivElement>(":scope > .pdf-highlight-overlay");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "pdf-overlay pdf-highlight-overlay";
      slot.wrap.insertBefore(layer, slot.wrap.querySelector(".textLayer"));
    }
    layer.replaceChildren();
    for (const h of highlights) {
      if (h.page !== i + 1) continue;
      for (const [x0, y0, x1, y1] of h.rects) {
        const d = document.createElement("div");
        d.className = "pdf-user-highlight";
        Object.assign(d.style, { left: `${x0 * 100}%`, top: `${y0 * 100}%`,
          width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });
        layer.appendChild(d);
      }
    }
  });
}

const key = (url: string) => `pdf.highlights.${url}`;

export function loadHighlights(url: string): Highlight[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(key(url)) || "[]");
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

export function saveHighlights(url: string, highlights: Highlight[]) {
  try {
    if (highlights.length) window.localStorage.setItem(key(url), JSON.stringify(highlights));
    else window.localStorage.removeItem(key(url));
  } catch { /* per-viewer only */ }
}
