import "server-only";

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

import { contained } from "./paths.ts";
import { REVIEW_NOTE_NAME, orderReviewNotes, type ReviewNote } from "./reviewNotes.ts";

/** A paper's reproduction repository: the git repo an agent built inside the
 *  paper folder and pushed, privately, to the reproductions organisation.
 *
 *  Everything that runs `git` or `gh` goes through a `Run` passed in, with an
 *  argv array and no shell, so tests pin the commands without running them
 *  (the pattern of `lib/reveal.ts`). */
export const ORG = "Metascience-Observatory-Reproductions";
export const README = "README.md";
export const TRIAGE_NOTE = "rng_triage.md";
export const VISIBILITY_LOG = "REPO_VISIBILITY.tsv";
const MAX_README_BYTES = 400_000;

/** The one identity every commit in a reproduction repository carries: the
 *  owner's GitHub noreply address, never a personal or placeholder email. */
export const GIT_IDENTITY = { name: "delton137", email: "7319436+delton137@users.noreply.github.com" } as const;

/** `git -c` options that make git commit as `GIT_IDENTITY` whatever the
 *  server's git config says (`author.*` and `committer.*` outrank `user.*`). */
export const identityConfig = (): string[] => ["user", "author", "committer"].flatMap((k) => [
  "-c", `${k}.name=${GIT_IDENTITY.name}`, "-c", `${k}.email=${GIT_IDENTITY.email}`,
]);

/** `allowNoMatch`: exit status 1 with nothing on stderr is "found nothing"
 *  (`git grep`) and resolves to `""`; any other failure still rejects. */
export type Run = (argv: string[], opts?: { cwd?: string; timeoutMs?: number; allowNoMatch?: boolean }) => Promise<string>;

/** Runs one command and returns its stdout. A failure carries the command's
 *  own stderr, which is what says why a push or a visibility change failed.
 *  Git's identity variables are dropped from the environment, so only
 *  `identityConfig()` decides who a commit is by. */
export const runCommand: Run = (argv, opts = {}) =>
  new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" };
    for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) delete env[k];
    execFile(argv[0], argv.slice(1), {
      cwd: opts.cwd, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env,
    }, (error, stdout, stderr) => {
      if (error && opts.allowNoMatch && error.code === 1 && !String(stderr).trim()) resolve("");
      else if (error) reject(new Error(`${argv.slice(0, 3).join(" ")}: ${String(stderr || error.message).trim().slice(0, 1500)}`));
      else resolve(String(stdout));
    });
  });

export type Visibility = "PRIVATE" | "PUBLIC" | "INTERNAL" | "unknown";

export interface RepoState {
  name: string;
  /** `https://github.com/<owner>/<name>`, or `""` with no remote. */
  url: string;
  hasRemote: boolean;
  /** The remote is a repository of the reproductions organisation. */
  inOrg: boolean;
  readmeDirty: boolean;
  /** Changed or untracked paths other than the README. */
  otherDirty: string[];
  /** Commits not yet on the remote; `null` when the branch tracks nothing. */
  ahead: number | null;
  /** The GitHub repository was deleted from the workbench (`deleteRepo`):
   *  no `origin`, and a `deleted-origin` remote keeps the old URL. */
  deleted: boolean;
}

/** `{owner, name}` of a GitHub remote URL (https or ssh), else `null`. */
export function githubSlug(remote: string): { owner: string; name: string } | null {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s*$/.exec(remote.trim());
  return m ? { owner: m[1], name: m[2] } : null;
}

/** The one subfolder of the paper folder that is a git repository (the rule
 *  `check_repo.py` uses), or `null`. A symlinked folder is never followed. */
export async function findRepo(paperAbs: string): Promise<string | null> {
  const entries = await fsp.readdir(paperAbs, { withFileTypes: true });
  const repos: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (fs.existsSync(path.join(paperAbs, entry.name, ".git"))) repos.push(entry.name);
  }
  if (repos.length > 1) throw new Error(`This paper folder holds ${repos.length} git repositories; one is expected: ${repos.sort().join(", ")}`);
  if (!repos.length) return null;
  const abs = await fsp.realpath(path.join(paperAbs, repos[0]));
  if (!contained(await fsp.realpath(paperAbs), abs)) throw new Error("The repository is outside the paper folder");
  return abs;
}

/** The paths `git status --porcelain` lists (a rename gives its new path). */
export function dirtyPaths(porcelain: string): string[] {
  return porcelain.split("\n").filter((line) => line.length > 3)
    .map((line) => line.slice(3).split(" -> ").pop()!.replace(/^"|"$/g, ""));
}

export async function repoState(repoAbs: string, run: Run = runCommand): Promise<RepoState> {
  const git = (...args: string[]) => run(["git", "-C", repoAbs, ...args]);
  const dirty = dirtyPaths(await git("status", "--porcelain"));
  const remote = (await git("remote", "get-url", "origin").catch(() => "")).trim();
  const slug = githubSlug(remote);
  const ahead = await git("rev-list", "--count", "@{u}..HEAD").then((s) => Number(s.trim()), () => null);
  const deleted = !remote && !!(await git("remote", "get-url", DELETED_REMOTE).catch(() => "")).trim();
  return {
    name: path.basename(repoAbs),
    url: slug ? `https://github.com/${slug.owner}/${slug.name}` : "",
    hasRemote: !!remote,
    inOrg: !!slug && slug.owner === ORG && slug.name === path.basename(repoAbs),
    readmeDirty: dirty.includes(README),
    otherDirty: dirty.filter((p) => p !== README),
    ahead: ahead === null || Number.isNaN(ahead) ? null : ahead,
    deleted,
  };
}

const seen = new Map<string, { at: number; value: Visibility }>();
const VISIBILITY_TTL_MS = 60_000;

/** The repository's visibility on GitHub, remembered for a minute. `unknown`
 *  when `gh` cannot say (offline, not signed in, no such repository). */
export async function visibility(name: string, run: Run = runCommand, fresh = false): Promise<Visibility> {
  const hit = seen.get(name);
  if (!fresh && hit && Date.now() - hit.at < VISIBILITY_TTL_MS) return hit.value;
  const value = await run(["gh", "repo", "view", `${ORG}/${name}`, "--json", "visibility", "-q", ".visibility"], { timeoutMs: 20_000 })
    .then((s) => (["PRIVATE", "PUBLIC", "INTERNAL"].includes(s.trim()) ? s.trim() as Visibility : "unknown"), () => "unknown" as const);
  if (value !== "unknown") seen.set(name, { at: Date.now(), value });
  return value;
}

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The README's text and hash; `null` when the repo has none. A symlink is
 *  refused: the file read and written must be the one in the repository. */
export async function readReadme(repoAbs: string): Promise<{ text: string; sha256: string } | null> {
  const file = path.join(repoAbs, README);
  const stat = await fsp.lstat(file).catch(() => null);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error("README.md is not a regular file");
  const text = await fsp.readFile(file, "utf8");
  return { text, sha256: sha256(text) };
}

const MAX_REVIEW_NOTE_BYTES = 200_000;
const MAX_REVIEW_NOTES = 10;

/** The paper folder's review notes (`REVIEW_NOTE*.md`, `lib/reviewNotes.ts`),
 *  plain `REVIEW_NOTE.md` first; `[]` when it has none. Only regular files
 *  directly in the folder are read (a symlink is skipped, so a note cannot
 *  point outside it); a note over 200 kB is cut, and at most ten are sent. */
export async function listReviewNotes(paperAbs: string): Promise<ReviewNote[]> {
  const entries = await fsp.readdir(paperAbs, { withFileTypes: true }).catch(() => []);
  const names = orderReviewNotes(entries.filter((e) => e.isFile() && REVIEW_NOTE_NAME.test(e.name))
    .map((e) => ({ name: e.name }))).slice(0, MAX_REVIEW_NOTES);
  const notes: ReviewNote[] = [];
  for (const { name } of names) {
    const file = path.join(paperAbs, name);
    const stat = await fsp.lstat(file).catch(() => null);
    if (!stat || !stat.isFile()) continue;
    const fh = await fsp.open(file, "r").catch(() => null);
    if (!fh) continue;
    try {
      const n = Math.min(stat.size, MAX_REVIEW_NOTE_BYTES);
      const buf = Buffer.alloc(n);
      await fh.read(buf, 0, n, 0);
      let text = buf.toString("utf8");
      if (stat.size > MAX_REVIEW_NOTE_BYTES) text += "\n\n*(The note is longer; the rest is in the file.)*";
      notes.push({ name, text, mtime: stat.mtime.toISOString() });
    } finally { await fh.close(); }
  }
  return notes;
}

/** The folder of a repository that holds its overlay figures: each published
 *  figure with the points a generator reproduces marked on it
 *  (`make_overlays.py` in the repository draws them). */
export const FIGURE_DIR = "overlays";
const FIGURE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.png$/;
const MAX_FIGURE_BYTES = 12_000_000;

/** A figure's place in the pane: whole-figure overlays in figure order, then
 *  the close-ups of each. */
function figureOrder(name: string): [number, string, number] {
  const m = /^figure_([A-Za-z]*)(\d+)?[A-Za-z0-9]*_(overlay|zoom)/.exec(name);
  if (!m) return [Number.MAX_SAFE_INTEGER, name, 2];
  return [m[2] ? Number(m[2]) : 0, m[1].toLowerCase(), m[3] === "overlay" ? 0 : 1];
}

/** The overlay PNGs of a repository, by file name; `[]` when it has none. */
export async function listFigures(repoAbs: string): Promise<string[]> {
  const entries = await fsp.readdir(path.join(repoAbs, FIGURE_DIR), { withFileTypes: true }).catch(() => []);
  const names = entries.filter((e) => e.isFile() && FIGURE_NAME.test(e.name)).map((e) => e.name);
  return names.sort((a, b) => {
    const [x, y] = [figureOrder(a), figureOrder(b)];
    // Main-text figures before supplementary ones ("S3"), then by number.
    return x[1].localeCompare(y[1]) || x[0] - y[0] || x[2] - y[2] || a.localeCompare(b);
  });
}

/** The file of one overlay figure. Only a plain PNG file name is accepted,
 *  and the file must be a regular file inside the repository's own folder. */
export async function figureFile(repoAbs: string, name: string): Promise<{ abs: string; size: number; mtimeMs: number }> {
  if (!FIGURE_NAME.test(name)) throw new Error("Not an overlay figure name");
  const file = path.join(repoAbs, FIGURE_DIR, name);
  const stat = await fsp.lstat(file).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error("This repository has no such figure");
  if (stat.size > MAX_FIGURE_BYTES) throw new Error("The figure is too large to show");
  const abs = await fsp.realpath(file);
  if (!contained(await fsp.realpath(repoAbs), abs)) throw new Error("The figure is outside the repository");
  return { abs, size: stat.size, mtimeMs: stat.mtimeMs };
}

/** Replace the README, but only the version the editor started from: a save
 *  over someone else's newer text is refused. Writes nothing else and runs
 *  no git command. */
export async function saveReadme(repoAbs: string, content: string, baseSha256: string): Promise<{ sha256: string }> {
  if (typeof content !== "string" || !content.trim()) throw new Error("The README is empty");
  if (Buffer.byteLength(content, "utf8") > MAX_README_BYTES) throw new Error("The README is too large");
  const current = await readReadme(repoAbs);
  if (!current) throw new Error("This repository has no README.md");
  if (current.sha256 !== baseSha256) throw new Error("The README changed on disk since you opened it. Reload it, then make your edit again.");
  const text = content.replace(/\r\n?/g, "\n");
  const tmp = path.join(repoAbs, `.README.md.${randomBytes(6).toString("hex")}.tmp`);
  await fsp.writeFile(tmp, text, "utf8");
  try { await fsp.rename(tmp, path.join(repoAbs, README)); }
  catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
  return { sha256: sha256(text) };
}

const oneLine = (s: string, max = 80) => String(s || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

export const commitMessage = (who: string): string =>
  `README: edited in the review workbench${oneLine(who) ? ` by ${oneLine(who)}` : ""}`;

/** Commit the README (and only the README) and push the branch. */
export async function commitAndPush(repoAbs: string, who: string, run: Run = runCommand): Promise<{ committed: boolean; pushed: boolean }> {
  const state = await repoState(repoAbs, run);
  if (!state.hasRemote) throw new Error("This repository has no GitHub remote yet; the repo driver creates it");
  if (!state.inOrg) throw new Error(`The remote is not ${ORG}/${state.name}; nothing was pushed`);
  if (state.otherDirty.length) {
    throw new Error(`Other files have uncommitted changes (${state.otherDirty.slice(0, 5).join(", ")}). Only the README is committed from here, so commit or discard those first.`);
  }
  if (!state.readmeDirty && !state.ahead) throw new Error("Nothing to commit or push");
  const git = (...args: string[]) => run(["git", "-C", repoAbs, ...args], { timeoutMs: 90_000 });
  if (state.readmeDirty) {
    await git("add", "--", README);
    await git(...identityConfig(), "commit", "-m", commitMessage(who), "--", README);
  }
  await git("push", "origin", "HEAD");
  return { committed: state.readmeDirty, pushed: true };
}

/** An absolute path on someone's machine, as a POSIX extended regex for
 *  `git grep -E` and `git log -G`. */
export const LOCAL_PATH_RE = String.raw`(^|[^A-Za-z0-9_.-])/(home|media|Users|mnt)/|Dropbox/|[A-Z]:\\Users`;
/** File names (not paths) of run logs that must not be published: they carry
 *  local paths, hostnames and the agent's raw output. */
const RUN_LOG_RE = /^run_meta.*\.json$|screen.*log|stdout.*\.txt$|\.log$/i;
const NOREPLY = "@users.noreply.github.com";
export const FIX_HINT = "python scripts/fix_repo_identity.py --apply --paths";

/** "a, b, c and 4 more" */
const some = (items: string[], max = 6) =>
  items.slice(0, max).join(", ") + (items.length > max ? ` and ${items.length - max} more` : "");

/** What would be wrong with this repository's history or files if it were
 *  public, one human-readable line per kind of problem; `[]` when clean.
 *  Reads only: commit emails that are not a GitHub noreply address, local
 *  paths in files at HEAD and anywhere in history, and tracked run logs. */
export async function publishProblems(repoAbs: string, run: Run = runCommand): Promise<string[]> {
  const git = (args: string[], allowNoMatch = false) =>
    run(["git", "-C", repoAbs, "-c", "core.quotePath=false", ...args], { timeoutMs: 120_000, allowNoMatch });
  const lines = (s: string) => s.split("\n").filter(Boolean);
  const problems: string[] = [];

  const byEmail = new Map<string, Set<string>>();
  for (const line of lines(await git(["log", "--all", "--format=%h%x09%ae%x09%ce"]))) {
    const [hash, ...emails] = line.split("\t");
    for (const email of emails) {
      if (email.toLowerCase().endsWith(NOREPLY)) continue;
      const key = email || "(no email)";
      byEmail.set(key, (byEmail.get(key) ?? new Set()).add(hash));
    }
  }
  if (byEmail.size) {
    problems.push(`Commits by an email that is not a GitHub noreply address: ${
      some([...byEmail].map(([email, hashes]) => `${email} (${some([...hashes], 3)})`), 4)}`);
  }

  const atHead = lines(await git(["grep", "-I", "-c", "-z", "-E", LOCAL_PATH_RE, "HEAD", "--"], true))
    .map((line) => { const [file, n] = line.replace(/^HEAD:/, "").split("\0"); return `${file} (${n} line${n === "1" ? "" : "s"})`; });
  if (atHead.length) problems.push(`Local paths in ${atHead.length} file(s) at HEAD: ${some(atHead)}`);

  const commits = new Map<string, string[]>();
  let current = "";
  for (const line of lines(await git(["log", "--all", `-G${LOCAL_PATH_RE}`, "--format=commit %h", "--name-only"]))) {
    if (line.startsWith("commit ")) { current = line.slice(7); commits.set(current, []); }
    else if (current) commits.get(current)!.push(line);
  }
  if (commits.size) {
    problems.push(`Local paths in the history of ${commits.size} commit(s): ${
      some([...commits].map(([hash, files]) => `${hash} (${some(files, 2)})`), 4)}`);
  }

  const logs = lines(await git(["ls-tree", "-r", "--name-only", "HEAD"]))
    .filter((file) => RUN_LOG_RE.test(path.posix.basename(file)));
  if (logs.length) problems.push(`Run logs are tracked: ${some(logs)}`);
  return problems;
}

/** The refusal `makePublic` gives for `publishProblems`, fix first so a
 *  hosted reviewer's shortened message still says what to do. */
export const publishRefusal = (repoAbs: string, problems: string[]): string =>
  `Not made public: ${problems.length} problem(s) to fix first. In metascience-observatory-rng-detector run ` +
  `\`${FIX_HINT} ${repoAbs}\` (it rewrites the history and pushes it again), then try again.\n` + problems.map((p) => `• ${p}`).join("\n");

export const makePublicArgv = (name: string): string[] =>
  ["gh", "repo", "edit", `${ORG}/${name}`, "--visibility", "public", "--accept-visibility-change-consequences"];

export const visibilityLogLine = (
  r: { paper: string; url: string; who: string; action?: "public" | "private" | "deleted" }, now: Date = new Date(),
): string =>
  [now.toISOString(), oneLine(r.paper, 200), r.url, r.action ?? "public", oneLine(r.who)].join("\t") + "\n";

/** Make the GitHub repository public. Refused unless the history and files
 *  are fit to publish (`publishProblems`), the caller typed the repository's
 *  name, the tree is clean and every commit is on GitHub: what becomes public
 *  must be what the reviewer has just been reading. */
export async function makePublic(
  repoAbs: string, confirmName: string, who: string, logDir: string | null, run: Run = runCommand,
): Promise<{ visibility: Visibility; url: string }> {
  const problems = await publishProblems(repoAbs, run);
  if (problems.length) throw new Error(publishRefusal(repoAbs, problems));
  const state = await repoState(repoAbs, run);
  if (String(confirmName || "").trim() !== state.name) throw new Error("The name typed does not match the repository's name");
  if (!state.hasRemote || !state.inOrg) throw new Error(`The remote is not ${ORG}/${state.name}; nothing was changed`);
  if (state.readmeDirty || state.otherDirty.length) throw new Error("There are uncommitted changes. Commit and push them first.");
  if (state.ahead === null) throw new Error("The branch does not track a branch on GitHub; push it first");
  if (state.ahead > 0) throw new Error(`${state.ahead} commit(s) are not on GitHub yet. Push them first.`);
  // `ahead` counts against the local copy of origin, which a history rewrite
  // also rewrites: ask GitHub itself, so the old history is never what goes public.
  const head = (await run(["git", "-C", repoAbs, "rev-parse", "HEAD"])).trim();
  const onGitHub = (await run(["git", "-C", repoAbs, "ls-remote", "origin", "HEAD"], { timeoutMs: 30_000 })).split(/\s/)[0];
  if (onGitHub !== head) {
    throw new Error("GitHub's copy is not this commit (its history may predate a rewrite). Push or replace it first.");
  }
  await run(makePublicArgv(state.name), { timeoutMs: 60_000 });
  const now = await visibility(state.name, run, true);
  if (now !== "PUBLIC") throw new Error(`GitHub reports the repository as ${now} after the change`);
  if (logDir) {
    await fsp.appendFile(path.join(logDir, VISIBILITY_LOG),
      visibilityLogLine({ paper: path.basename(path.dirname(repoAbs)), url: state.url, who }), "utf8");
  }
  return { visibility: now, url: state.url };
}

export const makePrivateArgv = (name: string): string[] =>
  ["gh", "repo", "edit", `${ORG}/${name}`, "--visibility", "private", "--accept-visibility-change-consequences"];

/** Make the GitHub repository private again. No clean-tree condition: taking
 *  something out of public view never waits on a commit. GitHub drops the
 *  repository's stars and watchers when it goes private. */
export async function makePrivate(
  repoAbs: string, who: string, logDir: string | null, run: Run = runCommand,
): Promise<{ visibility: Visibility; url: string }> {
  const state = await repoState(repoAbs, run);
  if (!state.hasRemote || !state.inOrg) throw new Error(`The remote is not ${ORG}/${state.name}; nothing was changed`);
  await run(makePrivateArgv(state.name), { timeoutMs: 60_000 });
  const now = await visibility(state.name, run, true);
  if (now !== "PRIVATE") throw new Error(`GitHub reports the repository as ${now} after the change`);
  if (logDir) {
    await fsp.appendFile(path.join(logDir, VISIBILITY_LOG),
      visibilityLogLine({ paper: path.basename(path.dirname(repoAbs)), url: state.url, who, action: "private" }), "utf8");
  }
  return { visibility: now, url: state.url };
}

export const deleteRepoArgv = (name: string): string[] =>
  ["gh", "repo", "delete", `${ORG}/${name}`, "--yes"];

/** The remote a deleted GitHub repository's `origin` is renamed to: the old
 *  URL stays on record, and the repo no longer reads as being on GitHub. */
export const DELETED_REMOTE = "deleted-origin";

/** Delete the GitHub repository. Refused unless the caller typed the
 *  repository's name and the remote is the reproductions organisation's.
 *  The local repository in the paper folder is kept; its `origin` is renamed
 *  to `deleted-origin` and the deletion is logged beside the paper folders. */
export async function deleteRepo(
  repoAbs: string, confirmName: string, who: string, logDir: string | null, run: Run = runCommand,
): Promise<{ deleted: true; url: string }> {
  const state = await repoState(repoAbs, run);
  if (String(confirmName || "").trim() !== state.name) throw new Error("The name typed does not match the repository's name");
  if (!state.hasRemote || !state.inOrg) throw new Error(`The remote is not ${ORG}/${state.name}; nothing was deleted`);
  await run(deleteRepoArgv(state.name), { timeoutMs: 60_000 });
  seen.delete(state.name);
  const git = (...args: string[]) => run(["git", "-C", repoAbs, ...args]);
  // A stale `deleted-origin` from an earlier deletion gives way to this one.
  await git("remote", "remove", DELETED_REMOTE).catch(() => "");
  await git("remote", "rename", "origin", DELETED_REMOTE);
  if (logDir) {
    await fsp.appendFile(path.join(logDir, VISIBILITY_LOG),
      visibilityLogLine({ paper: path.basename(path.dirname(repoAbs)), url: state.url, who, action: "deleted" }), "utf8");
  }
  return { deleted: true, url: state.url };
}

/** The first EMBARGO.json at or above a folder (a corpus under a selection
 *  embargo carries one at its root), else `null`. */
export function embargoMarker(dir: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const marker = path.join(d, "EMBARGO.json");
    if (fs.existsSync(marker)) return marker;
    if (path.dirname(d) === d) return null;
  }
}
