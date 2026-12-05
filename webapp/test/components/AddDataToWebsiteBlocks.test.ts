import { expect, test } from "vitest";

import { serialiseBlocks } from "@/app/project/[project]/review/[slug]/AddDataToWebsite";

const img = (key: number) => ({ key, kind: "image" as const, blob: new Blob(), url: "", caption: "" });
const txt = (key: number, text: string) => ({ key, kind: "text" as const, text });

test("text and images interleave with [[image N]] markers, images in block order", () => {
  const { details, pictures } = serialiseBlocks([txt(1, "Intro "), img(2), txt(3, ""), txt(4, "More"), img(5), txt(6, " ")]);
  expect(details).toBe("Intro\n\n[[image 1]]\n\nMore\n\n[[image 2]]");
  expect(pictures.map((p) => p.key)).toEqual([2, 5]);
});

test("images with no text leave the details empty", () => {
  expect(serialiseBlocks([img(1), txt(2, "")]).details).toBe("");
});
