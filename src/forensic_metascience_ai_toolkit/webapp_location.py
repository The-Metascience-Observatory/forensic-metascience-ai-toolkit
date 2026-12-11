"""Where the review webapp's checkout is, if this machine has one.

The review webapp lives in this repository's `webapp/` folder; that is the
copy in use and hosted (Dan, 2026-12-11). A move to its own repository
(`metascience-observatory-review-platform`, 2026-12-05) was started and
abandoned. The toolkit still runs with no webapp at all (an install from the
package has none), so the few places that touch its files (the generated
TypeScript constants, the legacy index snapshot, the `--stack` web checks, the
inertness scan's read side) ask here instead of assuming `<repo>/webapp`.

`None` means "no webapp checkout on this machine", which is a normal install,
never an error. A caller that skips work because of it must say so in words.
"""

from __future__ import annotations

import os
from pathlib import Path

#: The abandoned split's repository name. Looked for only when this checkout
#: has no `webapp/` folder; `webapp/` always wins.
WEBAPP_REPO = "metascience-observatory-review-platform"

#: Names the checkout explicitly (a worktree, a hosted deployment).
ENV = "METASCIENCE_WEBAPP_ROOT"


def webapp_root(repo_root: Path | None = None) -> Path | None:
    """The webapp folder: `$METASCIENCE_WEBAPP_ROOT`, else `<repo>/webapp`
    (where the webapp lives), else the abandoned split's sibling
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
