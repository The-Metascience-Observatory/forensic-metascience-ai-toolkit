/** Review notes: markdown files a reviewer (a person, or a model run on the
 *  reviewer's behalf) leaves in the paper folder, named `REVIEW_NOTE.md` or
 *  `REVIEW_NOTE_<who>.md` (e.g. `REVIEW_NOTE_opus.md`). The review page shows
 *  each one above the findings. Pure: the server reads the files
 *  (`reproRepo.listReviewNotes`), this module names and orders them. */

export type ReviewNote = { name: string; text: string; mtime: string };

/** `REVIEW_NOTE.md`, or `REVIEW_NOTE` + `_`/`-`/`.` + a short suffix + `.md`. */
export const REVIEW_NOTE_NAME = /^REVIEW_NOTE(?:[_.-][A-Za-z0-9._-]{1,60})?\.md$/i;

/** The suffix after `REVIEW_NOTE`, as a reader would say it: `""` for the
 *  plain `REVIEW_NOTE.md`, `"opus"` for `REVIEW_NOTE_opus.md`. */
export function reviewNoteSuffix(name: string): string {
  return name.replace(/\.md$/i, "").replace(/^REVIEW_NOTE[_.-]?/i, "").replace(/[_.-]+/g, " ").trim();
}

/** "Review note", or "Review note · opus". */
export function reviewNoteLabel(name: string): string {
  const who = reviewNoteSuffix(name);
  return who ? `Review note · ${who}` : "Review note";
}

/** "2026-12-03 16:58" in the reader's own time zone, from an ISO time; the
 *  verdicts beside the notes read in local time too. `""` when unreadable. */
export function localStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** The plain `REVIEW_NOTE.md` first, then the rest by name. */
export function orderReviewNotes<T extends { name: string }>(notes: T[]): T[] {
  return [...notes].sort((a, b) =>
    Number(!!reviewNoteSuffix(a.name)) - Number(!!reviewNoteSuffix(b.name)) || a.name.localeCompare(b.name));
}
