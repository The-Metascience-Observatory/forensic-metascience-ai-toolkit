import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";

import { listReviewNotes } from "../lib/reproRepo.ts";
import { REVIEW_NOTE_NAME, localStamp, orderReviewNotes, reviewNoteLabel, reviewNoteSuffix } from "../lib/reviewNotes.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "review-notes-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("names: which files are review notes, and how they read", () => {
  for (const ok of ["REVIEW_NOTE.md", "REVIEW_NOTE_opus.md", "review_note-dan.md", "REVIEW_NOTE.round2.md"]) {
    assert.ok(REVIEW_NOTE_NAME.test(ok), ok);
  }
  for (const no of ["REVIEW_NOTE.txt", "REVIEW_NOTES.md", "XREVIEW_NOTE.md", "REVIEW_NOTE_.md", "REVIEW_NOTE_a/b.md", "README.md"]) {
    assert.ok(!REVIEW_NOTE_NAME.test(no), no);
  }
  assert.equal(reviewNoteSuffix("REVIEW_NOTE.md"), "");
  assert.equal(reviewNoteSuffix("REVIEW_NOTE_opus_5.md"), "opus 5");
  assert.equal(reviewNoteLabel("REVIEW_NOTE.md"), "Review note");
  assert.equal(reviewNoteLabel("REVIEW_NOTE_opus.md"), "Review note · opus");
  assert.deepEqual(orderReviewNotes([{ name: "REVIEW_NOTE_z.md" }, { name: "REVIEW_NOTE_a.md" }, { name: "REVIEW_NOTE.md" }])
    .map((n) => n.name), ["REVIEW_NOTE.md", "REVIEW_NOTE_a.md", "REVIEW_NOTE_z.md"]);
  const d = new Date(2026, 11, 3, 16, 58);
  assert.equal(localStamp(d.toISOString()), "2026-12-03 16:58");
  assert.equal(localStamp("not a time"), "");
});

test("listReviewNotes: reads notes in order, skips symlinks and other files, cuts long ones", async () => {
  const paper = fs.mkdtempSync(path.join(tmp, "paper-"));
  assert.deepEqual(await listReviewNotes(paper), []);
  fs.writeFileSync(path.join(paper, "REVIEW_NOTE_opus.md"), "# Opus\n\nreport");
  fs.writeFileSync(path.join(paper, "REVIEW_NOTE.md"), "# Hand check");
  fs.writeFileSync(path.join(paper, "copy_review.json"), "{}");
  fs.mkdirSync(path.join(paper, "REVIEW_NOTE_dir.md"));
  const outside = path.join(tmp, "secret.md");
  fs.writeFileSync(outside, "not a note");
  fs.symlinkSync(outside, path.join(paper, "REVIEW_NOTE_link.md"));
  fs.writeFileSync(path.join(paper, "REVIEW_NOTE_long.md"), "x".repeat(250_000));
  const notes = await listReviewNotes(paper);
  assert.deepEqual(notes.map((n) => n.name), ["REVIEW_NOTE.md", "REVIEW_NOTE_long.md", "REVIEW_NOTE_opus.md"]);
  assert.equal(notes[0].text, "# Hand check");
  assert.match(notes[0].mtime, /^\d{4}-\d\d-\d\dT/);
  assert.ok(notes[1].text.length < 201_000 && notes[1].text.endsWith("the rest is in the file.)*"));
  assert.equal(notes[2].text, "# Opus\n\nreport");
});

test("listReviewNotes: a missing folder reads as no notes", async () => {
  assert.deepEqual(await listReviewNotes(path.join(tmp, "absent")), []);
});
