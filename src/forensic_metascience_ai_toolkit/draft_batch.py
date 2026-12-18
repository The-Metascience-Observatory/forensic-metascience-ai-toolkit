"""Draft the journal email for many papers of a seeded-RNG screen at once.

"Top level" papers are the ones the triage left in the screen folder itself:
verdict `finding` or `borderline` (innocent uses move to `likely_innocent/`,
screen artefacts to `screen_artefacts/`; see
metascience-observatory-rng-detector `scripts/run_repo_agents.py`). For each,
this runs the same drafting job as the review page's "Draft email" button
(`drafts.py`, one process per paper), with what that button would pass:
the paper XML's author addresses, the reproduction repository's GitHub
address, the shared journal-contacts cache at the screen root, and the
sender's name, footer and drafting model from the webapp's settings.

    python -m forensic_metascience_ai_toolkit.draft_batch SCREEN_DIR
        [--workers 10] [--only DIR ...] [--new-only] [--model sonnet|opus]
        [--who NAME] [--backend api|cli] [--dry-run]

By default every draft here runs through the `claude -p` CLI on the machine's
Claude Code login, never the API (`drafts.py --backend cli`; Dan 2026-12-15:
always the Claude Code CLI). `--backend api` uses the Anthropic API ONLY
(`drafts.py --api-only`): when the API fails (credit used up, limits, outage),
the paper's draft fails and is reported, with no CLI fallback. The review page's "Draft
email" button keeps its own API-then-CLI fallback.

`--new-only` skips a paper that already has an email draft (what the screen
driver uses after triage, so a paper is drafted once). A paper whose email was
already marked sent, or whose journal is recorded as emailed in the findings
database ("Mark email sent"), is always skipped. Nothing is sent: the drafts appear on
the paper's review page. Prints one line per paper and a JSON summary.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .drafts import CONTACTS_FILE, DRAFTS_DIRNAME, running_job

LINK = re.compile(r"\[([^\]\n]+)\]\((https?://[^\s)]+)\)")


def settings_file() -> Path:
    """The webapp's settings.json (`webapp/lib/directory.ts settingsPath`)."""
    env = os.environ.get("METASCIENCE_SETTINGS_FILE")
    if env:
        return Path(env).resolve()
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    elif sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return base / "metascience" / "webapp" / "settings.json"


def _read(path: Path) -> dict:
    try:
        v = json.loads(path.read_text(encoding="utf-8"))
        return v if isinstance(v, dict) else {}
    except (OSError, ValueError):
        return {}


def footer_parts(source: str) -> dict:
    """`webapp/lib/emailFooter.ts footerParts`: plain and HTML lines."""
    import html
    lines = [ln.rstrip() for ln in str(source or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    lines = [ln for i, ln in enumerate(lines) if ln or 0 < i < len(lines) - 1]
    while lines and not lines[-1]:
        lines.pop()

    def as_html(ln: str) -> str:
        out, at = "", 0
        for m in LINK.finditer(ln):
            out += html.escape(ln[at:m.start()]) + f'<a href="{html.escape(m.group(2))}">{html.escape(m.group(1))}</a>'
            at = m.end()
        return out + html.escape(ln[at:])
    return {"plain": [LINK.sub(r"\1", ln) for ln in lines], "html": [as_html(ln) for ln in lines]}


def sender(who: str | None = None) -> dict:
    """The sender as the webapp resolves a local user: the named reviewer, else
    the directory's first admin; their profile's footer and drafting model."""
    sfile = settings_file()
    reviewers = [r for r in _read(sfile).get("reviewers") or [] if isinstance(r, dict)]
    pick = None
    if who:
        pick = next((r for r in reviewers if str(r.get("name", "")).strip().lower() == who.strip().lower()), None)
    pick = pick or next((r for r in reviewers if r.get("role") == "admin"), None) or {}
    name = (who or pick.get("name") or "").strip()
    key = str(pick.get("email") or "").strip().lower() or (f"name:{name}" if name else "")
    profile = _read(sfile.with_name("profiles.json")).get(key) or {}
    model = profile.get("draft_model") if profile.get("draft_model") in ("sonnet", "opus") else "sonnet"
    return {"name": name, "footer": footer_parts(profile.get("email_footer") or ""), "model": model}


#: A paper's RNG triage verdict, the `Verdict:` line of its `rng_triage.md` (Dan, 2026-12-12; it
#: replaced the A/B/C category, the artefact type and the screen-artefact line). `finding` and
#: `borderline` papers stay at the top level of their screen folder and go on to a person;
#: the rest are sorted into `likely_innocent/` or `screen_artefacts/`. The same list as the RNG
#: detector's `rngdetect/report/triage_note.py`.
VERDICTS = ("finding", "borderline", "disclosed_use", "not_data", "other_innocent", "plot_jitter",
            "graphic_element", "screen_problem", "below_threshold", "loose_fit")
FINDING_VERDICTS = ("finding", "borderline")
#: The verdicts that are not findings: what an innocent or artefact RNG match is.
#: `below_threshold` (2026-12-16) is set from the chance figure; `loose_fit` is the old agent-judged
#: chance fit, still read in older notes.
ARTEFACT_TYPES = ("plot_jitter", "graphic_element", "screen_problem", "below_threshold", "loose_fit", "not_data", "other_innocent",
                  "disclosed_use")
_VERDICT = re.compile(r"^[-*\s]*\**Verdict:?\**:?\s*`?(" + "|".join(VERDICTS) + r")\b", re.M | re.I)


def verdict(d: Path) -> str | None:
    """The `Verdict:` of the paper's `rng_triage.md` (one of `VERDICTS`), or None."""
    p = d / "rng_triage.md"
    if not p.exists():
        return None
    m = _VERDICT.search(p.read_text(errors="replace"))
    return m.group(1).lower() if m else None


def artefact_type(d: Path) -> str | None:
    """The paper's verdict when it is not a finding (one of `ARTEFACT_TYPES`), else None."""
    v = verdict(d)
    return v if v in ARTEFACT_TYPES else None


def top_level(screen: Path) -> list[Path]:
    """Paper folders directly in the screen folder whose verdict is `finding`
    or `borderline` (a re-review that finds a paper innocent may leave the
    folder in place until it is sorted)."""
    out = []
    for d in sorted(screen.iterdir()):
        if not d.is_dir() or d.is_symlink() or not (d / "metadata.json").exists():
            continue
        if verdict(d) in FINDING_VERDICTS:
            out.append(d)
    return out


def email_drafts(d: Path) -> list[dict]:
    out = []
    for f in sorted((d / DRAFTS_DIRNAME).glob("email-*.json")):
        try:
            out.append(json.loads(f.read_text(encoding="utf-8")))
        except (OSError, ValueError):
            pass
    return out


def repo_url(d: Path) -> str:
    """The reproduction repository's GitHub address (its `origin`), or ""."""
    repos = [g.parent for g in d.glob("*/.git")]
    if len(repos) != 1:
        return ""
    r = subprocess.run(["git", "-C", str(repos[0]), "remote", "get-url", "origin"], capture_output=True, text=True)
    url = r.stdout.strip()
    m = re.match(r"^(?:git@github\.com:|https://github\.com/)([\w.-]+)/([\w.-]+?)(?:\.git)?$", url)
    return f"https://github.com/{m.group(1)}/{m.group(2)}" if m else ""


def emailed(d: Path) -> str:
    """The date the journal was recorded as emailed ("Mark email sent" or a
    draft marked sent), or "". Those marks are kept by an optional outreach
    publisher (`findings_publisher`, installed separately); without it, or
    when its database cannot be reached, nothing is skipped."""
    try:
        import importlib
        out = importlib.import_module("findings_publisher.email_sent").run(d, "list")
    except Exception:  # noqa: BLE001 -- no publisher, no DOI, no database: draft anyway
        return ""
    days = [e["on"] for e in out.get("events") or [] if e.get("kind") == "journal_emailed"]
    return max(days) if days else ""


def skip_reason(d: Path, new_only: bool) -> str:
    drafts = email_drafts(d)
    if any(x.get("sent") for x in drafts):
        return "an email draft is already marked sent"
    if (day := emailed(d)):
        return f"the journal was already emailed ({day})"
    if new_only and drafts:
        return "already has an email draft"
    if running_job(d, "email"):
        return "an email draft is being made"
    return ""


def draft_one(d: Path, screen: Path, who: dict, model: str, python: str, timeout: int,
              backend: str = "cli") -> dict:
    argv = [python, "-m", "forensic_metascience_ai_toolkit.drafts", str(d), "--kind", "email",
            "--who", who["name"], "--repo-url", repo_url(d), "--contacts-dir", str(screen),
            "--footer", json.dumps(who["footer"]), "--model", model,
            *(["--backend", "cli"] if backend == "cli" else ["--api-only"])]
    t0 = time.time()
    try:
        p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
        out = json.loads(p.stdout.strip().splitlines()[-1]) if p.stdout.strip() else {}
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
    ap.add_argument("screen", help="the screen's project folder (e.g. .../rng_europepmc_screen_pdfs)")
    ap.add_argument("--only", nargs="*", default=None, help="paper folder names (top level only)")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--new-only", action="store_true", help="skip papers that already have an email draft")
    ap.add_argument("--model", choices=("sonnet", "opus"), default=None,
                    help="drafting model (default: the sender's Settings choice)")
    ap.add_argument("--who", default=None, help="sender name (default: the webapp's first admin)")
    ap.add_argument("--backend", choices=("api", "cli"), default="cli",
                    help="cli (default; Dan, 2026-12-15): the `claude -p` CLI on the Claude Code login only; "
                         "api: the Anthropic API only")
    ap.add_argument("--timeout", type=int, default=1800, help="seconds per paper")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    screen = Path(a.screen).resolve()
    papers = top_level(screen)
    if a.only is not None:
        want = set(a.only)
        papers = [d for d in papers if d.name in want]
    who = sender(a.who)
    model = a.model or who["model"]
    todo, skipped = [], []
    for d in papers:
        why = skip_reason(d, a.new_only)
        (skipped.append({"paper": d.name, "skipped": why}) if why else todo.append(d))
    print(f"{len(papers)} top-level paper(s); {len(todo)} to draft with {model} as {who['name'] or '?'}; "
          f"{len(skipped)} skipped; contacts cache {screen / CONTACTS_FILE}", flush=True)
    for s in skipped:
        print(f"  skip {s['paper']}: {s['skipped']}", flush=True)
    if a.dry_run or not todo:
        print(json.dumps({"drafted": [], "skipped": skipped, "would_draft": [d.name for d in todo]}))
        return 0
    results = []
    with ThreadPoolExecutor(max_workers=max(1, a.workers)) as pool:
        for r in pool.map(lambda d: draft_one(d, screen, who, model, sys.executable, a.timeout, a.backend), todo):
            results.append(r)
            print(f"  {'ok  ' if r['ok'] else 'FAIL'} {r['paper']}  {r['draft'] or r['error'][:200]}"
                  f"  {r['via']}  {r['minutes']} min", flush=True)
    ok = sum(r["ok"] for r in results)
    print(json.dumps({"drafted": ok, "failed": len(results) - ok, "skipped": len(skipped), "results": results}))
    return 0 if ok == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
