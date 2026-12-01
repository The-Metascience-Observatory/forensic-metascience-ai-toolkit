"use client";

import { useEffect, useState } from "react";
import type { Item } from "@/app/images/lib";
import { isoDate, normalisePubpeerUrl } from "@/lib/websiteFinding";

/** An uploaded image re-encoded as PNG in the browser, so the website keeps
 *  one image format whatever the person picked (JPEG, WebP, GIF's first frame…). */
export async function imageFileToPng(file: Blob): Promise<Blob> {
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

type WebsiteResult = { id: string; website: string; page: string; replaced?: boolean; embargoOverridden?: string; snapshotError?: string };

/** "Add to website": the PubPeer link and comment for this finding, sent
 *  with the current summary figure to the Observatory website's findings publisher. */
export function AddToWebsite({ project, item, exportBlob, onClose }: {
  project: string; item: Item; exportBlob: () => Promise<Blob>; onClose: () => void;
}) {
  const dirs = [...new Set(item.panels.map(p => p.paper_dir).filter(Boolean))];
  const [dir, setDir] = useState(dirs[0] || "");
  const [url, setUrl] = useState("");
  const [summary, setSummary] = useState("");
  const [date, setDate] = useState(isoDate());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<WebsiteResult | null>(null);
  // Set when the server refuses because the corpus is under a selection embargo;
  // the override is then offered, for this one finding, as "submit anyway".
  const [embargo, setEmbargo] = useState<string | null>(null);
  // Set when the paper is already on the website: the id of that entry, offered for replacing.
  const [existing, setExisting] = useState<string | null>(null);
  const [embargoOverride, setEmbargoOverride] = useState(false);
  // "generated" sends the summary figure as shown; "upload" sends a file the person picked instead.
  const [imageSource, setImageSource] = useState<"generated" | "upload">("generated");
  const [upload, setUpload] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!upload) { setUploadPreview(null); return; }
    const u = URL.createObjectURL(upload); setUploadPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [upload]);
  const imageOk = imageSource === "generated" || !!upload;
  const urlOk = !!normalisePubpeerUrl(url);
  const labels = [...new Set(item.panels.map(p => p.figure_label).filter(Boolean))].join(" and ");

  async function submit(override = embargoOverride, replace: string | null = null) {
    setBusy(true); setError(null);
    try {
      const form = new FormData();
      form.set("project", project); form.set("dir", dir);
      form.set("pubpeerUrl", url); form.set("summary", summary); form.set("submitted", date);
      form.set("alt", `Annotated ${labels || "figure"} with the matching regions outlined.`);
      form.set("image", imageSource === "upload" && upload ? await imageFileToPng(upload) : await exportBlob(), "summary.png");
      if (override) form.set("embargoOverride", "submit-anyway");
      if (replace) form.set("replace", replace);
      const response = await fetch("/api/images/website", { method: "POST", body: form });
      const body = await response.json().catch(() => ({}));
      if (response.status === 403 && body.code === "embargo") { setEmbargo(String(body.marker || "")); return; }
      if (response.status === 409 && body.code === "exists") { setEmbargoOverride(override); setEmbargo(null); setExisting(String(body.id || "")); return; }
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setDone(body as WebsiteResult);
    } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    finally { setBusy(false); }
  }

  const box = { border: "1px solid var(--line)", borderRadius: 6, padding: 10, display: "flex", flexDirection: "column" as const, gap: 6 };
  if (done) return (
    <div style={box}>
      <span>{done.replaced ? "Replaced the website entry" : "Added to the website as"} <b>{done.id}</b>. The figure is in the
        website's image store and the site snapshot in <code>{done.website}</code> is rewritten. Nothing is public until the
        website is committed and deployed.</span>
      {done.snapshotError && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{done.snapshotError}</span>}
      {done.embargoOverridden && <span role="status">The selection embargo was overridden for this finding; recorded in <code>EMBARGO_OVERRIDES.jsonl</code> beside <code>{done.embargoOverridden}</code>.</span>}
      <span className="muted">It will appear at <code>{done.page}</code>.</span>
      <div><button type="button" onClick={onClose}>ok</button></div>
    </div>
  );
  return (
    <div style={box}>
      <b>Add to website</b>
      <fieldset style={{ border: "none", padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 4 }}>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="radio" name="website-image" checked={imageSource === "generated"} onChange={() => setImageSource("generated")} />
          the generated figure as shown now (with any crop and edits, and the logo if ticked)
        </label>
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="radio" name="website-image" checked={imageSource === "upload"} onChange={() => setImageSource("upload")} />
          upload my own image instead
        </label>
        {imageSource === "upload" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingLeft: 22 }}>
            <input type="file" accept="image/*" aria-label="image to put on the website"
                   onChange={e => setUpload(e.target.files?.[0] ?? null)} />
            {uploadPreview && <img src={uploadPreview} alt="uploaded image preview"
                                   style={{ maxWidth: 240, maxHeight: 160, objectFit: "contain", alignSelf: "flex-start" }} />}
            <span className="muted">Saved on the website as a PNG.</span>
          </div>
        )}
      </fieldset>
      {dirs.length > 1 && (
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}>paper the comment is on
          <select value={dir} onChange={e => setDir(e.target.value)}>
            {dirs.map((d, i) => <option key={d} value={d}>{"AB"[i] || i + 1} · {d}</option>)}
          </select>
        </label>
      )}
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>PubPeer URL
        <input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://pubpeer.com/publications/…"
               style={{ flex: 1, minWidth: 260 }} />
      </label>
      {url && !urlOk && <span style={{ color: "var(--sev-impossible)" }}>Not a PubPeer publication link.</span>}
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>Comment text
        <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={4}
                  placeholder="The comment as posted on PubPeer" style={{ width: "100%", lineHeight: 1.4 }} />
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>submitted
        <input type="date" value={date} onChange={e => setDate(e.target.value)} />
      </label>
      {error && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{error}</span>}
      {embargo !== null && (
        <div role="alert" style={{ border: "2px solid var(--sev-impossible)", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          <b>This corpus is under a selection embargo.</b>
          <span><code>{embargo}</code> marks it as selected for a possible False Claims Act action, where publishing our own
            findings can spoil the claim. Override only if you have decided to publish this finding. It applies to this
            one finding, the marker is left in place, and the override is written to <code>EMBARGO_OVERRIDES.jsonl</code> beside it.</span>
          <div>
            <button type="button" onClick={() => submit(true)}
                    disabled={busy || !urlOk || !summary.trim() || !dir || !date || !imageOk}>
              {busy ? "adding…" : "submit anyway"}</button>
          </div>
        </div>
      )}
      {existing !== null && (
        <div role="alert" style={{ border: "1px solid var(--line)", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          <span>This paper is already on the website as <b>{existing}</b>. Replacing it overwrites that entry&apos;s
            PubPeer link, comment, date, citation and image with what is entered here; it keeps the page <code>{existing}</code>.</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" onClick={() => submit(embargoOverride, existing)}
                    disabled={busy || !urlOk || !summary.trim() || !dir || !date || !imageOk}>
              {busy ? "replacing…" : `replace ${existing}`}</button>
            <button type="button" onClick={() => setExisting(null)} disabled={busy}>keep the existing entry</button>
          </div>
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" onClick={() => { setExisting(null); submit(false); }} disabled={busy || !urlOk || !summary.trim() || !dir || !date || !imageOk}>
          {busy ? "adding…" : "add to website"}</button>
        <button type="button" onClick={onClose} disabled={busy}>cancel</button>
      </div>
    </div>
  );
}
