/** Which document the right-hand pane draws, and who gets to decide.
 *
 * Kept DOM-free on purpose: `test/smoke.mjs` imports these directly under
 * `node --experimental-strip-types`, the same reason `haystack.ts` is pure.
 *
 * A paper that ships both a PDF and publisher XML opens in the PDF: it is the
 * document of record, and the page with the finding's figure or table is
 * highlighted there. The XML stays one click away (it reflows, and its tables
 * are real `<table>` markup). A finding anchored in the PDF only always opens
 * the PDF, since the XML would have nothing to highlight.
 */

import { jumpable, type Target } from "./targets.ts";
import type { Article, Artefact, Issue } from "./types/review.ts";

export type Surface = "pdf" | "xml" | "sheet" | "none";

/** localStorage key, namespaced like `metascience.theme` / `.split` / `.exhibit`. */
export const VIEW_KEY = "metascience.sourceView";

export const SHEET_KINDS = new Set(["xlsx", "xls", "csv", "tsv"]);

/** A stored preference we are willing to honour. Anything else is "unset". */
export function parseStoredView(raw: string | null | undefined): Surface | null {
  return raw === "pdf" || raw === "xml" ? raw : null;
}

export function sheetArtefact(issue: Issue | null | undefined): Artefact | undefined {
  return (issue?.artefacts || []).find((a) => SHEET_KINDS.has(a.kind ?? ""));
}

/** A PDF the FINDING names, as opposed to the paper's own main PDF. */
export function extraPdfArtefact(issue: Issue | null | undefined, article: Article | null | undefined): Artefact | undefined {
  return (issue?.artefacts || []).find(
    (a) => a.kind === "pdf" && a.relpath && a.relpath !== article?.pdf_relpath,
  );
}

/** Views this paper can actually render. Never offer one we cannot draw.
 *
 * `article.html` is NOT sufficient for "xml": it is also non-null for
 * `mode === "html"` (publisher HTML) and `mode === "text"` (extracted text).
 * Offering an XML toggle on those would name a format the paper does not have,
 * so the XML view is gated on `has_xml` as well.
 */
export function availableViews(
  article: Article | null | undefined,
  sheetFound: boolean,
  extraPdfFound: boolean,
): Surface[] {
  const out: Surface[] = [];
  if (extraPdfFound || article?.pdf_relpath) out.push("pdf");
  if (article?.has_xml && article?.html) out.push("xml");
  if (sheetFound) out.push("sheet");
  return out;
}

/** Where the finding can be highlighted: a jumpable PDF / XML target. */
export function findingAnchors(targets: Target[] | undefined): { pdf: boolean; xml: boolean } {
  const all = (targets || []).filter((t) => jumpable(t));
  return {
    pdf: all.some((t) => String(t.kind || "").startsWith("pdf_")),
    xml: all.some((t) => String(t.kind || "").startsWith("xml_")),
  };
}

/** The surface to draw, absent an explicit per-target jump.
 *
 * A sheet artefact keeps the priority it has always had: the finding names a
 * spreadsheet, so the spreadsheet is the evidence. A finding anchored in the
 * PDF only opens the PDF. Otherwise a stored choice wins, and with nothing
 * stored the PDF wins over the XML.
 */
export function defaultView(
  available: Surface[],
  stored: Surface | null,
  anchors?: { pdf: boolean; xml: boolean },
): Surface {
  if (available.includes("sheet")) return "sheet";
  if (anchors?.pdf && !anchors.xml && available.includes("pdf")) return "pdf";
  if (stored && available.includes(stored)) return stored;
  if (available.includes("pdf")) return "pdf";
  if (available.includes("xml")) return "xml";
  return "none";
}

/** localStorage key for the reviewer's "PDF beside the cells" choice. */
export const BESIDE_PDF_KEY = "metascience.besidePdf";

/** localStorage key for "the article (XML) beside the spreadsheet", used when
 *  the paper has no PDF; unlike the PDF it is off until the reviewer opens it. */
export const BESIDE_XML_KEY = "metascience.besideXml";

/** A third pane: the PDF beside the cell view.
 *
 * A finding anchored to CELLS (a supplementary spreadsheet, or an XML table
 * cell) is read on that cell view, which a lone source pane then never leaves;
 * the paper's own PDF beside it lets the reviewer see the same table or figure
 * as published. Offered only when both exist, shown unless the reviewer hid it.
 * `main` is the surface the middle pane draws: the spreadsheet if the finding
 * names one, else the XML.
 */
export function besidePdf(
  available: Surface[],
  hasXmlCellTarget: boolean,
  hidden: boolean,
): { eligible: boolean; shown: boolean; main: Surface | null } {
  const main: Surface | null = available.includes("sheet")
    ? "sheet"
    : hasXmlCellTarget && available.includes("xml") ? "xml" : null;
  const eligible = main !== null && available.includes("pdf");
  return { eligible, shown: eligible && !hidden, main: eligible ? main : null };
}

/** Show the toggle only when there is a real choice to make. */
export function canToggle(available: Surface[]): boolean {
  return available.includes("pdf") && available.includes("xml");
}

/** Why the XML pane is showing no mark. Never let that read as "nothing here".
 *
 * Four different facts, kept apart on purpose. An image finding has no text to
 * anchor anywhere; a supplement quote is legitimately absent from the article;
 * a PDF-only anchor is our matcher falling short; a section hit is a real but
 * imprecise locate that may scroll and must NOT mark. Collapsing them into one
 * "not found" would state the wrong thing three times out of four.
 */
export type UnanchoredReason =
  | { code: "image_finding" }
  | { code: "supplement"; file: string }
  | { code: "section_only"; section: string }
  | { code: "pdf_only" }
  | { code: "unlocated" }
  | null;

export function unanchoredReason(
  surface: Surface,
  issue: Issue | null | undefined,
  targets: Target[] | undefined,
  hasXmlQuote: boolean,
): UnanchoredReason {
  if (surface !== "xml") return null;
  if (hasXmlQuote) return null;

  const all = targets || [];
  if (all.some((t) => t.kind === "xml_cell" && jumpable(t))) return null;
  const xmlT = all.find((t) => t.kind === "xml_text");
  if (xmlT && xmlT.section) {
    return { code: "section_only", section: String(xmlT.section) };
  }
  if (issue?.kind === "image") return { code: "image_finding" };

  const sheet = sheetArtefact(issue);
  if (sheet) {
    return { code: "supplement", file: String(sheet.basename || sheet.relpath || "") };
  }
  const pdfJump = all.some(
    (t) => (t.kind === "pdf_text" || t.kind === "pdf_bbox" || t.kind === "pdf_cell")
      && jumpable(t),
  );
  if (pdfJump) return { code: "pdf_only" };
  return { code: "unlocated" };
}

// --- PDF zoom -----------------------------------------------------------
//
// 1 means "fit the pane width", which is what the PDF pane always did. The
// steps are the familiar viewer ladder rather than a continuous slider: a
// reviewer comparing a table digit against a claim wants to land on the same
// magnification twice, not somewhere near it.

export const ZOOM_KEY = "metascience.pdfZoom";
export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;
export const ZOOM_FIT = 1;

/** The step at or above `z`, clamped. Handles a stored value off the ladder. */
function stepIndex(z: number): number {
  const i = ZOOM_STEPS.findIndex((s) => s >= z - 1e-9);
  return i < 0 ? ZOOM_STEPS.length - 1 : i;
}

export function zoomIn(z: number): number {
  const i = stepIndex(z);
  // Off-ladder values step UP to the next rung, not past it.
  const next = ZOOM_STEPS[i] > z + 1e-9 ? i : i + 1;
  return ZOOM_STEPS[Math.min(next, ZOOM_STEPS.length - 1)];
}

export function zoomOut(z: number): number {
  const i = stepIndex(z);
  const prev = ZOOM_STEPS[i] < z - 1e-9 ? i : i - 1;
  return ZOOM_STEPS[Math.max(prev, 0)];
}

export function canZoomIn(z: number): boolean {
  return z < ZOOM_STEPS[ZOOM_STEPS.length - 1] - 1e-9;
}

export function canZoomOut(z: number): boolean {
  return z > ZOOM_STEPS[0] + 1e-9;
}

/** A stored zoom we are willing to honour; anything else means "fit". */
export function parseStoredZoom(raw: string | null | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return ZOOM_FIT;
  return ZOOM_STEPS.includes(n as typeof ZOOM_STEPS[number]) ? n : ZOOM_FIT;
}

export function zoomLabel(z: number): string {
  return `${Math.round(z * 100)}%`;
}
