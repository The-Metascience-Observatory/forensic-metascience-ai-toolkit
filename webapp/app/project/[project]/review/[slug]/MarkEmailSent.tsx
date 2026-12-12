"use client";

import { useState } from "react";
import useSWR from "swr";

import { readReviewer } from "@/app/ReviewerChip";

export type EmailEvent = {
  uid: string; kind: "journal_emailed" | "authors_emailed" | "pubpeer_submitted"; on: string; by: string;
  /** The PubPeer comment's address, when one was given. */
  url?: string;
  source: "manual" | "draft" | "other";
};
/** A project page of the website that shows the paper: added on `on` by
 *  `by`, shown from `display_from` (the findings database's publication row). */
export type WebsiteRow = { project: string; project_title?: string; by: string; on: string | null; display_from: string | null };
type View = { doi?: string; events?: EmailEvent[]; website?: WebsiteRow[]; error?: string; snapshot_error?: string };

const LABEL = {
  journal_emailed: "Journal emailed", authors_emailed: "Authors emailed", pubpeer_submitted: "PubPeer posted",
} as const;
export const emailSentKey = (project: string, dir: string) =>
  `/api/email-sent?project=${encodeURIComponent(project)}&dir=${encodeURIComponent(dir)}`;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

async function getJson(url: string): Promise<View> {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

/** The button: opens a short form (who was emailed, and when). */
export function MarkEmailSentButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={open} data-mark-email-sent
            title="Record that you emailed the journal and/or the authors about this paper. It goes into the findings database (shown on the findings site's dashboard).">
      Mark email sent
    </button>
  );
}

/** The PubPeer button: opens a short form (when the comment was posted). */
export function MarkPubpeerDoneButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={open} data-mark-pubpeer-done
            title="Record that you posted a comment about this paper on PubPeer. It goes into the findings database (shown on the findings site's dashboard).">
      Mark PubPeer done
    </button>
  );
}

/** The form and the paper's recorded emails and PubPeer posts (from these
 *  buttons and from drafts marked sent or posted). A mark made here can be
 *  undone here. `mode` picks the form: who was emailed, or the PubPeer post. */
export function EmailSentPanel({ project, dir, open, onClose, mode = "email" }: {
  project: string; dir: string; open: boolean; onClose: () => void; mode?: "email" | "pubpeer";
}) {
  const key = emailSentKey(project, dir);
  const { data, error, mutate } = useSWR<View>(key, getJson, { revalidateOnFocus: true });
  const [who, setWho] = useState({ journal: true, authors: true });
  const [date, setDate] = useState(today);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [link, setLink] = useState("");

  async function post(payload: Record<string, unknown>) {
    setBusy(true); setErr(""); setNote("");
    try {
      const r = await fetch("/api/email-sent", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ project, dir, reviewer: readReviewer(), ...payload }),
      });
      const j = await r.json().catch(() => ({})) as View;
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`);
      await mutate(j, { revalidate: false });
      if (j.snapshot_error) setNote(j.snapshot_error);
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally { setBusy(false); }
  }

  const events = data?.events || [];
  const website = data?.website || [];
  const pubpeer = mode === "pubpeer";
  const picked: string[] = pubpeer ? ["pubpeer"] : (Object.keys(who) as (keyof typeof who)[]).filter((k) => who[k]);
  return (
    <div data-email-sent style={{ flexBasis: "100%", fontSize: 12 }}>
      {open && (
        <form data-email-sent-form
              style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", margin: "2px 0 4px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (await post({ mark: picked, date, ...(pubpeer && link.trim() ? { url: link.trim() } : {}) })) {
                  setLink(""); onClose();
                }
              }}>
          {pubpeer ? <span style={{ fontWeight: 600 }}>Posted on PubPeer</span> : <>
            <span style={{ fontWeight: 600 }}>Emailed:</span>
            <label><input type="checkbox" checked={who.journal}
                          onChange={(e) => setWho((w) => ({ ...w, journal: e.target.checked }))} /> journal editors</label>
            <label><input type="checkbox" checked={who.authors}
                          onChange={(e) => setWho((w) => ({ ...w, authors: e.target.checked }))} /> authors</label>
          </>}
          <label>on <input type="date" value={date} max={today()} required
                           onChange={(e) => setDate(e.target.value)}
                           aria-label={pubpeer ? "Date the comment was posted" : "Date the email was sent"} /></label>
          {pubpeer && (
            <label>link <input type="url" value={link} onChange={(e) => setLink(e.target.value)}
                               placeholder="https://pubpeer.com/publications/…" pattern="https://(www\.)?pubpeer\.com/.+"
                               style={{ width: 280 }} aria-label="The PubPeer comment's address"
                               title="The comment's address on PubPeer: the findings site's timeline links to it" /></label>
          )}
          <button type="submit" className="primary" disabled={busy || picked.length === 0}>
            {busy ? "Recording…" : "Record"}
          </button>
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
        </form>
      )}
      {(events.length > 0 || website.length > 0) && (
        <p className="muted" data-email-sent-list style={{ margin: "2px 0 0" }}>
          {website.map((w, i) => (
            <span key={`website:${w.project}`}>
              {i > 0 ? " · " : ""}
              <span data-website-added style={{ color: "var(--sev-consistent)" }}
                    title={w.project_title ? `On the website's "${w.project_title}" page` : undefined}>
                Added to website{w.on ? ` ${w.on}` : ""}{w.by ? ` by ${w.by}` : ""}
                {w.display_from && (!w.on || w.display_from > w.on) ? ` (shown from ${w.display_from})` : ""}
              </span>
            </span>
          ))}
          {website.length > 0 && events.length > 0 ? " · " : ""}
          {events.map((ev, i) => (
            <span key={ev.uid || i}>
              {i > 0 ? " · " : ""}
              {/* The mark itself in green, so it stands out; the Undo button keeps its own colours. */}
              <span data-email-sent-mark style={{ color: "var(--sev-consistent)" }}>
                {ev.url ? <a href={ev.url} target="_blank" rel="noreferrer">{LABEL[ev.kind] || ev.kind}</a> : (LABEL[ev.kind] || ev.kind)} {ev.on}{ev.by ? ` by ${ev.by}` : ""}
                {ev.source === "draft" && (ev.kind === "pubpeer_submitted" ? " (draft marked posted)" : " (draft marked sent)")}
              </span>
              {ev.source === "manual" && (
                <> <button type="button" disabled={busy}
                           style={{ fontSize: 11, padding: "0 4px" }}
                           onClick={() => post({ undo: ev.uid })}
                           title="Remove this mark from the findings database">Undo</button></>
              )}
            </span>
          ))}
        </p>
      )}
      {(err || (open && (error || data?.error))) && (
        <p role="alert" style={{ color: "var(--sev-impossible)", margin: "2px 0 0" }}>
          {err || data?.error || (error instanceof Error ? error.message : String(error))}
        </p>
      )}
      {note && <p className="muted" style={{ margin: "2px 0 0" }}>{note}</p>}
    </div>
  );
}
