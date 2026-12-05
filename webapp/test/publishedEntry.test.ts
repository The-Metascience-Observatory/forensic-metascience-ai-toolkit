// A published website entry read back into the "add to website" form (Dan, 2026-12-04).
import assert from "node:assert/strict";
import { test } from "vitest";

import { EXTRA_ALT, entryForEdit, pageIdForDoi } from "../lib/publishedEntry";

const img = (h: string, ext = "png", alt = EXTRA_ALT) => ({ src: `https://img.metascienceobservatory.org/img/${h}.${ext}`, width: 10, height: 5, alt });
const page = {
  id: "10.1186--s13014-020-01662-9",
  entries: [{
    project: "authors-with-retractions-scan", display_from: "2026-12-04", one_line: "Figure 6 overlaps.",
    summary_md: "[[image 1]]\n\n[[image 2]]\n\nI also found overlaps in figure 4.\n\n[[image 3]]",
    findings: [{ images: [img("aaaaaaaaaaaaaaaaaaaaaaaa", "png", "Annotated Figure 6 with the matching regions outlined."),
                          img("bbbbbbbbbbbbbbbbbbbbbbbb"), { ...img("cccccccccccccccccccccccc", "gif"), caption: "blink" }] }],
  }],
  timeline: [{ kind: "pubpeer_submitted", date: "2026-12-03", url: null },
             { kind: "pubpeer_submitted", date: "2026-12-04", url: "https://pubpeer.com/publications/1931686F7CAB89C975707A26DEFDEA" }],
};

test("the write-up, images in place, the figure, and the PubPeer post with a link", () => {
  const e = entryForEdit(page, ["authors-with-retractions-scan"])!;
  assert.deepEqual(e.blocks, [{ kind: "image", index: 0 }, { kind: "image", index: 1 },
    { kind: "text", text: "I also found overlaps in figure 4." }, { kind: "image", index: 2 }]);
  assert.equal(e.figure, 0);
  assert.equal(e.images[2].caption, "blink");
  assert.equal(e.pubpeerUrl, "https://pubpeer.com/publications/1931686F7CAB89C975707A26DEFDEA");
  assert.equal(e.submitted, "2026-12-04");
  assert.equal(e.comment, "Figure 6 overlaps.");
});

test("no PubPeer link yet: empty, so the editor can add one; unplaced images go at the end", () => {
  const e = entryForEdit({ ...page, timeline: [], entries: [{ ...page.entries[0], summary_md: "Only text." }] })!;
  assert.equal(e.pubpeerUrl, "");
  assert.deepEqual(e.blocks.map((b) => b.kind), ["text", "image", "image", "image"]);
});

test("an image not in the website's own store is refused", () => {
  const bad = { ...page, entries: [{ ...page.entries[0], findings: [{ images: [{ ...img("x"), src: "https://evil.example/a.png" }] }] }] };
  assert.equal(entryForEdit(bad), null);
});

test("page ids follow the publisher's rule, and the reviewed day is read for the copy-paste form", () => {
  assert.equal(pageIdForDoi("10.3389/FPHAR.2022.870699"), "10.3389--fphar.2022.870699");
  assert.equal(pageIdForDoi("https://doi.org/10.1002/(SICI)1097:x<1>"), "10.1002--(sici)1097_x_1_");
  const e = entryForEdit({ ...page, timeline: [{ kind: "human_reviewed", date: "2026-12-03", project: "authors-with-retractions-scan" }] })!;
  assert.equal(e.reviewed, "2026-12-03");
});
