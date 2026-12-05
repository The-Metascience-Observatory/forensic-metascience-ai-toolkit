"use client";

import { useState } from "react";

import { dataUri, emlToSegments, htmlToSegments, isGifBytes, parseEml, type Segment } from "@/lib/emailImport";
import { imageFileToPng, textBlock, type Block, type WriteUp } from "./WriteUpBlocks";

/** Images smaller than this either way are icons and spacers, not figures. */
const MIN_SIDE = 24;

async function toPicture(blob: Blob): Promise<Block | null> {
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) return null;
  const small = bitmap.width < MIN_SIDE || bitmap.height < MIN_SIDE;
  bitmap.close();
  if (small) return null;
  const png = await imageFileToPng(blob);
  return { key: textBlock().key, kind: "image", blob: png, url: URL.createObjectURL(png), caption: "" };
}

/** An outside image link the browser may still be allowed to read (a public
 *  host that permits it). Gmail's need the reader's login: those fail. */
async function fetchImage(src: string): Promise<Blob | null> {
  if (!/^https?:\/\//i.test(src)) return null;
  try {
    const r = await fetch(src, { mode: "cors", credentials: "omit" });
    const b = r.ok ? await r.blob() : null;
    return b && b.type.startsWith("image/") ? b : null;
  } catch { return null; }
}

/** "From an email": a saved `.eml` file, or an email pasted into the box,
 *  added to the write-up as text and image blocks in the email's order. The
 *  reviewer then trims greetings, signatures and anything else before
 *  submitting; nothing is published from here (Dan, 2026-12-04). */
export function EmailImport({ w, maxImages = 12 }: { w: WriteUp; maxImages?: number }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; warn: boolean } | null>(null);

  const add = async (segs: Segment[], spare: File[] = []) => {
    const blocks: Block[] = [];
    let missing = 0, skipped = 0;
    // A GIF in the email that arrived as a still picture: a paste carries
    // only a PNG of the first frame (Dan, 2026-12-04, s13014 close-up).
    const stillGifs: string[] = [];
    for (const s of segs) {
      if (s.kind === "text") { blocks.push(textBlock(s.markdown)); continue; }
      const blob = s.kind === "image" ? new Blob([s.bytes as BlobPart], { type: s.contentType })
        : spare.shift() ?? await fetchImage(s.src);
      if (blob && s.name && /\.gif$/i.test(s.name) && !isGifBytes(new Uint8Array(await blob.slice(0, 6).arrayBuffer()))) stillGifs.push(s.name);
      const pic = blob ? await toPicture(blob).catch(() => null) : null;
      if (pic) blocks.push(pic);
      else if (blob) skipped++;
      else missing++;
    }
    for (const f of spare) { const pic = await toPicture(f).catch(() => null); if (pic) blocks.push(pic); }
    if (!blocks.length) {
      setNote({ text: missing ? `The email's ${missing} image(s) could not be copied, and it had no text.` : "Nothing to add from that email.", warn: true });
      return;
    }
    // The email replaces the empty text boxes; anything typed stays above it.
    w.setBlocks((bs) => [...bs.filter((b) => b.kind !== "text" || b.text.trim()), ...blocks, textBlock()]);
    const pics = blocks.filter((b) => b.kind === "image").length;
    const total = w.pictures.length + pics;
    const parts = [`Added ${blocks.length - pics} text block(s) and ${pics} image(s) from the email. Remove greetings, signatures and anything not for the website before submitting.`];
    if (skipped) parts.push(`${skipped} tiny image(s) (icons, logos) left out.`);
    if (missing) parts.push(`${missing} image(s) could not be copied: they are links to your mail server. Copy each one on its own in your mail, paste it here with Ctrl+V, then move it into place with ↑ ↓ — or save the email as a .eml file and upload that instead.`);
    if (stillGifs.length) parts.push(`${stillGifs.join(", ")} ${stillGifs.length === 1 ? "is a GIF" : "are GIFs"} in the email, but pasting brought only a still picture. Remove ${stillGifs.length === 1 ? "it" : "them"} and upload the .gif file${stillGifs.length === 1 ? "" : "s"} instead (or upload the saved .eml), so the animation is kept.`);
    if (maxImages && total > maxImages) parts.push(`The website takes at most ${maxImages} images; remove ${total - maxImages}.`);
    setNote({ text: parts.join(" "), warn: missing > 0 || stillGifs.length > 0 || (!!maxImages && total > maxImages) });
  };

  const run = async (job: () => Promise<void>) => {
    setBusy(true); setNote(null);
    try { await job(); } catch (e) { setNote({ text: String(e instanceof Error ? e.message : e), warn: true }); }
    finally { setBusy(false); }
  };

  const fromFile = (f: File) => run(async () => {
    const email = parseEml(new Uint8Array(await f.arrayBuffer()));
    if (!email.html && !email.text && !email.parts.length) throw new Error("That file does not look like a saved email (.eml).");
    await add(emlToSegments(email, new DOMParser()));
  });

  const fromPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault(); e.stopPropagation(); // not the write-up's own image paste
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    void run(async () => {
      const segs: Segment[] = html ? htmlToSegments(html, new DOMParser(), dataUri)
        : text.trim() ? [{ kind: "text", markdown: text.replace(/\r\n?/g, "\n").trim() }] : [];
      await add(segs, files);
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4, border: "1px dashed var(--line)", padding: 6 }}
         data-email-import>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span className="muted">From an email:</span>
        <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}
               title="In Gmail: open the email, ⋮ → Download message. In Outlook or Apple Mail: save the message (.eml). Every image in it comes through.">
          <span>upload a saved email (.eml)</span>
          <input type="file" accept=".eml,message/rfc822" aria-label="saved email to add to the write-up" disabled={busy}
                 onChange={(e) => { const f = e.target.files?.[0]; if (f) void fromFile(f); e.target.value = ""; }} />
        </label>
      </div>
      <textarea value="" onChange={() => {}} onPaste={fromPaste} onDrop={(e) => e.preventDefault()} rows={2} disabled={busy}
                aria-label="paste an email here" style={{ width: "100%", fontSize: 12 }}
                placeholder={busy ? "reading the email…" : "…or paste an email here: select it in your mail, copy, click here, Ctrl+V (pasted images arrive as still pictures: GIFs lose their animation, so upload those, or the .eml)"} />
      {note && <p role={note.warn ? "alert" : "status"} style={{ margin: 0, fontSize: 12, color: note.warn ? "var(--warn, #b45309)" : undefined }}>{note.text}</p>}
    </div>
  );
}
