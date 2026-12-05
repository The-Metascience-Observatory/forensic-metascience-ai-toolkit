// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, test } from "vitest";

import { ReviewNotes } from "@/app/project/[project]/review/[slug]/ReviewNotes";

test("each review note is a closed fold with its label, rendered as sanitized markdown", () => {
  const a = render(<ReviewNotes notes={[
    { name: "REVIEW_NOTE.md", text: "# Hand check\n\n- rows 1-5 repeat", mtime: "2026-12-02T10:00:00.000Z" },
    { name: "REVIEW_NOTE_opus.md", text: "**Verdict:** report\n\n<script>window.pwned = 1</script>", mtime: "2026-12-03T16:00:00.000Z" },
  ]} />);
  const folds = [...document.querySelectorAll("details[data-review-note]")] as HTMLDetailsElement[];
  expect(folds.map((d) => d.getAttribute("data-review-note"))).toEqual(["REVIEW_NOTE.md", "REVIEW_NOTE_opus.md"]);
  expect(folds.every((d) => !d.open)).toBe(true);
  expect(folds[0].querySelector("summary")?.textContent).toMatch(/^Review note \(REVIEW_NOTE\.md, 2026-12-0[12] \d\d:00\)$/);
  expect(folds[1].querySelector("summary")?.textContent).toMatch(/^Review note · opus/);
  expect(folds[0].querySelector("li")?.textContent).toBe("rows 1-5 repeat");
  expect(folds[1].querySelector(".md strong")?.textContent).toBe("Verdict:");
  expect(document.querySelector("script")).toBeNull();
  a.unmount();

  const b = render(<ReviewNotes notes={[]} />);
  expect(document.querySelector("[data-review-notes]")).toBeNull();
  b.unmount();
  render(<ReviewNotes notes={undefined} />);
  expect(document.querySelector("[data-review-notes]")).toBeNull();
});
