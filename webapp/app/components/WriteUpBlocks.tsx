"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { EmailImport } from "./EmailImport";

/** An uploaded image re-encoded as PNG in the browser, so the website keeps
 *  one image format whatever the person picked (JPEG, WebP…). A GIF is kept
 *  as it is, so an animation (two panels blinking) still plays on the website
 *  (Dan, 2026-12-04). */
export async function imageFileToPng(file: Blob): Promise<Blob> {
  if (await isGif(file)) return file.type === "image/gif" ? file : new Blob([file], { type: "image/gif" });
  // Already a PNG: kept byte for byte (an image read back from the website
  // for editing stays the same file in the image store).
  if (await isPng(file)) return file.type === "image/png" ? file : new Blob([file], { type: "image/png" });
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("That file is not an image the browser can read."); });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The browser could not convert the image.");
    ctx.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("The browser could not convert the image to PNG.");
    return png;
  } finally { bitmap.close(); }
}

async function isPng(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b);
}

async function isGif(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 6).arrayBuffer());
  return String.fromCharCode(...head) === "GIF89a" || String.fromCharCode(...head) === "GIF87a";
}

/** A picture the reviewer added (pasted, uploaded, captured). */
export type Picture = { key: number; kind: "image"; blob: Blob; url: string; caption: string };
/** The form's own main figure (an image finding's summary figure), made only at
 *  submit time; it can be moved but not removed. */
export type MainFigure = { key: number; kind: "figure"; caption: string };
export type Words = { key: number; kind: "text"; text: string };
export type Block = Picture | MainFigure | Words;
export type Placed = Picture | MainFigure;

let nextKey = 1;
export const textBlock = (text = ""): Words => ({ key: nextKey++, kind: "text", text });
export const figureBlock = (): MainFigure => ({ key: nextKey++, kind: "figure", caption: "" });

/** The blocks as the website publisher takes them: the images in order, and
 *  the text with each image's place marked by a `[[image N]]` line (N counts
 *  from 1), which the website's paper page draws in place. */
export function serialiseBlocks(blocks: Block[]): { details: string; pictures: Placed[] } {
  const pictures: Placed[] = []; const parts: string[] = [];
  for (const b of blocks) {
    if (b.kind === "text") { if (b.text.trim()) parts.push(b.text.trim()); }
    else { pictures.push(b); parts.push(`[[image ${pictures.length}]]`); }
  }
  // No text at all: leave the details empty; the images still show, in order.
  const details = blocks.some((b) => b.kind === "text" && b.text.trim()) ? parts.join("\n\n") : "";
  return { details, pictures };
}

/** The write-up's blocks and what the editor does to them. */
export function useWriteUp(initial: () => Block[], onError: (e: string | null) => void) {
  const [blocks, setBlocks] = useState<Block[]>(initial);
  const live = useRef(blocks); live.current = blocks;
  useEffect(() => () => { for (const b of live.current) if (b.kind === "image") URL.revokeObjectURL(b.url); }, []);
  // A new picture goes at the end, followed by an empty text block so the next
  // paragraph can be typed straight under it.
  const addBlob = (blob: Blob, caption = "") => setBlocks((bs) =>
    [...bs, { key: nextKey++, kind: "image", blob, url: URL.createObjectURL(blob), caption }, textBlock()]);
  const addFiles = async (files: Iterable<File>) => {
    onError(null);
    for (const f of files) {
      if (!f.type.startsWith("image/")) continue;
      try { addBlob(await imageFileToPng(f)); } catch (e) { onError(String(e instanceof Error ? e.message : e)); }
    }
  };
  return { blocks, setBlocks, addBlob, addFiles, ...serialiseBlocks(blocks) };
}
export type WriteUp = ReturnType<typeof useWriteUp>;

/** Pastes of images anywhere inside `children` become picture blocks. */
export function PasteImages({ w, style, children }: { w: WriteUp; style?: React.CSSProperties; children: ReactNode }) {
  return (
    <div style={style} onPaste={(e) => {
      const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
      if (files.length) { e.preventDefault(); void w.addFiles(files); }
    }}>{children}</div>
  );
}

/** The write-up editor: Markdown text and images in any order (text, image,
 *  text, image, ...), each moved or removed, each image with a caption.
 *  `figure` draws the main figure's preview; `extraAdd` adds buttons to the
 *  "add:" row (e.g. a capture of what is on screen). */
export function WriteUpEditor({ w, figure, extraAdd, firstPlaceholder }: {
  w: WriteUp; figure?: ReactNode; extraAdd?: ReactNode; firstPlaceholder?: string;
}) {
  const { blocks, setBlocks, pictures } = w;
  const move = (i: number, d: number) => setBlocks((bs) => {
    const j = i + d; if (j < 0 || j >= bs.length) return bs;
    const out = [...bs]; [out[i], out[j]] = [out[j], out[i]]; return out;
  });
  const remove = (key: number) => setBlocks((bs) => {
    const gone = bs.find((b) => b.key === key); if (gone?.kind === "image") URL.revokeObjectURL(gone.url);
    return bs.filter((b) => b.key !== key);
  });
  const edit = (key: number, patch: Partial<Picture> | Partial<Words>) =>
    setBlocks((bs) => bs.map((b) => (b.key === key ? { ...b, ...patch } as Block : b)));
  const firstText = blocks.find((b) => b.kind === "text")?.key;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span>Write-up: text (Markdown) and images, in the order they will appear on the website
        ({pictures.length} image{pictures.length === 1 ? "" : "s"}) — paste an image with Ctrl+V anywhere in this box (a pasted image arrives as a still picture: upload a GIF as a file to keep it animated)</span>
      {blocks.map((b, i) => {
        const n = b.kind === "text" ? 0 : pictures.indexOf(b) + 1;
        const controls = (
          <span style={{ display: "flex", gap: 4 }}>
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="move up">↑</button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === blocks.length - 1} aria-label="move down">↓</button>
            {b.kind !== "figure" && <button type="button" onClick={() => remove(b.key)}>remove</button>}
          </span>
        );
        if (b.kind === "text") return (
          <div key={b.key} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <textarea value={b.text} onChange={(e) => edit(b.key, { text: e.target.value })} rows={b.key === firstText ? 5 : 3}
                      aria-label={`text block ${i + 1}`} style={{ width: "100%", lineHeight: 1.4 }}
                      placeholder={b.key === firstText ? (firstPlaceholder || "Text (optional)") : "More text (optional)"} />
            {blocks.length > 1 && controls}
          </div>
        );
        return (
          <div key={b.key} style={{ display: "flex", gap: 6, alignItems: "flex-start", border: "1px dashed var(--line)", padding: 6 }}>
            {b.kind === "image" ? (
              <a href={b.url} target="_blank" rel="noreferrer">
                <img src={b.url} alt={`image ${n}`} style={{ width: 160, maxHeight: 120, objectFit: "contain", background: "#fff", border: "1px solid var(--line)" }} />
              </a>
            ) : figure}
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="muted">Image {n}{b.kind === "figure" ? " — the figure chosen above" : ""}</span>
              <input value={b.caption} placeholder="caption (optional)" aria-label={`caption of image ${n}`}
                     onChange={(e) => edit(b.key, { caption: e.target.value })} />
              {controls}
            </div>
          </div>
        );
      })}
      <EmailImport w={w} />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <span className="muted">add:</span>
        <button type="button" onClick={() => setBlocks((bs) => [...bs, textBlock()])}>text</button>
        {extraAdd}
        <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <span className="muted">or upload images</span>
          <input type="file" accept="image/*" multiple aria-label="images to put on the website"
                 onChange={(e) => { if (e.target.files) void w.addFiles([...e.target.files]); e.target.value = ""; }} />
        </label>
      </div>
    </div>
  );
}
