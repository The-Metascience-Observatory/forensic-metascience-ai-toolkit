"""Which code (and model) produced a paper's findings, read from its run records.

The Observatory website shows, for each published paper, the tools behind its finding, and
evidence.guide records them as `provenance.components`. This reads them from the records a
run left behind, for one paper folder and one kind of finding:

- `image_forensics`, `copy_paste`: the newest completed run of that component for this paper
  in its project's run archive (`.analysis_runs/index.json`);
- `rng`: the RNG export's `forensic_review_rng/run_meta.json`;
- `review`: the newest AI review (`forensic_review*/run_meta.json`, the RNG and image ones
  excepted).

Runs from 2026-12-10 on carry `tools` (`tool-stamp/1`, docs/tool_stamp.md) and are copied as
recorded. Older runs are described from what they did record, and nothing is invented:

- a copy-paste run's commit was the toolkit's, so the detector gets its version only;
- an image run with a 1.x version predates the 2026-10-16 split, when the image detector was
  part of the toolkit: the tool is the toolkit, at that version and commit;
- a 12-character commit is expanded to the full hash when the tool's checkout has that
  commit, else dropped (`git_commit` holds full hashes only);
- an AI model the run used is listed as `kind: "model"` (not a copy-paste batch's
  configured model when its AI backend was `none`).

    python -m forensic_metascience_ai_toolkit.finding_tools PAPER_DIR COMPONENT

prints `{"tools": [...], "run_id", "run_at", "source"}`, or `{"tools": null, "reason": ...}`
when the folder has no such run.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

COMPONENTS = ("image_forensics", "copy_paste", "rng", "review")
TOOLKIT = "forensic-metascience-ai-toolkit"
IMAGE = "metascience-observatory-image-analysis"
COPY_PASTE = "copy-paste-detector"
RNG = "rngdetect"
_TOOLKIT_REPO = Path(__file__).resolve().parents[2]
_REPOS = {TOOLKIT: _TOOLKIT_REPO, IMAGE: _TOOLKIT_REPO.parent / "metascience-observatory-image-analysis",
          COPY_PASTE: _TOOLKIT_REPO.parent / "metascience-observatory-copypaste-detector",
          RNG: _TOOLKIT_REPO.parent / "metascience-observatory-rng-detector"}


def full_commit(tool: str, sha) -> str | None:
    """The full hash of a commit recorded shortened, when the tool's checkout has it."""
    sha = str(sha or "").strip().lower()
    if not sha or not all(c in "0123456789abcdef" for c in sha):
        return None
    if len(sha) in (40, 64):
        return sha
    repo = _REPOS.get(tool)
    if not repo or len(sha) < 7:
        return None
    try:
        p = subprocess.run(["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", f"{sha}^{{commit}}"],
                           capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return None
    out = p.stdout.strip()
    return out if p.returncode == 0 and out.startswith(sha) else None


def stamp(tool: str, version, *, role: str = "detector", git_sha=None, git_dirty="unknown",
          code_sha256=None) -> dict:
    """A `tool-stamp/1` entry from what an older run recorded."""
    return {"role": role, "schema": "tool-stamp/1", "tool": tool,
            "version": str(version) if version not in (None, "", "not_installed") else None,
            "git_commit": full_commit(tool, git_sha),
            "git_dirty": git_dirty if git_dirty in (True, False) else "unknown",
            "code_sha256": code_sha256 if isinstance(code_sha256, str) and len(code_sha256) == 64 else None}


def model(name, *, provider=None, role="reviewer") -> dict:
    return {"role": role, "kind": "model", "name": str(name), **({"provider": str(provider)} if provider else {})}


def _archive_tools(prov: dict, component: str) -> list[dict]:
    if prov.get("tools"):
        return [dict(t) for t in prov["tools"]]
    version = prov.get("version") or (prov.get("detector") or {}).get("release")
    if component == "copy_paste":
        out = [stamp(COPY_PASTE, version)]
        # `backend: "none"` means no AI ran: a `model` beside it is the batch's unused default.
        if prov.get("model") and prov.get("backend") not in (None, "", "none"):
            out.append(model(prov["model"], provider=prov.get("backend")))
        return out
    # image_forensics: 1.x is the toolkit before the image package split off.
    if str(version or "").startswith("1."):
        return [stamp(TOOLKIT, version, git_sha=prov.get("git_sha"), git_dirty=prov.get("git_dirty"))]
    return [stamp(IMAGE, version)]


def from_archive(paper_dir: Path, component: str) -> dict | None:
    from .analysis_runs import ARCHIVE, project_root

    index = project_root(paper_dir) / ARCHIVE / "index.json"
    try:
        runs = json.loads(index.read_text())["runs"].values()
    except (OSError, ValueError, KeyError):
        return None
    done = [r for r in runs if r.get("paper") == paper_dir.name and r.get("component") == component
            and r.get("status") == "completed"]
    if not done:
        return None
    run = max(done, key=lambda r: str(r.get("completed_at") or r.get("started_at") or ""))
    return {"tools": _archive_tools(run.get("provenance") or {}, component), "run_id": run.get("id"),
            "run_at": run.get("completed_at") or run.get("started_at"), "source": str(index)}


def from_rng(paper_dir: Path) -> dict | None:
    f = paper_dir / "forensic_review_rng" / "run_meta.json"
    try:
        meta = json.loads(f.read_text())
    except (OSError, ValueError):
        return None
    tools = [dict(t) for t in meta["tools"]] if meta.get("tools") else [stamp(RNG, meta.get("rngdetect_version"))]
    return {"tools": tools, "run_id": meta.get("run_id"), "run_at": meta.get("analysed_at"), "source": str(f)}


def from_review(paper_dir: Path) -> dict | None:
    from .report_render import resolve_run_stamp

    metas = []
    for f in paper_dir.glob("forensic_review*/run_meta.json"):
        if f.parent.name.startswith(("forensic_review_rng", "forensic_review_image")):
            continue
        try:
            meta = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        if meta.get("version"):     # an AI review that recorded what produced it
            metas.append((str(meta.get("analysed_at") or ""), f, meta))
    if not metas:
        return None
    _, f, meta = max(metas, key=lambda m: m[0])
    s = resolve_run_stamp(meta)
    tools = [dict(t) for t in meta["tools"]] if meta.get("tools") else [
        stamp(TOOLKIT, s.get("version"), git_sha=s.get("git_sha"), git_dirty=s.get("git_dirty"))]
    seen = set()
    for names in (s.get("models") or {}).values():
        for name in names:
            if name and name not in seen:
                seen.add(name)
                tools.append(model(name, provider=meta.get("backend")))
    return {"tools": tools, "run_id": meta.get("run_id"), "run_at": meta.get("analysed_at"), "source": str(f)}


def tools_for_paper(paper_dir, component: str) -> dict | None:
    """`{tools, run_id, run_at, source}` for the newest run of `component` on this paper, or None."""
    if component not in COMPONENTS:
        raise ValueError(f"component must be one of {COMPONENTS}")
    paper_dir = Path(paper_dir).resolve()
    if component == "rng":
        return from_rng(paper_dir)
    if component == "review":
        return from_review(paper_dir)
    return from_archive(paper_dir, component)


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 2:
        print(__doc__.strip().split("\n\n")[-2], file=sys.stderr)
        return 2
    try:
        out = tools_for_paper(args[0], args[1])
    except ValueError as e:
        print(json.dumps({"tools": None, "reason": str(e)}))
        return 2
    print(json.dumps(out or {"tools": None, "reason": f"no completed {args[1]} run recorded for this paper"},
                     default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
