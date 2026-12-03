"use client";

import { localStamp, reviewNoteLabel, type ReviewNote } from "@/lib/reviewNotes";
import { Markdown } from "./Markdown";

/** Above the findings: each review note in the paper folder
 *  (`REVIEW_NOTE.md`, `REVIEW_NOTE_<who>.md`), rendered. Closed by default,
 *  since a note can be long and the findings come first; opening one lasts
 *  until the next paper. Nothing is drawn when the paper has none. */
export function ReviewNotes({ notes }: { notes: ReviewNote[] | undefined }) {
  if (!notes?.length) return null;
  return (
    <section className="repo-summary review-notes" data-review-notes={notes.length}>
      {notes.map((n) => (
        <details key={n.name} data-review-note={n.name}>
          <summary>
            <strong>{reviewNoteLabel(n.name)}</strong>
            <span className="muted"> ({[n.name, localStamp(n.mtime)].filter(Boolean).join(", ")})</span>
          </summary>
          <Markdown>{n.text}</Markdown>
        </details>
      ))}
    </section>
  );
}
