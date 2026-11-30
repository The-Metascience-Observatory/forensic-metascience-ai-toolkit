"""email_sent: the review page's "Mark email sent" button, without a draft."""

import datetime as dt
import json
from contextlib import contextmanager

import pytest

from forensic_metascience_ai_toolkit import email_sent as E


def _paper(tmp_path, doi="10.1038/X_1"):
    p = tmp_path / "10.1038--x"
    p.mkdir()
    (p / "metadata.json").write_text(json.dumps({"doi": doi, "title": "T"}))
    return p


class FakeConn:
    def __init__(self, fail=None):
        self.calls, self.fail, self.rowcount = [], fail, 1

    def execute(self, sql, params=()):
        if self.fail:
            raise RuntimeError(self.fail)
        self.calls.append((" ".join(sql.split()), params))
        conn = self

        class R:
            rowcount = conn.rowcount

            def fetchall(self):
                return [("journal_emailed:10.1038/x_1:manual:2026-11-18", "journal_emailed",
                         dt.date(2026, 11, 18), "Dan", None),
                        ("authors_emailed:10.1038/x_1:email-1.json", "authors_emailed",
                         dt.date(2026, 11, 17), "Dan", None)]
        return R()


def _connect(conn):
    @contextmanager
    def go():
        yield conn
    return go


def test_mark_adds_one_event_per_recipient_kind_and_refreshes_the_snapshot(tmp_path):
    conn, snaps = FakeConn(), []
    site = tmp_path / "site"
    site.mkdir()
    out = E.run(_paper(tmp_path), "mark", ["journal", "authors"], "2026-11-18", "Dan", site=site,
                connect=_connect(conn), snapshot=lambda d: snaps.append(d) or {"papers": 3})
    inserts = [p for sql, p in conn.calls if sql.startswith("insert into outreach_events")]
    assert [(p[0], p[2], str(p[3]), p[6], p[7]) for p in inserts] == [
        ("10.1038/x_1", "journal_emailed", "2026-11-18", "Dan", "journal_emailed:10.1038/x_1:manual:2026-11-18"),
        ("10.1038/x_1", "authors_emailed", "2026-11-18", "Dan", "authors_emailed:10.1038/x_1:manual:2026-11-18"),
    ]
    assert out["marked"] == ["journal_emailed", "authors_emailed"]
    assert [e["source"] for e in out["events"]] == ["manual", "draft"]
    assert snaps == [site / "data" / "forensic_findings"]


def test_listing_touches_nothing_and_skips_the_snapshot(tmp_path):
    conn, snaps = FakeConn(), []
    out = E.run(_paper(tmp_path), "list", connect=_connect(conn), snapshot=lambda d: snaps.append(d))
    assert len(conn.calls) == 1 and conn.calls[0][0].startswith("select") and snaps == []
    assert out["events"][0] == {"uid": "journal_emailed:10.1038/x_1:manual:2026-11-18", "kind": "journal_emailed",
                                "on": "2026-11-18", "by": "Dan", "at": None, "source": "manual"}


def test_undo_voids_only_a_manual_mark_of_this_paper(tmp_path):
    conn, p = FakeConn(), _paper(tmp_path)
    uid = "journal_emailed:10.1038/x_1:manual:2026-11-18"
    E.run(p, "undo", uid=uid, site=tmp_path, connect=_connect(conn), snapshot=lambda d: {})
    assert conn.calls[0][0].startswith("update outreach_events set voided_at=now()") and conn.calls[0][1] == (uid,)
    for other in ("authors_emailed:10.1038/x_1:email-1.json", "journal_emailed:10.9/other:manual:2026-11-18"):
        with pytest.raises(ValueError):
            E.run(p, "undo", uid=other, connect=_connect(FakeConn()))


def test_refusals(tmp_path):
    p = _paper(tmp_path)
    future = (dt.date.today() + dt.timedelta(days=2)).isoformat()
    for who, day in ((["journal"], future), ([], None), (["editor"], None), (["journal"], "18/11/2026")):
        with pytest.raises(ValueError):
            E.run(p, "mark", who, day, connect=_connect(FakeConn()))
    (p / "metadata.json").write_text("{}")
    with pytest.raises(ValueError, match="no DOI"):
        E.run(p, "list", connect=_connect(FakeConn()))


def test_a_database_failure_is_reported_not_raised(tmp_path):
    snaps = []
    out = E.run(_paper(tmp_path), "mark", ["journal"], None, connect=_connect(FakeConn(fail="connection refused")),
                snapshot=lambda d: snaps.append(d))
    assert "connection refused" in out["error"] and snaps == []


def test_mark_pubpeer_done_adds_one_pubpeer_submitted_event_that_can_be_undone(tmp_path):
    conn = FakeConn()
    paper = _paper(tmp_path)
    out = E.run(paper, "mark", ["pubpeer"], "2026-11-19", "Dan", site=tmp_path,
                connect=_connect(conn), snapshot=lambda d: {})
    inserts = [p for sql, p in conn.calls if sql.startswith("insert into outreach_events")]
    assert [(p[2], str(p[3]), p[7]) for p in inserts] == [
        ("pubpeer_submitted", "2026-11-19", "pubpeer_submitted:10.1038/x_1:manual:2026-11-19")]
    assert out["marked"] == ["pubpeer_submitted"]
    out = E.run(paper, "undo", uid="pubpeer_submitted:10.1038/x_1:manual:2026-11-19", site=tmp_path,
                connect=_connect(FakeConn()), snapshot=lambda d: {})
    assert out["undone"] == 1
