/** Which paper pane(s) the image item page mounts. Pure, so the choice is
 *  testable apart from the page. */
import { paneDocument } from "@/lib/paneDocument";
import type { Item, Panel, PaperHead } from "@/lib/types/images";
import { canReadXml } from "@/lib/xmlFigures";

export function paperOfPanel(item: Item, panel: Panel | undefined): PaperHead | undefined {
  return item.papers.find((p) => p.dir === panel?.paper_dir) || item.paper;
}

/** True when this panel's paper is read from its XML: the panel's document
 *  role can be located in an article, and neither the panel nor its paper
 *  names a PDF (the same test the single pane has always made). */
export function readsAsXml(item: Item, panel: Panel | undefined): boolean {
  if (!panel) return false;
  const paper = paperOfPanel(item, panel);
  return paneDocument(panel, paper).kind !== "pdf" && canReadXml(panel) && !paper?.pdf;
}

/** `two_articles`: a cross-paper item whose two panels belong to two papers
 *  that are BOTH read as XML, shown side by side, each on its own figure.
 *  `single`: everything else -- one pane that follows the selected side, as
 *  before (a PDF on either side, a side that cannot be read as XML, a
 *  within-paper item, an item without exactly two panels). */
export function paperPaneLayout(item: Item): "two_articles" | "single" {
  const [a, b] = item.panels;
  return item.kind === "cross" && item.panels.length === 2 && a.paper_dir !== b.paper_dir
    && readsAsXml(item, a) && readsAsXml(item, b) ? "two_articles" : "single";
}
