"""Record a sent email draft (or a posted PubPeer comment draft) as status
events of the paper, then refresh the public findings site's snapshot.

The review workbench's "Email sent" button calls this after it marks a draft
sent (`webapp/app/api/drafts/save`). It

1. adds `journal_emailed` (when any editor address was ticked) and
   `authors_emailed` (when any author address was ticked) to
   `outreach_events`, dated the day the draft was marked sent; the event
   ids name the draft, so marking it again changes nothing and "Undo" voids
   exactly these rows. A PubPeer draft marked posted adds
   `pubpeer_submitted` the same way;
2. rewrites the snapshot in the main website checkout, in
   `data/forensic_findings/` (`publication.write_snapshot`). The findings
   pages there are `/scaling-forensic-metascience/findings`. Committing and pushing the site stay
   with the person: nothing here reaches the public site.

The outcome is written into the draft file (`sent.db`) and printed as JSON.
A database or snapshot failure is reported there, never raised: the draft
stays marked sent either way.

    python -m forensic_metascience_ai_toolkit.draft_sent <paper_dir> <draft.json> --sent|--unsent
        [--who NAME] [--site-dir DIR]
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
from pathlib import Path

from . import publication as P

# The findings pages are part of the main website repo (since 2026-11-30); the
# snapshot has its own folder there, so nothing else in `data/` is touched.
SITE_REPO = "metascience-observatory-website"
SNAPSHOT_DIR = Path("data") / "forensic_findings"
NAME = re.compile(r"^(?:email|pubpeer)-[\w.-]+\.json$")


def site_dir(repo_root: Path | None = None) -> Path:
    """`$METASCIENCE_FORENSICS_SITE_DIR`, else `website/metascience-observatory-website`
    beside the folder that holds this toolkit checkout."""
    env = os.environ.get("METASCIENCE_FORENSICS_SITE_DIR", "").strip()
    if env:
        return Path(env).resolve()
    root = repo_root or Path(__file__).resolve().parents[2]
    return (root.parent.parent / "website" / SITE_REPO).resolve()


def kinds_for(draft: dict) -> list[str]:
    """The events a sent email stands for: who it actually went to. A posted
    PubPeer comment stands for one event."""
    if draft.get("kind") == "pubpeer":
        return ["pubpeer_submitted"]
    out = []
    if any(c.get("selected") for c in draft.get("to") or []):
        out.append("journal_emailed")
    if any(c.get("selected") for c in draft.get("cc") or []):
        out.append("authors_emailed")
    return out


def event_uid(kind: str, doi: str, draft_name: str) -> str:
    return f"{kind}:{doi}:{draft_name}"


def record(conn, draft: dict, draft_name: str, sent: bool, who: str = "") -> list[str]:
    """Add (sent) or void (unsent) this draft's events; returns the kinds touched."""
    doi = P.norm_doi(str((draft.get("paper") or {}).get("doi") or ""))
    if not sent:
        kinds = ("pubpeer_submitted",) if draft.get("kind") == "pubpeer" else ("journal_emailed", "authors_emailed")
        uids = [event_uid(k, doi, draft_name) for k in kinds]
        rows = conn.execute(
            "update outreach_events set voided_at=now() where event_uid = any(%s) and voided_at is null "
            "returning kind", (uids,)).fetchall()
        return [r[0] for r in rows]
    day = str((draft.get("sent") or {}).get("at") or dt.date.today().isoformat())[:10]
    kinds = kinds_for(draft)
    for kind in kinds:
        uid = event_uid(kind, doi, draft_name)
        P.add_event(conn, doi, kind, day, actor=who or None, event_uid=uid)
        # Marked sent again after an undo: the same row comes back.
        conn.execute("update outreach_events set voided_at=null where event_uid=%s", (uid,))
    return kinds


def refresh_snapshot(out: dict, site: str | Path | None = None, snapshot=None) -> None:
    """Rewrite the snapshot in the site checkout (`SNAPSHOT_DIR`); the outcome goes into `out`
    (`snapshot` or `snapshot_error`). Nothing is committed or pushed."""
    root = Path(site or site_dir())
    data = root / SNAPSHOT_DIR
    try:
        if not root.is_dir():
            raise FileNotFoundError(f"no site checkout at {root}")
        res = (snapshot or P.write_snapshot)(data)
        out["snapshot"] = {"dir": str(data), "files": res.get("files"), "papers": res.get("papers")}
    except Exception as e:  # noqa: BLE001
        out["snapshot_error"] = f"The site snapshot was not refreshed: {str(e).strip()[:300]}"


def run(paper_dir: str | Path, draft_name: str, sent: bool, who: str = "",
        site: str | Path | None = None, connect=None, snapshot=None) -> dict:
    if not NAME.match(draft_name):
        raise ValueError("not an email or PubPeer draft")
    file = Path(paper_dir) / "drafts" / draft_name
    draft = json.loads(file.read_text(encoding="utf-8"))
    out: dict = {"at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"), "sent": sent}
    try:
        with (connect or P._connect)() as conn:
            out["events"] = record(conn, draft, draft_name, sent, who)
    except Exception as e:  # noqa: BLE001 -- reported to the reviewer, not raised
        out["error"] = f"The findings database was not updated: {str(e).strip()[:300]}"
    if "error" not in out:
        refresh_snapshot(out, site, snapshot)
    # Read again: the workbench may have saved the draft meanwhile.
    draft = json.loads(file.read_text(encoding="utf-8"))
    if isinstance(draft.get("sent"), dict):
        draft["sent"]["db"] = out
    elif not sent:
        draft["unsent_db"] = out
    tmp = file.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(draft, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, file)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("paper_dir")
    ap.add_argument("draft")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--sent", action="store_true")
    g.add_argument("--unsent", action="store_true")
    ap.add_argument("--who", default="")
    ap.add_argument("--site-dir", default=None)
    a = ap.parse_args(argv)
    print(json.dumps(run(a.paper_dir, a.draft, a.sent, a.who, a.site_dir), default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
