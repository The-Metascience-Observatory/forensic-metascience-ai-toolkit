"use client";

import { useEffect, useState } from "react";
import { mutate } from "swr";
import { emailSentKey } from "@/app/project/[project]/review/[slug]/MarkEmailSent";
import type { Item } from "@/app/images/lib";
import { PasteImages, WriteUpEditor, figureBlock, imageFileToPng, textBlock, useWriteUp, type Block } from "@/app/components/WriteUpBlocks";
import type { PublishedEntry } from "@/lib/publishedEntry";
import { useMe } from "@/lib/useMe";
import { WEBSITE_IMAGE_PROJECTS, defaultWebsiteImageProject, isoDate, normalisePubpeerUrl } from "@/lib/websiteFinding";

export { imageFileToPng };

type WebsiteResult = { id: string; website: string; page: string; websiteProject?: string; displayFrom?: string | null; replaced?: boolean; embargoOverridden?: string; snapshotError?: string };

/** "Add to website": the PubPeer link and comment for this finding, sent
 *  with the current summary figure to the Observatory website's findings publisher,
 *  plus an optional write-up: text and more images in any order around the figure. */
export function AddToWebsite({ project, item, exportBlob, onClose }: {
  project: string; item: Item; exportBlob: () => Promise<Blob>; onClose: () => void;
}) {
  const dirs = [...new Set(item.panels.map(p => p.paper_dir).filter(Boolean))];
  const [dir, setDir] = useState(dirs[0] || "");
  // The website card the paper goes on, preselected from the review project.
  const [websiteProject, setWebsiteProject] = useState(() => defaultWebsiteImageProject(project));
  const cardTitle = (slug?: string) => WEBSITE_IMAGE_PROJECTS.find(p => p.slug === slug)?.title;
  const [url, setUrl] = useState("");
  const [summary, setSummary] = useState("");
  const [date, setDate] = useState(isoDate());
  // The day the paper first shows on the website (committed before then, left out of the
  // pages until that day). A week from today unless changed.
  // Image findings go up with no embargo by default: shown from today (Dan,
  // 2026-12-04). A later date can still be picked.
  const [showFrom, setShowFrom] = useState(() => isoDate());
  // "Written by" on the website card: the signed-in person unless changed (Dan, 2026-12-07).
  const { me } = useMe();
  const [writtenBy, setWrittenBy] = useState<string | null>(null);
  const writer = writtenBy ?? me?.name ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<WebsiteResult | null>(null);
  // Set when the server refuses because the corpus is under a selection embargo;
  // the override is then offered, for this one finding, as "submit anyway".
  const [embargo, setEmbargo] = useState<string | null>(null);
  // Set when the paper is already on the website: the id of that entry, offered for replacing.
  const [existing, setExisting] = useState<string | null>(null);
  const [embargoOverride, setEmbargoOverride] = useState(false);
  // Editing the published entry (Dan, 2026-12-04): its page id once loaded,
  // so the submit replaces it; and what loading said.
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadNote, setLoadNote] = useState<string | null>(null);
  // "generated" sends the summary figure as shown; "upload" sends a file the person picked instead.
  const [imageSource, setImageSource] = useState<"generated" | "upload">("generated");
  const [upload, setUpload] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!upload) { setUploadPreview(null); return; }
    const u = URL.createObjectURL(upload); setUploadPreview(u);
    return () => URL.revokeObjectURL(u);
  }, [upload]);
  const w = useWriteUp(() => [figureBlock(), textBlock()], setError);
  const imageOk = imageSource === "generated" || !!upload;
  const urlOk = !!normalisePubpeerUrl(url);
  const labels = [...new Set(item.panels.map(p => p.figure_label).filter(Boolean))].join(" and ");

  /** Fill the form from what is on the website for this paper: the PubPeer
   *  link, comment, dates, card, and the write-up with every image in place,
   *  byte for byte (the summary figure as the uploaded figure). */
  async function loadPublished() {
    setLoading(true); setError(null); setLoadNote(null);
    try {
      const r = await fetch(`/api/images/website?project=${encodeURIComponent(project)}&entry=${encodeURIComponent(dir)}`);
      const e = await r.json().catch(() => ({})) as PublishedEntry & { error?: string };
      if (!r.ok) throw new Error(e.error || `HTTP ${r.status}`);
      const blobs = await Promise.all(e.images.map(async (im) => {
        const ir = await fetch(`/api/images/website?image=${encodeURIComponent(im.src)}`);
        if (!ir.ok) throw new Error(`Image ${im.src.split("/").pop()} could not be read back (HTTP ${ir.status}).`);
        return ir.blob();
      }));
      const blocks: Block[] = e.blocks.map((b) => {
        if (b.kind === "text") return textBlock(b.text);
        const im = e.images[b.index];
        if (b.index === e.figure) return { ...figureBlock(), caption: im.caption };
        const blob = blobs[b.index];
        return { key: textBlock().key, kind: "image", blob, url: URL.createObjectURL(blob), caption: im.caption };
      });
      if (!blocks.some((b) => b.kind === "text")) blocks.push(textBlock());
      const fig = blobs[e.figure];
      setUpload(new File([fig], `published-figure.${fig.type === "image/gif" ? "gif" : "png"}`, { type: fig.type }));
      setImageSource("upload");
      w.setBlocks(blocks);
      setUrl(e.pubpeerUrl || ""); setSummary(e.comment || ""); setWrittenBy(e.writtenBy || "");
      if (e.submitted) setDate(e.submitted);
      if (e.displayFrom) setShowFrom(e.displayFrom);
      if (WEBSITE_IMAGE_PROJECTS.some((p) => p.slug === e.project)) setWebsiteProject(e.project);
      setReplaceId(e.id); setExisting(null);
      setLoadNote(`Loaded the website's entry ${e.id}: ${e.images.length} image(s) and the write-up. Change what you need, then "replace on website".`
        + (e.pubpeerUrl ? "" : " It has no PubPeer link yet: add one above."));
    } catch (err) { setError(String(err instanceof Error ? err.message : err)); }
    finally { setLoading(false); }
  }

  async function submit(override = embargoOverride, replace: string | null = replaceId) {
    setBusy(true); setError(null);
    try {
      const form = new FormData();
      form.set("project", project); form.set("dir", dir); form.set("websiteProject", websiteProject);
      form.set("pubpeerUrl", url); form.set("summary", summary); form.set("submitted", date); form.set("displayFrom", showFrom);
      form.set("writtenBy", writer.trim());
      form.set("alt", `Annotated ${labels || "figure"} with the matching regions outlined.`);
      // Every image in write-up order; `figure` says which one is the summary figure.
      for (const [i, p] of w.pictures.entries()) {
        if (p.kind === "figure") {
          form.set("figure", String(i));
          form.append("image", imageSource === "upload" && upload ? await imageFileToPng(upload) : await exportBlob(), "summary.png");
        } else form.append("image", p.blob, `image-${i + 1}.png`);
        form.append("caption", p.caption);
      }
      form.set("details", w.details);
      if (override) form.set("embargoOverride", "submit-anyway");
      if (replace) form.set("replace", replace);
      const response = await fetch("/api/images/website", { method: "POST", body: form }).catch(() => {
        throw new Error("The webapp could not be reached, so nothing was added. It may have been restarting, or your "
          + "Cloudflare sign-in expired: open this site in a new tab (sign in if asked), then press \"add to website\" "
          + "again. Your entries are kept here.");
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 403 && body.code === "embargo") { setEmbargo(String(body.marker || "")); return; }
      if (response.status === 409 && body.code === "exists") { setEmbargoOverride(override); setEmbargo(null); setExisting(String(body.id || "")); return; }
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setDone(body as WebsiteResult);
      // The left bar's green list now says "Added to website" (Dan, 2026-12-04).
      for (const d of new Set([dir, item.paper?.dir].filter(Boolean) as string[])) void mutate(emailSentKey(project, d));
    } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    finally { setBusy(false); }
  }

  const box = { border: "1px solid var(--line)", borderRadius: 6, padding: 10, display: "flex", flexDirection: "column" as const, gap: 6 };
  if (done) return (
    <div style={box}>
      <span>{done.replaced ? "Replaced the website entry" : "Added to the website as"} <b>{done.id}</b>
        {cardTitle(done.websiteProject) ? <> on the card <b>{cardTitle(done.websiteProject)}</b></> : null}. The figure is in the
        website&apos;s image store and the site snapshot in <code>{done.website}</code> is rewritten. Nothing is public until the
        website is committed and deployed.</span>
      {done.snapshotError && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{done.snapshotError}</span>}
      {done.embargoOverridden && <span role="status">The selection embargo was overridden for this finding; recorded in <code>EMBARGO_OVERRIDES.jsonl</code> beside <code>{done.embargoOverridden}</code>.</span>}
      <span className="muted">It will appear at <code>{done.page}</code>
        {done.displayFrom ? <> from <b>{done.displayFrom}</b> (the first daily rebuild on or after that day)</> : null}.</span>
      <div><button type="button" onClick={onClose}>ok</button></div>
    </div>
  );
  return (
    <PasteImages w={w} style={box}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <b>{replaceId ? `Edit the website entry ${replaceId}` : "Add to website"}</b>
        <button type="button" onClick={loadPublished} disabled={loading || busy || !dir} data-load-published
                title="Fill this form from what is on the website for this paper, to change it and replace it">
          {loading ? "loading…" : replaceId ? "reload what's on the website" : "edit what's on the website"}</button>
      </div>
      {loadNote && <span role="status" className="muted">{loadNote}</span>}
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
            <span className="muted">Saved on the website as a PNG (a GIF stays a GIF, animation and all).</span>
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
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>website project
        <select value={websiteProject} onChange={e => setWebsiteProject(e.target.value)}>
          {WEBSITE_IMAGE_PROJECTS.map(p => <option key={p.slug} value={p.slug}>{p.title}</option>)}
        </select>
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>PubPeer URL
        <input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://pubpeer.com/publications/…"
               style={{ flex: 1, minWidth: 260 }} />
      </label>
      {url && !urlOk && <span style={{ color: "var(--sev-impossible)" }}>Not a PubPeer publication link.</span>}
      {replaceId && !url && <span style={{ color: "var(--warn, #b45309)" }}>The website entry has no PubPeer link: paste it here to add it.</span>}
      <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>Comment text
        <textarea value={summary} onChange={e => setSummary(e.target.value)} rows={4}
                  placeholder="The comment as posted on PubPeer" style={{ width: "100%", lineHeight: 1.4 }} />
      </label>
      <WriteUpEditor w={w} firstPlaceholder="More text for the website, around the figure (optional)"
                     figure={imageSource === "upload"
                       ? (uploadPreview
                           ? <img src={uploadPreview} alt="the uploaded figure" style={{ width: 160, maxHeight: 120, objectFit: "contain", background: "#fff", border: "1px solid var(--line)" }} />
                           : <span className="muted" style={{ width: 160 }}>(no image uploaded yet)</span>)
                       : <span className="muted" style={{ width: 160, border: "1px solid var(--line)", padding: 6, textAlign: "center" }}>summary figure, as shown now</span>} />
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>Written by
        <input value={writer} onChange={(e) => setWrittenBy(e.target.value)} placeholder="who wrote this finding's text"
               aria-label="written by" style={{ flex: 1, minWidth: 200 }} />
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>submitted
        <input type="date" value={date} onChange={e => setDate(e.target.value)} />
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}><b>Publish date</b>
        <input type="date" value={showFrom} min={isoDate()} onChange={e => setShowFrom(e.target.value)} />
        <span className="muted">(today: no embargo. A later day embargoes it until then: committed now, counted as an embargoed finding, shown on the website from that day)</span>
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
        <button type="button" onClick={() => { setExisting(null); submit(false); }} disabled={busy || loading || !urlOk || !summary.trim() || !dir || !date || !imageOk}>
          {busy ? (replaceId ? "replacing…" : "adding…") : replaceId ? "replace on website" : "add to website"}</button>
        <button type="button" onClick={onClose} disabled={busy}>cancel</button>
      </div>
    </PasteImages>
  );
}
