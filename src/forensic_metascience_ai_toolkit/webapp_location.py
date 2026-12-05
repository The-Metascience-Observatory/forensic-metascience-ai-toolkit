"""Where the review webapp's checkout is, if this machine has one.

The webapp is leaving this repository for its own (2026-12-05, Dan): it is the
Metascience Observatory's review platform, and the toolkit is released for
scientists reviewing papers. The toolkit must therefore run with no webapp
at all, and the few places that touch its files (the generated TypeScript
constants, the legacy index snapshot, the `--stack` web checks, the inertness
scan's read side) ask here instead of assuming `<repo>/webapp`.

`None` means "no webapp checkout on this machine", which is a normal install,
never an error. A caller that skips work because of it must say so in words.
"""

from __future__ import annotations

import os
from pathlib import Path

#: The webapp's repository, checked out beside the toolkit like the image
#: analysis package and the copy-paste detector.
WEBAPP_REPO = "metascience-observatory-review-platform"

#: Names the checkout explicitly (a worktree, a hosted deployment).
ENV = "METASCIENCE_WEBAPP_ROOT"


def webapp_root(repo_root: Path | None = None) -> Path | None:
    """The webapp folder: `$METASCIENCE_WEBAPP_ROOT`, else `<repo>/webapp`
    (the layout before the move, and a worktree of that era), else the sibling
    checkout. A configured folder that does not exist is `None`, not a guess
    at one of the others: the caller named a place and it is not there."""
    configured = (os.environ.get(ENV) or "").strip()
    if configured:
        path = Path(configured).expanduser()
        return path if path.is_dir() else None
    repo = repo_root or Path(__file__).resolve().parents[2]
    for candidate in (repo / "webapp", repo.parent / WEBAPP_REPO):
        if candidate.is_dir():
            return candidate
    return None
