"""Draft the journal email for a copy-paste project's high-priority papers.

A paper qualifies when its Sonnet screening review (`copy_review.json`, written
by the copy-paste detector's import) says `worth_investigating` with priority
`high`. For each, this runs the same drafting job as the review page's
"Draft email" button (`drafts.py`, one process per paper) with what the button
would pass: the paper XML's author addresses, the project folder's shared
journal-contacts cache, and the sender's name, footer and drafting model from
the webapp's settings.

    python -m forensic_metascience_ai_toolkit.copy_draft_batch PROJECT_DIR
        [--only DIR ...] [--workers 4] [--model sonnet|opus] [--who NAME] [--dry-run]

Backend: the claude CLI (`drafts.py --backend cli`). This is a deliberate
exception, for copy-paste high-priority papers only, to the API-only rule for
automatic drafts in `draft_batch` (Dan 2026-11-20); Dan chose it on 2026-12-03.
The seeded-RNG screen's `draft_batch` stays API-only.

A paper is drafted once: one that already has an email draft, has one being
made, or whose journal was already emailed is skipped. Nothing is sent: the
drafts appear on the paper's review page.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .draft_batch import sender, skip_reason
from .drafts import CONTACTS_FILE


def high_priority(project: Path) -> list[Path]:
    """Paper folders whose Sonnet review is worth_investigating with priority high."""
    out = []
    for d in sorted(project.iterdir()):
        f = d / "copy_review.json"
        if d.is_symlink() or not f.is_file():
            continue
        try:
            review = json.loads(f.read_text(encoding="utf-8")).get("review") or {}
        except (OSError, ValueError):
            continue
        if review.get("paper_verdict") == "worth_investigating" and review.get("priority") == "high":
            out.append(d)
    return out


def draft_one(d: Path, project: Path, who: dict, model: str, python: str, timeout: int) -> dict:
    argv = [python, "-m", "forensic_metascience_ai_toolkit.drafts", str(d), "--kind", "email",
            "--who", who["name"], "--contacts-dir", str(project),
            "--footer", json.dumps(who["footer"]), "--model", model, "--backend", "cli"]
    t0 = time.time()
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
        out = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {}
        if not out:
            out = {"ok": False, "error": (p.stderr or "no output")[-300:]}
    except subprocess.TimeoutExpired:
        out = {"ok": False, "error": f"timed out after {timeout}s"}
    except ValueError:
        out = {"ok": False, "error": (p.stderr or p.stdout)[-300:]}
    via = ""
    if out.get("ok") and out.get("path"):
        try:
            via = json.loads(Path(out["path"]).read_text(encoding="utf-8")).get("via", "")
        except (OSError, ValueError):
            pass
    # A paper the model declined (its notes rule the concern out) gets no draft.
    declined = out.get("declined") or ""
    return {"paper": d.name, "ok": bool(out.get("ok")) and not declined, "draft": Path(out.get("path") or "").name,
            "via": via, "error": out.get("error") or (f"not drafted: {declined}" if declined else ""), "minutes": round((time.time() - t0) / 60, 1)}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("project", help="the copy-paste project folder (e.g. .../copypaste_full_pmc_v040)")
    ap.add_argument("--only", nargs="*", default=None, help="paper folder names")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--model", choices=("sonnet", "opus"), default=None,
                    help="drafting model (default: the sender's Settings choice)")
    ap.add_argument("--who", default=None, help="sender name (default: the webapp's first admin)")
    ap.add_argument("--timeout", type=int, default=1800, help="seconds per paper")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    project = Path(a.project).resolve()
    papers = high_priority(project)
    if a.only is not None:
        want = set(a.only)
        papers = [d for d in papers if d.name in want]
    who = sender(a.who)
    model = a.model or who["model"]
    todo, skipped = [], []
    for d in papers:
        why = skip_reason(d, new_only=True)
        (skipped.append({"paper": d.name, "skipped": why}) if why else todo.append(d))
    print(f"{len(papers)} high-priority paper(s); {len(todo)} to draft with {model} (claude CLI) as "
          f"{who['name'] or '?'}; {len(skipped)} skipped; contacts cache {project / CONTACTS_FILE}", flush=True)
    if a.dry_run or not todo:
        print(json.dumps({"drafted": 0, "skipped": skipped, "would_draft": [d.name for d in todo]}))
        return 0
    results = []
    with ThreadPoolExecutor(max_workers=max(1, a.workers)) as pool:
        for r in pool.map(lambda d: draft_one(d, project, who, model, sys.executable, a.timeout), todo):
            results.append(r)
            print(f"  {'ok  ' if r['ok'] else 'FAIL'} {r['paper']}  {r['draft'] or r['error'][:200]}"
                  f"  {r['via']}  {r['minutes']} min", flush=True)
    ok = sum(r["ok"] for r in results)
    print(json.dumps({"drafted": ok, "failed": len(results) - ok, "skipped": len(skipped), "results": results}))
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
