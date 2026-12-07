"use client";

import { useState } from "react";

import { readReviewer } from "@/app/ReviewerChip";
import { errorMessage, postJson } from "@/lib/getJson";
import { useMe } from "@/lib/useMe";
import type { RepoView } from "@/lib/useRepo";
import { CopyButton } from "./CopyButton";
import { Markdown } from "./Markdown";

/** What the repository's state adds up to, in the reader's words. */
export function repoNotes(repo: NonNullable<RepoView["repo"]>): string[] {
  const notes: string[] = [];
  if (repo.deleted) notes.push("GitHub repo deleted; the local copy is kept");
  else if (!repo.hasRemote) notes.push("not on GitHub yet");
  else if (!repo.inOrg) notes.push("remote is outside the reproductions organisation");
  if (repo.readmeDirty) notes.push("README saved, not committed");
  if (repo.otherDirty.length) notes.push(`${repo.otherDirty.length} other uncommitted file${repo.otherDirty.length === 1 ? "" : "s"}`);
  if (repo.ahead) notes.push(`${repo.ahead} commit${repo.ahead === 1 ? "" : "s"} not pushed`);
  return notes;
}

export function VisibilityPill({ repo }: { repo: NonNullable<RepoView["repo"]> }) {
  if (repo.deleted) return <span className="pill" data-visibility="deleted">Deleted from GitHub</span>;
  if (!repo.hasRemote) return <span className="pill" data-visibility="local">Local only</span>;
  const v = repo.visibility;
  return (
    <span className={`pill${v === "PUBLIC" ? " pill-public" : ""}`} data-visibility={v}
          title={v === "unknown" ? "GitHub did not answer, so the visibility is not known" : undefined}>
      {v === "PUBLIC" ? "Public" : v === "PRIVATE" ? "Private" : v === "INTERNAL" ? "Internal" : "Visibility unknown"}
    </span>
  );
}

type GhAction = "publish" | "private" | "delete";

/** "Make GH repo public" / "Delete GH repo" beside the visibility badge.
 *  Admins only (the routes refuse anyone else too), and the server runs `gh`.
 *  Making public is one click, no dialog (Dan, 2026-11-17: "I would rather
 *  not have it"); the button is enabled only on a clean, fully pushed tree.
 *  Deleting still opens a dialog that needs the repository's name typed. */
function GhActions({ project, dir, info, onInfo }: {
  project: string; dir: string; info: RepoView; onInfo: (next: RepoView) => void;
}) {
  const { isAdmin } = useMe();
  const [open, setOpen] = useState<GhAction | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const repo = info.repo;
  if (!isAdmin) return null;
  // No GitHub repository to act on: the same two buttons, greyed, so every
  // button keeps its place from paper to paper.
  if (!repo || !repo.hasRemote || !repo.inOrg) {
    const why = !repo ? "This paper has no reproduction repo yet"
      : repo.deleted ? "The GitHub repository was deleted"
      : !repo.hasRemote ? "This repository has not been pushed to GitHub yet"
      : "The repository's remote is outside the reproductions organisation";
    return (
      <>
        <button className="edge-strong" data-gh-publish disabled title={why}>Make GH repo public</button>
        <button className="danger" data-gh-delete disabled title={why}>Delete GH repo</button>
        {done && <span className="repo-notes" role="status">{done}</span>}
      </>
    );
  }
  const clean = !repo.readmeDirty && !repo.otherDirty.length && repo.ahead === 0;
  const show = (what: GhAction) => { setOpen(what); setTyped(""); setErr(null); setDone(null); };
  const close = () => { if (!busy) { setOpen(null); setTyped(""); setErr(null); } };
  const go = async (what: GhAction, confirm: string) => {
    setBusy(true); setErr(null); setDone(null);
    try {
      const next = await postJson<RepoView>(what === "delete" ? "/api/repo/delete" : "/api/repo/publish",
        { project, dir, reviewer: readReviewer(), confirm, ...(what === "private" ? { to: "private" } : {}) });
      onInfo(next);
      // A visibility change needs no message: the badge beside the button says it.
      setDone(what === "delete" ? "The GitHub repository was deleted." : null);
      setOpen(null); setTyped("");
    } catch (e) { setErr(errorMessage(e)); }
    finally { setBusy(false); }
  };
  return (
    <>
      {repo.visibility === "PRIVATE" && (
        <button className="edge-strong" data-gh-publish disabled={!clean || busy}
                onClick={() => go("publish", repo.name)}
                title={!clean ? "Commit and push everything first: what becomes public must be what is on GitHub"
                  : info.embargoed ? "Make the GitHub repository visible to everyone, at once. An EMBARGO.json covers this paper's folder: the corpus is marked as not to be published from."
                  : "Make the GitHub repository visible to everyone, at once (no confirmation)"}>
          {busy && !open ? "Making public…" : "Make GH repo public"}
        </button>
      )}
      {repo.visibility === "PUBLIC" && (
        <button className="edge-strong" data-gh-private disabled={busy}
                onClick={() => go("private", repo.name)}
                title="Make the GitHub repository private again, at once. Copies others made while it was public stay out.">
          {busy && !open ? "Making private…" : "Make GH repo private"}
        </button>
      )}
      <button className="danger" data-gh-delete onClick={() => show("delete")}
              title="Delete the repository on GitHub. The local copy in the paper folder is kept.">
        Delete GH repo
      </button>
      {done && <span className="repo-notes" role="status">{done}</span>}
      {err && !open && <span role="alert" style={{ color: "var(--sev-impossible)", fontSize: 12 }}>{err}</span>}
      {open && (
        <div className="readme-confirm repo-confirm" role="dialog" aria-modal="true"
             aria-label={open === "publish" ? "Make repository public" : "Delete repository"}
             onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div className="readme-confirm-box">
            <h3>{open === "publish" ? "Make this repository public?" : "Delete this GitHub repository?"}</h3>
            {open === "publish" ? (
              <p>
                <a href={repo.url} target="_blank" rel="noreferrer">{repo.name}</a> and its whole commit history will be
                visible to everyone on GitHub. GitHub can make it private again, but copies made in the meantime stay out.
              </p>
            ) : (
              <p>
                <a href={repo.url} target="_blank" rel="noreferrer">{repo.name}</a> will be <strong>permanently
                deleted</strong> from GitHub, with its issues and settings. This cannot be undone from here. The local
                repository in the paper folder is kept; its GitHub remote is renamed to <code>deleted-origin</code>.
              </p>
            )}
            {open === "publish" && info.embargoed && (
              <p style={{ color: "var(--sev-highly)" }}>
                An EMBARGO.json covers this paper&apos;s folder: the corpus is marked as not to be published from.
              </p>
            )}
            <label>
              Type the repository&apos;s name to confirm:
              <input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus spellCheck={false}
                     placeholder={repo.name} aria-label="Repository name" />
            </label>
            {err && <p role="alert" style={{ color: "var(--sev-impossible)" }}>{err}</p>}
            <div className="readme-confirm-actions">
              <button onClick={close} disabled={busy}>Cancel</button>
              <button className={open === "publish" ? "primary" : "danger"}
                      disabled={typed.trim() !== repo.name || busy} onClick={() => go(open, typed)}>
                {open === "publish" ? (busy ? "Making public…" : "Make public")
                  : (busy ? "Deleting…" : "Delete repository")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

type RepoProps = {
  info: RepoView | undefined; readmeOpen: boolean; onReadme: () => void;
  /** The overlay-figure pane; without `onFigures` the button is not drawn. */
  figuresOpen?: boolean; onFigures?: () => void;
  /** For the GitHub actions; without them the buttons are not shown. */
  project?: string; dir?: string; onInfo?: (next: RepoView) => void;
};

/** The repo buttons: on every paper, greyed when there is no repo, so they
 *  never move. The review page draws them under the paper verdict. */
export function RepoActions({ info, readmeOpen, onReadme, figuresOpen, onFigures, project, dir, onInfo }: RepoProps) {
  const { readOnly } = useMe();
  if (!info) return null;
  const { repo } = info;
  const path = info.paper_path || "";
  const notes = repo ? repoNotes(repo) : [];
  const noRepo = "This paper has no reproduction repo yet";
  // Every button is drawn on every paper, greyed when there is nothing for it
  // to act on, so none of them moves from one paper to the next.
  return (
      <div className="repo-actions" data-repo-actions>
          <button className="repo-readme-button" onClick={onReadme} aria-pressed={readmeOpen}
                  disabled={!repo || info.readme === null}
                  title={!repo ? noRepo : info.readme === null ? "This repository has no README.md" : readOnly ? "Read the repository's README beside the findings" : "Read or edit the repository's README beside the findings"}>
            {readmeOpen ? "Hide README.md" : readOnly ? "View README.md" : "View and edit README.md"}
          </button>
          {onFigures && (() => {
            const n = info.figures?.length ?? 0;
            return (
              <button className="repo-figure-button" data-view-figure onClick={onFigures} aria-pressed={!!figuresOpen}
                      disabled={!n}
                      title={!n ? (!repo ? noRepo : "This repository has no overlay figures (they are drawn for points plotted in a PDF's vector figures)")
                        : !repo ? "Overlay figures drawn in this paper's folder (it has no reproduction repo), in a pane on the right"
                        : "Each published figure with the points a generator reproduces marked on it, in a pane on the right"}>
                {figuresOpen ? "Hide figure" : n > 1 ? `View figures (${n})` : "View figure"}
              </button>
            );
          })()}
          <div className="repo-actions-row" data-repo-row={repo ? "repo" : "none"}>
            {repo?.url
              ? <a className="button-link" href={repo.url} target="_blank" rel="noreferrer" title={repo.name}>View Repo on GitHub</a>
              : <button disabled title={repo ? "This repository has not been pushed to GitHub yet" : noRepo}>View Repo on GitHub</button>}
            {repo ? <VisibilityPill repo={repo} />
              : <span className="pill muted" data-visibility="none" title={noRepo}>No repo</span>}
            {project && dir && onInfo && <GhActions project={project} dir={dir} info={info} onInfo={onInfo} />}
            {notes.length > 0 && <span className="repo-notes">{notes.join(" · ")}</span>}
          </div>
          {/* Sent to admins and in local mode only (`/api/repo`). */}
          {path && (
            <span className="paper-path" data-paper-path>
              <CopyButton text={path} label="Copy path to folder" done="Path copied"
                          title={`Copy the path of this paper's folder: ${path}`} />
            </span>
          )}
      </div>
  );
}

/** Above the findings list: the summary the reproduction repo's README opens
 *  with, or the triage note for a paper that has no repo. With `actions`
 *  (the default) the repo buttons are drawn first, inside the box; the review
 *  page passes `actions={false}` and draws `RepoActions` under the verdict. */
export function RepoSummary({ actions = true, ...props }: RepoProps & { actions?: boolean }) {
  const { info } = props;
  if (!info) return null;
  const { repo } = info;
  const fromReadme = !!info.summary_md;
  const text = info.summary_md || info.triage_md;
  if (!actions && !text) return null;
  return (
    <section className="repo-summary" data-repo-summary={fromReadme ? "readme" : text ? "triage" : "none"}>
      {actions && <RepoActions {...props} />}
      {/* Open on every paper; closing it lasts until the next paper. */}
      {text && <details open>
        <summary>
          <strong>{fromReadme ? "Summary" : text ? "Triage note" : "Reproduction repo"}</strong>
          {!fromReadme && text && repo && <span className="muted"> (the README has no Summary section)</span>}
          {!repo && <span className="muted"> (no reproduction repo)</span>}
        </summary>
        {text && <Markdown>{text}</Markdown>}
      </details>}
    </section>
  );
}
