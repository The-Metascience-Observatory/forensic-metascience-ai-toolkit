"""The review page's "Mark email sent" and "Mark PubPeer done" buttons:
record that the journal and/or the authors were emailed about a paper, or
that a comment was posted on PubPeer, without a draft.

Each mark is a `journal_emailed` / `authors_emailed` / `pubpeer_submitted`
row in `outreach_events`
(the status events the findings site and its dashboard read), dated the day
the person gives. Its event id is `<kind>:<doi>:manual:<date>`, so marking
the same day twice changes nothing, and "Undo" voids exactly that row. After
a change the site checkout's snapshot (`data/forensic_findings/`) is rewritten, as for a sent
draft (`draft_sent.py`); committing and pushing the site stay with the person.

    python -m forensic_metascience_ai_toolkit.email_sent <paper_dir> --list
    python -m forensic_metascience_ai_toolkit.email_sent <paper_dir> --mark journal,authors|pubpeer
        [--date YYYY-MM-DD] [--who NAME] [--site-dir DIR]
    python -m forensic_metascience_ai_toolkit.email_sent <paper_dir> --undo EVENT_UID [--site-dir DIR]

Prints JSON: the paper's DOI, its email and PubPeer events (drafts' and manual ones, voided
ones left out) and, after a change, how the snapshot went. A database failure
is reported in `error`, never raised.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path

from . import draft_sent as D
from . import publication as P

KINDS = {"journal": "journal_emailed", "authors": "authors_emailed", "pubpeer": "pubpeer_submitted"}


def paper_doi(paper_dir: Path) -> str:
    from .drafts import paper_facts
    doi = paper_facts(Path(paper_dir)).get("doi") or ""
    if not doi:
        raise ValueError("this paper has no DOI in its metadata or XML, so nothing can be recorded")
    return P.norm_doi(doi)


def manual_uid(kind: str, doi: str, day: str) -> str:
    return f"{kind}:{doi}:manual:{day}"


def list_events(conn, doi: str) -> list[dict]:
    rows = conn.execute(
        "select event_uid, kind, occurred_on, actor, recorded_at from outreach_events "
        "where doi=%s and kind = any(%s) and voided_at is null order by occurred_on, id",
        (doi, list(KINDS.values()))).fetchall()
    return [{"uid": r[0], "kind": r[1], "on": str(r[2]), "by": r[3] or "",
             "at": r[4].isoformat(timespec="seconds") if r[4] else None,
             "source": "manual" if r[0] and ":manual:" in r[0] else "draft" if r[0] else "other"}
            for r in rows]


def mark(conn, doi: str, who: list[str], day: str, actor: str = "") -> list[str]:
    kinds = [KINDS[w] for w in who]
    for kind in kinds:
        uid = manual_uid(kind, doi, day)
        P.add_event(conn, doi, kind, day, actor=actor or None, event_uid=uid)
        conn.execute("update outreach_events set voided_at=null where event_uid=%s", (uid,))
    return kinds


def undo(conn, doi: str, uid: str) -> int:
    # Only this paper's manual email marks; a draft's are undone on the draft.
    if not any(uid == manual_uid(k, doi, uid.rsplit(":", 1)[-1]) for k in KINDS.values()):
        raise ValueError("only a mark made with this button can be undone here")
    return conn.execute("update outreach_events set voided_at=now() where event_uid=%s and voided_at is null",
                        (uid,)).rowcount


def run(paper_dir: str | Path, action: str, who: list[str] | None = None, day: str | None = None,
        actor: str = "", uid: str = "", site: str | Path | None = None, connect=None, snapshot=None) -> dict:
    doi = paper_doi(Path(paper_dir))
    out: dict = {"doi": doi}
    if action == "mark":
        if not who or any(w not in KINDS for w in who):
            raise ValueError(f"say what was done: {', '.join(KINDS)}")
        day = day or dt.date.today().isoformat()
        dt.date.fromisoformat(day)
        if day > dt.date.today().isoformat():
            raise ValueError("the date is in the future")
    try:
        with (connect or P._connect)() as conn:
            if action == "mark":
                out["marked"] = mark(conn, doi, who or [], day or "", actor)
            elif action == "undo":
                out["undone"] = undo(conn, doi, uid)
            out["events"] = list_events(conn, doi)
    except ValueError:
        raise
    except Exception as e:  # noqa: BLE001 -- reported to the reviewer, not raised
        out["error"] = f"The findings database could not be reached: {str(e).strip()[:300]}"
        return out
    if action != "list":
        D.refresh_snapshot(out, site, snapshot)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("paper_dir")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--list", action="store_true")
    g.add_argument("--mark", metavar="WHO", help="journal, authors, pubpeer, or a comma list")
    g.add_argument("--undo", metavar="EVENT_UID")
    ap.add_argument("--date", default=None)
    ap.add_argument("--who", default="")
    ap.add_argument("--site-dir", default=None)
    a = ap.parse_args(argv)
    try:
        if a.mark:
            out = run(a.paper_dir, "mark", [w.strip() for w in a.mark.split(",") if w.strip()],
                      a.date, a.who, site=a.site_dir)
        elif a.undo:
            out = run(a.paper_dir, "undo", uid=a.undo, site=a.site_dir)
        else:
            out = run(a.paper_dir, "list")
    except ValueError as e:
        out = {"refused": str(e)}
    print(json.dumps(out, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
