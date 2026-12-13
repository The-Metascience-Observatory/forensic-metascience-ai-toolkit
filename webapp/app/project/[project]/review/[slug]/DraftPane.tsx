"use client";

import { WriteLock } from "@/app/components/WriteLock";
import { useEffect, useMemo, useRef, useState } from "react";
import { mutate } from "swr";

import { emailSentKey } from "./MarkEmailSent";

import { readReviewer } from "@/app/ReviewerChip";
import { MAILTO_SAFE_LENGTH, emailFromMarkdown, emailHtml, gmailUrl, mailtoUrl, pubpeerMarkdown, pubpeerSearchUrl, ticked, withMethodNote, withRepoLink, type Recipient } from "@/lib/draftLinks";
import { rngCards } from "@/lib/websiteCards";
import { errorMessage, postJson } from "@/lib/getJson";
import { draftsKey, jobBusy, type Draft, type DraftJob, type DraftKind, type DraftsView } from "@/lib/useDrafts";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";
import type { SentRecord } from "@/lib/paperDrafts";
import { usePublisher } from "@/lib/usePublisher";

const TITLE: Record<DraftKind, string> = { email: "Email to the journal and authors", pubpeer: "PubPeer comment" };
const STEP: Record<string, string> = {
  authors: "Author addresses from the paper",
  contacts: "Journal editors' addresses (web search)",
  draft: "Drafting",
};
const MARK: Record<string, string> = { pending: "·", running: "…", done: "✓", warning: "!", error: "✕" };
/** How long typing has to pause before the draft is saved. */
export const AUTOSAVE_MS = 1200;

/** `markdown`: the PubPeer Markdown as edited; null while it is made from the body. */
type Fields = { to: Recipient[]; cc: Recipient[]; subject: string; body: string; markdown: string | null };
const rows = (r: { email: string; selected: boolean }[]) => r.map((c) => ({ email: c.email, selected: c.selected }));
const fieldsOf = (d: Draft): Fields => ({ to: rows(d.to), cc: rows(d.cc), subject: d.subject, body: d.body, markdown: d.markdown ?? null });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The newest draft of a kind, its job, and the start of a new one. Opening
 *  the pane with no draft and no job starts one: the button that opened it
 *  is the request. Nothing here sends or posts. */
export function DraftPane({ project, dir, kind, view, exclude, image, addressesOnly = false, readOnly = false, onView, onClose }: {
  project: string; dir: string; kind: DraftKind; view: DraftsView | undefined;
  /** "Get emails": look up the addresses and start the email with the
   *  citation line only; this pane shows only such emails. */
  addressesOnly?: boolean;
  /** A view-only account: shows the drafts there are; starts none, and the
   *  fields cannot be edited. */
  readOnly?: boolean;
  /** The image finding to draft about (image review page). */
  image?: Record<string, unknown>;
  /** Findings the reviewer ruled out, kept out of the draft. */
  exclude: string[];
  onView: (next: DraftsView) => void; onClose: () => void;
}) {
  const job = view?.jobs[kind] ?? null;
  const drafts = useMemo(() => (view?.drafts || []).filter((d) => d.kind === kind && !!d.addresses_only === addressesOnly),
                         [view, kind, addressesOnly]);
  // A pick from the earlier drafts holds until another job finishes; then
  // the new draft is the one shown.
  const finished = job?.state === "done" ? job.result ?? null : null;
  const [pick, setPick] = useState<{ name: string; after: string | null } | null>(null);
  const shown = (pick && pick.after === finished ? drafts.find((d) => d.name === pick.name) : null) ?? drafts[0] ?? null;
  const [err, setErr] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  // A PubPeer comment written by hand: an empty draft, no model call.
  const writeBlank = async () => {
    setStarting(true); setErr(null);
    try {
      onView(await postJson<DraftsView>("/api/drafts", { project, dir, kind, blank: true, reviewer: readReviewer() }));
      setPick(null);
    } catch (e) { setErr(errorMessage(e)); }
    finally { setStarting(false); }
  };

  const start = async () => {
    setStarting(true); setErr(null);
    try {
      onView(await postJson<DraftsView>("/api/drafts", { project, dir, kind, exclude, image, reviewer: readReviewer(),
                                                         ...(addressesOnly ? { addressesOnly: true } : {}) }));
      setPick(null);
    } catch (e) { setErr(errorMessage(e)); }
    finally { setStarting(false); }
  };

  // The button that opened an empty pane asked for a draft. A failed job
  // left from before the pane opened does not block that request (it may
  // predate a fix); a job that fails after it is shown, not retried. A
  // draft the model declined is not asked for again on its own: the pane
  // shows why, and "Draft" asks again.
  const autoStarted = useRef(false);
  const declined = !addressesOnly && job?.state === "declined";
  useEffect(() => {
    if (readOnly || !view || autoStarted.current || drafts.length || jobBusy(job) || declined) return;
    autoStarted.current = true;
    void Promise.resolve().then(start);
    // `start` is recreated each render; the ref above runs it once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, drafts.length, job, readOnly, declined]);

  const running = jobBusy(job) || starting;
  return (
    <div className="readme-pane draft-pane" data-draft-pane={kind}>
      <header className="readme-bar">
        <strong className="draft-title">{addressesOnly ? "Email addresses" : TITLE[kind]}</strong>
        {drafts.length > 1 && (
          <select aria-label="Earlier drafts" value={shown?.name ?? ""} onChange={(e) => setPick({ name: e.target.value, after: finished })}>
            {drafts.map((d, i) => (
              <option key={d.name} value={d.name}>
                {i === 0 ? "Latest" : "Earlier"}: {d.created_at.replace("T", " ").slice(0, 16)}{d.sent ? " (sent)" : ""}
              </option>
            ))}
          </select>
        )}
        {readOnly ? null : addressesOnly ? (
          <button disabled={running} onClick={start}
                  title="Look up the authors' and the journal editors' addresses again. Nothing is drafted.">
            {running ? "Getting emails…" : "Get emails again"}
          </button>
        ) : (
          <button disabled={running} onClick={start}
                  title="Make a new draft from the paper, its findings, triage note and repository README, with the model chosen in Settings">
            {running ? "Drafting…" : drafts.length ? "Draft again" : "Draft"}
          </button>
        )}
        {kind === "pubpeer" && !readOnly && (
          <button disabled={running} onClick={writeBlank} data-write-blank
                  title="Start an empty comment and write it yourself (no AI drafting)">
            Write new
          </button>
        )}
        <span style={{ flex: 1 }} />
        <button onClick={onClose} aria-label={`Close the ${TITLE[kind]}`} title="Close and show the paper">✕</button>
      </header>
      {err && <p className="readme-msg" role="alert" style={{ color: "var(--sev-impossible)" }}>{err}</p>}
      {job && (running || job.state === "error") && <JobProgress job={job} />}
      {declined && !running && (
        <p className="readme-msg" role="status" data-draft-declined>
          <strong>Not drafted.</strong> {job.reason || "The model would not write this draft."}
        </p>
      )}
      <div className="readme-body">
        {shown ? <DraftEditor key={shown.name} project={project} dir={dir} draft={shown} readOnly={readOnly}
                              onSaved={(d) => view && onView({ ...view, drafts: view.drafts.map((x) => (x.name === d.name ? d : x)) })} />
          : !running && <p className="muted">No draft yet.</p>}
      </div>
    </div>
  );
}

function JobProgress({ job }: { job: DraftJob }) {
  return (
    <div className="draft-job" role="status" aria-live="polite">
      <ol>
        {job.steps.map((s) => (
          <li key={s.name} className={`draft-step draft-step-${s.status}`}>
            <span aria-hidden>{MARK[s.status] || "·"}</span> {STEP[s.name] || s.name}
            {s.detail && <span className="muted">: {s.detail}</span>}
          </li>
        ))}
      </ol>
      {job.state === "error" && <p style={{ color: "var(--sev-impossible)", margin: "4px 0 0" }}>{job.error || "The job failed."}</p>}
      {job.state !== "error" && <p className="muted" style={{ margin: "4px 0 0" }}>This takes a few minutes. You can keep reviewing; the draft appears here.</p>}
    </div>
  );
}

function DraftEditor({ project, dir, draft, onSaved, readOnly = false }: {
  project: string; dir: string; draft: Draft; onSaved: (d: Draft) => void; readOnly?: boolean;
}) {
  const [to, setTo] = useState<Recipient[]>(() => rows(draft.to));
  // With the optional findings publisher, a sent mark is also recorded there.
  const publisher = usePublisher();
  const [cc, setCc] = useState<Recipient[]>(() => rows(draft.cc));
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [markdown, setMarkdown] = useState<string | null>(draft.markdown ?? null);
  // Which of the email's two texts is in the editor (the Markdown first, Dan
  // 2026-12-12), and the Markdown's preview.
  const [tab, setTab] = useState<"body" | "markdown">("markdown");
  const [preview, setPreview] = useState(false);
  const [added, setAdded] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // The edits whose autosave failed: not retried until something changes.
  const [failed, setFailed] = useState<string | null>(null);
  const email = draft.kind === "email";
  const local: Fields = { to, cc, subject, body, markdown };
  const snap = JSON.stringify(local);
  const dirty = !same(local, fieldsOf(draft));

  // A newer copy of the draft (a save's reply, a reload) replaces a field
  // only where the reviewer has not changed it since: typing that went on
  // while a save was in flight is kept.
  const base = useRef(fieldsOf(draft));
  useEffect(() => {
    const prev = base.current, next = fieldsOf(draft);
    base.current = next;
    if (same(prev.to, to) && !same(prev.to, next.to)) setTo(next.to);
    if (same(prev.cc, cc) && !same(prev.cc, next.cc)) setCc(next.cc);
    if (prev.subject === subject && prev.subject !== next.subject) setSubject(next.subject);
    if (prev.body === body && prev.body !== next.body) setBody(next.body);
    if (prev.markdown === markdown && prev.markdown !== next.markdown) setMarkdown(next.markdown);
    // Runs on a new draft only; the fields are read as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const payload = () => ({ project, dir, name: draft.name, reviewer: readReviewer(), to, cc, subject, body, markdown });
  const post = async (extra: Record<string, unknown>, auto = false) => {
    setBusy(true); setErr(null);
    try {
      onSaved(await postJson<Draft>("/api/drafts/save", { ...payload(), ...extra }));
      setFailed(null);
      // The page's list of recorded emails and PubPeer posts includes this draft's.
      if (typeof extra.sent === "boolean") void mutate(emailSentKey(project, dir));
    } catch (e) {
      setErr(`${auto ? "Not saved: " : ""}${errorMessage(e)}`);
      if (auto) setFailed(snap);
    } finally { setBusy(false); }
  };

  // Save as you type: once typing pauses, one save at a time.
  useEffect(() => {
    if (!dirty || busy || failed === snap) return;
    const t = window.setTimeout(() => void post({}, true), AUTOSAVE_MS);
    return () => window.clearTimeout(t);
    // `post` is recreated each render; `snap` stands for what it sends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap, dirty, busy, failed]);

  // Leaving with edits not yet saved: closing the pane, another draft or
  // paper saves them on the way out; closing or reloading the tab warns.
  const latest = useRef({ dirty, payload });
  useEffect(() => { latest.current = { dirty: dirty || busy, payload }; });
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (!latest.current.dirty) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (!latest.current.dirty) return;
      void fetch("/api/drafts/save", {
        method: "POST", keepalive: true, headers: { "content-type": "application/json" },
        body: JSON.stringify(latest.current.payload()),
      }).then((r) => r.ok && mutate(draftsKey(project, dir))).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const status = busy ? "Saving…" : failed === snap ? "Not saved" : dirty ? "Unsaved changes" : "All changes saved";

  const toList = ticked(to), ccList = ticked(cc);
  // The email as a PubPeer comment: the reviewer's edited Markdown, else made
  // from the body as it stands.
  const madeMarkdown = (rngCards(project).length ? withMethodNote : (s: string) => s)(withRepoLink(pubpeerMarkdown(body, draft.citation?.plain)));
  const pubpeerText = markdown ?? madeMarkdown;
  const mailto = mailtoUrl(toList, ccList, subject, body);
  const toggle = (rows: Recipient[], set: (r: Recipient[]) => void, i: number) =>
    set(rows.map((r, j) => (j === i ? { ...r, selected: !r.selected } : r)));
  const addCc = () => {
    const a = added.trim().toLowerCase();
    if (!/^[^\s@,]+@[^\s@,]+\.[a-z]{2,}$/i.test(a)) { setErr(`Not an email address: ${a}`); return; }
    if (!cc.some((r) => r.email === a)) setCc([...cc, { email: a, selected: true }]);
    setAdded(""); setErr(null);
  };

  return (
    <div className="draft-editor">
     <WriteLock locked={readOnly}>
      {draft.repo_url && draft.repo_visibility !== "PUBLIC" && (
        <p className="draft-note">
          The draft links the reproduction repository, which is {draft.repo_visibility === "PRIVATE" ? "still private" : "not public"}:
          recipients cannot open the link until it is. Make it public from the README pane (Make repo public…) before you send.
        </p>
      )}
      {email && (
        <fieldset className="draft-recipients">
          <legend>To: journal ({toList.length} of {to.length})</legend>
          {!draft.to.length && <p className="muted">No editor address was found. {draft.contacts_note}</p>}
          {draft.to.map((c, i) => (
            <label key={c.email} className="draft-recipient">
              <input type="checkbox" checked={to[i]?.selected ?? false} onChange={() => toggle(to, setTo, i)} />
              <span className="mono">{c.email}</span>
              <span className="muted">{c.name}{c.role ? `, ${c.role}` : ""}</span>
              <span className={`pill ${c.verified ? "pill-verified" : "pill-unverified"}`} title={c.check}>
                {c.verified ? "verified" : "unverified"}
              </span>
              {c.source_url && <a href={c.source_url} target="_blank" rel="noreferrer" title="The page the address was read from">source</a>}
            </label>
          ))}
          {draft.to.length > 0 && draft.contacts_note && <p className="muted draft-small">{draft.contacts_note}</p>}
          {toList.length > 0 && (
            <CopyButton text={toList.join(", ")} label={`Copy editor emails (${toList.length})`} done="Copied"
                        title="Copy the ticked journal addresses, comma-separated" />
          )}
        </fieldset>
      )}
      <fieldset className="draft-recipients">
        <legend>{email ? `Cc: authors (${ccList.length} of ${cc.length})` : "Author addresses, for PubPeer's \"notify authors\" field"}</legend>
        {!cc.length && <p className="muted">No author address was found in the paper.</p>}
        {cc.map((r, i) => (
          <label key={r.email} className="draft-recipient">
            <input type="checkbox" checked={r.selected} onChange={() => toggle(cc, setCc, i)} />
            <span className="mono">{r.email}</span>
            {draft.cc.find((c) => c.email === r.email)?.corresponding && <span className="muted">corresponding</span>}
          </label>
        ))}
        <span className="draft-add">
          <input value={added} onChange={(e) => setAdded(e.target.value)} placeholder="add an address"
                 aria-label="Add an address" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCc(); } }} />
          <button type="button" onClick={addCc} disabled={!added.trim()}>Add</button>
        </span>
        {ccList.length > 0 && <CopyButton text={ccList.join(", ")} label={email ? "Copy Cc" : "Copy addresses"} done="Copied" />}
      </fieldset>
      {email && (
        <label className="draft-field">
          Subject
          <input value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" />
        </label>
      )}
      {email && (
        <div className="draft-tabs" role="tablist" aria-label="Edit the email as Markdown or as its body">
          <button type="button" role="tab" aria-selected={tab === "markdown"} className={tab === "markdown" ? "primary" : undefined}
                  onClick={() => setTab("markdown")} data-markdown-tab
                  title="The findings in Markdown, as posted on PubPeer. Editing it rewrites the email body to match.">
            Markdown
          </button>
          <button type="button" role="tab" aria-selected={tab === "body"} className={tab === "body" ? "primary" : undefined}
                  onClick={() => setTab("body")} title="The email as it is sent">Email body</button>
        </div>
      )}
      {email && tab === "markdown" ? (
        <div className="draft-field">
          <span className="draft-md-bar">
            <span>Markdown</span>
            <label className="muted draft-small"><input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} /> Preview</label>
          </span>
          {preview ? <Markdown className="draft-md-preview">{pubpeerText}</Markdown> : (
            <textarea className="readme-edit draft-body mono" value={pubpeerText} aria-label="Markdown" spellCheck
                      onChange={(e) => { setMarkdown(e.target.value); setBody(emailFromMarkdown(e.target.value, body, draft.citation?.plain)); }} />
          )}
          <span className="muted draft-small">
            Edits here also change the email body: its greeting, opening citation, plan to post and sign-off stay, and the rest follows this text.
            Editing the email body instead makes this Markdown again from the body.
          </span>
        </div>
      ) : (
        <label className="draft-field">
          {email ? "Body" : "Comment"}
          <textarea className="readme-edit draft-body" value={body} onChange={(e) => { setBody(e.target.value); if (email) setMarkdown(null); }}
                    aria-label={email ? "Email body" : "PubPeer comment"} spellCheck />
        </label>
      )}
      <p className="muted draft-small">{body.trim().split(/\s+/).filter(Boolean).length} words · {draft.model === "hand" ? "written by hand" : `drafted by ${draft.model}`}
        {draft.who ? ` for ${draft.who}` : ""} on {draft.created_at.slice(0, 10)}
        {draft.edited ? ` · edited by ${draft.edited.by}` : ""}</p>
      {err && <p role="alert" style={{ color: "var(--sev-impossible)" }}>{err}</p>}
     </WriteLock>
      {readOnly ? (
        <p className="muted draft-small" data-draft-view-only>
          {draft.sent ? `${email ? "Sent" : "Posted"} by ${draft.sent.by} on ${draft.sent.at.slice(0, 10)}. ` : `Not marked ${email ? "sent" : "posted"}. `}
          Your account is view-only, so this draft cannot be edited or sent from here.
        </p>
      ) : (
      <div className="draft-actions">
        <span className="muted draft-save-status" data-save-status role="status" aria-live="polite">{status}</span>
        {failed === snap && <button disabled={busy} onClick={() => post({})}>Retry save</button>}
        {email ? (
          <>
            <a className="button-link" href={gmailUrl(toList, ccList, subject, body)} target="_blank" rel="noreferrer"
               title="Open Gmail's compose window with this email filled in. You send it.">Open in Gmail</a>
            <a className="button-link" href={mailto}
               title={mailto.length > MAILTO_SAFE_LENGTH ? "This email is long: some mail programs cut it. Copy the body if it arrives short." : "Open your mail program with this email filled in. You send it."}>
              Open in mail app
            </a>
            <CopyFormatted html={emailHtml(body, draft.citation, draft.footer)} text={body} />
            <CopyButton text={subject} label="Copy subject" />
            <CopyButton text={body} label="Copy body" />
            <CopyButton text={pubpeerText} label="Copy Markdown for PubPeer"
                        title={markdown !== null ? "The Markdown as you edited it (the Markdown tab)" : "The email as a PubPeer comment in Markdown: no greeting, opening citation, plan to post or sign-off; code in a fenced block"} />
            {draft.paper.doi && (
              <a className="button-link" href={pubpeerSearchUrl(draft.paper.doi)} target="_blank" rel="noreferrer"
                 title="Open the article on PubPeer. You paste and post the comment.">Open on PubPeer</a>
            )}
          </>
        ) : (
          <>
            <CopyButton text={body} label="Copy comment" />
            {draft.paper.doi && (
              <a className="button-link" href={pubpeerSearchUrl(draft.paper.doi)} target="_blank" rel="noreferrer"
                 title="Open the article on PubPeer. You paste and post the comment.">Open on PubPeer</a>
            )}
          </>
        )}
        {email ? (
          <span className="draft-sent" data-email-sent>
            {draft.sent ? (
              <>
                <span>Sent <span className="muted">by {draft.sent.by} on {draft.sent.at.slice(0, 10)}</span></span>
                <button disabled={busy} onClick={() => post({ sent: false })}
                        title={publisher ? "Clear the sent mark and take this email's events off the findings database" : "Clear the sent mark"}>Undo</button>
              </>
            ) : (
              <button className="primary" disabled={busy} onClick={() => post({ sent: true })}
                      title={publisher
                        ? "Saves the draft as it stands and records that you sent it: marks it sent, adds 'Journal emailed' / 'Authors emailed' to the findings database and refreshes the findings site's data (not pushed)"
                        : "Saves the draft as it stands and marks it sent"}>
                {busy ? "Recording…" : "Email sent"}
              </button>
            )}
          </span>
        ) : (
          <label className="draft-sent" title="Record that you posted this comment">
            <input type="checkbox" checked={!!draft.sent} disabled={busy}
                   onChange={(e) => post({ sent: e.target.checked })} />
            Posted
            {draft.sent && <span className="muted"> by {draft.sent.by} on {draft.sent.at.slice(0, 10)}</span>}
          </label>
        )}
      </div>
      )}
      {draft.sent?.db && <SentRecordLine rec={draft.sent.db} />}
    </div>
  );
}

const EVENT: Record<string, string> = {
  journal_emailed: "Journal emailed", authors_emailed: "Authors emailed", pubpeer_submitted: "PubPeer posted",
};

/** How recording the sent email (or posted comment) went: the database
 *  events, the site data. */
function SentRecordLine({ rec }: { rec: SentRecord }) {
  if (rec.error) return <p className="draft-small" role="alert" style={{ color: "var(--sev-impossible)" }}>{rec.error}</p>;
  const events = (rec.events || []).map((k) => EVENT[k] || k);
  return (
    <p className="muted draft-small" data-sent-record>
      {events.length ? `Recorded in the findings database: ${events.join(", ")}.` : "No recipient was ticked, so no event was recorded."}
      {rec.snapshot ? " Findings site data refreshed (not pushed)." : ""}
      {rec.snapshot_error && <span style={{ color: "var(--sev-impossible)" }}> {rec.snapshot_error}</span>}
    </p>
  );
}

/** Copies the body as formatted HTML (with a plain-text twin), so a paste
 *  into Gmail keeps the linked title, italic journal, bold volume and code
 *  block. A "mailto:" or Gmail link can only carry plain text. */
function CopyFormatted({ html, text }: { html: string; text: string }) {
  const [ok, setOk] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      })]);
    } catch {
      // No async clipboard (plain http, an older browser): select a rendered
      // copy and copy that, which keeps its formatting.
      const div = document.createElement("div");
      div.innerHTML = html;
      Object.assign(div.style, { position: "fixed", left: "-9999px" });
      document.body.appendChild(div);
      const range = document.createRange();
      range.selectNodeContents(div);
      const sel = window.getSelection();
      sel?.removeAllRanges(); sel?.addRange(range);
      document.execCommand("copy");
      sel?.removeAllRanges(); div.remove();
    }
    setOk(true);
    window.setTimeout(() => setOk(false), 1200);
  };
  return (
    <button type="button" onClick={copy} className="primary"
            title="Copy the body with its formatting (linked title, italic journal, bold volume) to paste into Gmail or your mail program">
      {ok ? "Copied" : "Copy formatted email"}
    </button>
  );
}
