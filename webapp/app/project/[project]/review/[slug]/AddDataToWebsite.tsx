"use client";

import { useEffect, useState } from "react";
import { mutate } from "swr";
import { PasteImages, WriteUpEditor, serialiseBlocks, textBlock, useWriteUp, type Block } from "@/app/components/WriteUpBlocks";
import type { PublishedEntry } from "@/lib/publishedEntry";
import { useMe } from "@/lib/useMe";
import { isoDate, latestPubpeerComment, normalisePubpeerUrl } from "@/lib/websiteFinding";
import { CARD_LABELS, rngCards, websiteCards } from "@/lib/websiteCards";
import { sheetCapture } from "./WholeSheet";

type Result = { id: string; card?: string | null; website: string; page: string; displayFrom?: string | null; replaced?: boolean; embargoOverridden?: string; snapshotError?: string };

export { serialiseBlocks };

/** "Add to website" for a copy-paste or RNG-screen paper (the card it goes on:
 *  lib/websiteCards.ts): a one-line finding, then the
 *  write-up as a sequence of blocks (Markdown text and pictures in any order:
 *  text, image, text, image, ...; pictures are the spreadsheet as it is on
 *  screen, uploaded or pasted files, each with a caption), and an optional
 *  PubPeer link. Sent to
 *  the Observatory website's findings publisher (`/api/copypaste/website`). */
export function AddDataToWebsite({ project, dir, onClose }: { project: string; dir: string; onClose: () => void }) {
  const cards = websiteCards(project);
  const rng = rngCards(project).length > 0;
  // The website card; "" = the one that already has this paper, else the first (publisher's choice).
  const [card, setCard] = useState(cards.length > 1 ? "" : cards[0]);
  const [summary, setSummary] = useState("");
  const [url, setUrl] = useState("");
  const [date, setDate] = useState(isoDate());
  // The day the paper first shows on the website; committed before then, but left out of
  // the pages until that day. Today unless changed: no embargo by default (Dan, 2026-12-11).
  const [showFrom, setShowFrom] = useState(() => isoDate());
  // "Written by" on the website card: the signed-in person unless changed (Dan, 2026-12-07).
  const { me } = useMe();
  const [writtenBy, setWrittenBy] = useState<string | null>(null);
  const writer = writtenBy ?? me?.name ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [embargo, setEmbargo] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [embargoOverride, setEmbargoOverride] = useState(false);
  // Editing the published entry (Dan, 2026-12-04): its page id once loaded,
  // so the submit replaces it.
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadNote, setLoadNote] = useState<string | null>(null);

  const w = useWriteUp(() => [textBlock()], setError);
  const capture = async () => {
    setError(null);
    if (!sheetCapture.current) { setError("Open the spreadsheet view first (it is drawn for copy/paste findings)."); return; }
    try { const { blob, caption } = await sheetCapture.current(); w.addBlob(blob, caption); }
    catch (e) { setError(String(e instanceof Error ? e.message : e)); }
  };
  const { details, pictures } = w;

  // The write-up starts from the paper's latest PubPeer comment draft (Dan, 2026-12-07: the
  // comment, made from the email, is also the website card's text). Only into an empty form.
  const [pubpeer, setPubpeer] = useState<{ name: string; body: string } | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/drafts?project=${encodeURIComponent(project)}&dir=${encodeURIComponent(dir)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        const c = latestPubpeerComment(st?.drafts);
        if (!live || !c) return;
        setPubpeer(c);
        if (!w.details.trim() && w.pictures.length === 0) {
          w.setBlocks([textBlock(c.body)]);
          setLoadNote(`The write-up is the PubPeer comment draft (${c.name}). Change what you need.`);
        }
      })
      .catch(() => { /* no drafts: the form starts empty */ });
    return () => { live = false; };
    // Once per paper; the write-up is read at that moment only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, dir]);

  const urlOk = !url.trim() || !!normalisePubpeerUrl(url);
  // An empty finding line keeps the one already on the website (Dan, 2026-12-11); the
  // publisher refuses it for a paper that has none.
  const ready = !busy && urlOk && !!date && !!showFrom;

  /** Fill the form from what is on the website for this paper: the finding,
   *  write-up with each image in place (byte for byte), PubPeer link and dates. */
  async function loadPublished() {
    setLoading(true); setError(null); setLoadNote(null);
    try {
      const r = await fetch(`/api/copypaste/website?project=${encodeURIComponent(project)}&entry=${encodeURIComponent(dir)}`);
      const e = await r.json().catch(() => ({})) as PublishedEntry & { error?: string };
      if (!r.ok) throw new Error(e.error || `HTTP ${r.status}`);
      const blobs = await Promise.all(e.images.map(async (im) => {
        const ir = await fetch(`/api/copypaste/website?image=${encodeURIComponent(im.src)}`);
        if (!ir.ok) throw new Error(`Image ${im.src.split("/").pop()} could not be read back (HTTP ${ir.status}).`);
        return ir.blob();
      }));
      const blocks: Block[] = e.blocks.map((b) => {
        if (b.kind === "text") return textBlock(b.text);
        const blob = blobs[b.index];
        return { key: textBlock().key, kind: "image", blob, url: URL.createObjectURL(blob), caption: e.images[b.index].caption };
      });
      if (!blocks.some((b) => b.kind === "text")) blocks.push(textBlock());
      w.setBlocks(blocks);
      setSummary(e.comment || ""); setUrl(e.pubpeerUrl || ""); setWrittenBy(e.writtenBy || "");
      if (e.reviewed || e.submitted) setDate(e.reviewed || e.submitted);
      // A past publish date becomes today (the input allows no earlier day); a future one
      // is the entry's embargo, kept.
      setShowFrom(e.displayFrom && e.displayFrom > isoDate() ? e.displayFrom : isoDate());
      setReplaceId(e.id); setExisting(null);
      if (cards.length > 1 && cards.includes(e.project)) setCard(e.project);
      setLoadNote(`Loaded the website's entry ${e.id}: ${e.images.length} image(s) and the write-up. Change what you need, then "replace on website".`
        + (e.pubpeerUrl ? "" : " It has no PubPeer link: add one below if there is one."));
    } catch (err) { setError(String(err instanceof Error ? err.message : err)); }
    finally { setLoading(false); }
  }

  async function submit(override = embargoOverride, replace: string | null = replaceId) {
    setBusy(true); setError(null);
    try {
      const form = new FormData();
      form.set("project", project); form.set("dir", dir); form.set("websiteProject", card);
      form.set("summary", summary); form.set("details", details);
      form.set("pubpeerUrl", url.trim()); form.set("submitted", date); form.set("displayFrom", showFrom);
      form.set("writtenBy", writer.trim());
      pictures.forEach((p, i) => { if (p.kind === "image") { form.append("image", p.blob, `image-${i + 1}.png`); form.append("caption", p.caption); } });
      if (override) form.set("embargoOverride", "submit-anyway");
      if (replace) form.set("replace", replace);
      // A dropped connection (the webapp restarting, or an expired Cloudflare sign-in
      // redirecting the request) throws before any answer; say so, keeping the form.
      const response = await fetch("/api/copypaste/website", { method: "POST", body: form }).catch(() => {
        throw new Error("The webapp could not be reached, so nothing was added. It may have been restarting, or your "
          + "Cloudflare sign-in expired: open this site in a new tab (sign in if asked), then press \"add to website\" "
          + "again. Your text and images are kept here.");
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 403 && body.code === "embargo") { setEmbargo(String(body.marker || "")); return; }
      if (response.status === 409 && body.code === "exists") { setEmbargoOverride(override); setEmbargo(null); setExisting(String(body.id || "")); return; }
      if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
      setDone(body as Result);
      // The green marks list on this page now says "Added to website" (Dan, 2026-12-04).
      const prefix = `/api/email-sent?project=${encodeURIComponent(project)}&`;
      void mutate((key) => typeof key === "string" && key.startsWith(prefix));
    } catch (e) { setError(String(e instanceof Error ? e.message : e)); }
    finally { setBusy(false); }
  }

  const box = { border: "1px solid var(--line)", borderRadius: 6, padding: 10, display: "flex",
    flexDirection: "column" as const, gap: 6, fontSize: 12, margin: "0 0 10px", background: "var(--panel)" };
  if (done) return (
    <div style={box}>
      <span>{done.replaced ? "Replaced the website entry" : "Added to the website as"} <b>{done.id}</b>
        {done.card ? <> on the card <b>{CARD_LABELS[done.card] ?? done.card}</b></> : null}. The images are in
        the website&apos;s image store and the site snapshot in <code>{done.website}</code> is rewritten. Nothing is public
        until the website is committed and deployed.</span>
      {done.snapshotError && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{done.snapshotError}</span>}
      {done.embargoOverridden && <span role="status">The selection embargo was overridden for this finding; recorded beside <code>{done.embargoOverridden}</code>.</span>}
      <span className="muted">It will appear at <code>{done.page}</code>
        {done.displayFrom ? <> from <b>{done.displayFrom}</b> (the first daily rebuild on or after that day)</> : null}.</span>
      <div><button type="button" onClick={onClose}>ok</button></div>
    </div>
  );
  return (
    <PasteImages w={w} style={box}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <b>{replaceId ? `Edit the website entry ${replaceId}` : "Add to website"}</b>
        <button type="button" onClick={loadPublished} disabled={loading || busy} data-load-published
                title="Fill this form from what is on the website for this paper, to change it and replace it">
          {loading ? "loading…" : replaceId ? "reload what's on the website" : "edit what's on the website"}</button>
        {pubpeer && (
          <button type="button" disabled={loading || busy} data-use-pubpeer
                  onClick={() => { w.setBlocks([textBlock(pubpeer.body)]); setLoadNote(`The write-up is the PubPeer comment draft (${pubpeer.name}).`); }}
                  title="Replace the write-up with the paper's latest PubPeer comment draft">use the PubPeer comment</button>
        )}
      </div>
      {loadNote && <span role="status" className="muted">{loadNote}</span>}
      {cards.length > 1 && (
        <label style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>Website card
          <select value={card} onChange={(e) => setCard(e.target.value)} aria-label="website card">
            <option value="">the card that already has this paper (else {CARD_LABELS[cards[0]] ?? cards[0]})</option>
            {cards.map((c) => <option key={c} value={c}>{CARD_LABELS[c] ?? c}</option>)}
          </select>
        </label>
      )}
      <label style={{ display: "flex", flexDirection: "column", gap: 3 }}>Finding (one line, shown in the list; leave empty to keep the one already on the website)
        <input value={summary} onChange={(e) => setSummary(e.target.value)}
               placeholder={rng ? "e.g. S1 File: all 959 measurement values match NumPy draws after np.random.seed(42)"
                 : "e.g. Table S2: the salt-stress Ct block repeats the cold-stress block with single digits changed"} />
      </label>
      <WriteUpEditor w={w} firstPlaceholder={rng ? "Which values match which generator and seed, the code that reproduces them, and why it matters (optional)"
                       : "What is duplicated, where, and why it matters (optional)"}
                     // The capture draws the copy/paste whole-sheet view, which RNG pages do not have.
                     extraAdd={rng ? undefined : <button type="button" onClick={capture}>the spreadsheet as on screen</button>} />
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>PubPeer URL (optional)
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://pubpeer.com/publications/…" style={{ flex: 1 }} />
      </label>
      {!urlOk && <span style={{ color: "var(--sev-impossible)" }}>Not a PubPeer publication link.</span>}
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>Written by
        <input value={writer} onChange={(e) => setWrittenBy(e.target.value)} placeholder="who wrote this finding's text"
               aria-label="written by" style={{ flex: 1, minWidth: 200 }} />
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center" }}>reviewed on
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      <label style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}><b>Publish date</b>
        <input type="date" value={showFrom} min={isoDate()} onChange={(e) => setShowFrom(e.target.value)} />
        <span className="muted">(embargoed until then: committed now, counted as an embargoed finding, shown on the website from this day)</span>
      </label>
      {error && <span role="alert" style={{ color: "var(--sev-impossible)" }}>{error}</span>}
      {embargo !== null && (
        <div role="alert" style={{ border: "2px solid var(--sev-impossible)", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          <b>This corpus is under a selection embargo.</b>
          <span><code>{embargo}</code> marks it as not to be published. Override only if you have decided to publish this
            finding; the override is recorded beside the marker.</span>
          <div><button type="button" onClick={() => submit(true)} disabled={!ready}>{busy ? "adding…" : "submit anyway"}</button></div>
        </div>
      )}
      {existing !== null && (
        <div role="alert" style={{ border: "1px solid var(--line)", borderRadius: 6, padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
          <span>This paper is already on the website as <b>{existing}</b>. Replacing it overwrites that entry&apos;s text,
            images and links with what is entered here.</span>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" onClick={() => submit(embargoOverride, existing)} disabled={!ready}>{busy ? "replacing…" : `replace ${existing}`}</button>
            <button type="button" onClick={() => setExisting(null)} disabled={busy}>keep the existing entry</button>
          </div>
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="button" onClick={() => { setExisting(null); submit(false); }} disabled={!ready || loading}>
          {busy ? (replaceId ? "replacing…" : "adding…") : replaceId ? "replace on website" : "add to website"}</button>
        <button type="button" onClick={onClose} disabled={busy}>cancel</button>
      </div>
    </PasteImages>
  );
}
