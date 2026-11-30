"""draft_sent: a sent email draft becomes outreach events and a site snapshot."""

import json
from contextlib import contextmanager

from forensic_metascience_ai_toolkit import draft_sent as S

NAME = "email-20261117-100000.json"


def _draft(tmp_path, to=True, cc=True, sent=True):
    paper = tmp_path / "10.1038--x"
    (paper / "drafts").mkdir(parents=True)
    d = {"kind": "email", "paper": {"doi": "10.1038/X_1"},
         "to": [{"email": "ed@j.org", "selected": to}], "cc": [{"email": "a@u.edu", "selected": cc}],
         "sent": {"at": "2026-11-17T12:00:00Z", "by": "Dan"} if sent else None}
    (paper / "drafts" / NAME).write_text(json.dumps(d))
    return paper


class FakeConn:
    def __init__(self, fail=None):
        self.calls, self.fail = [], fail

    def execute(self, sql, params=()):
        if self.fail:
            raise RuntimeError(self.fail)
        self.calls.append((" ".join(sql.split()), params))
        conn = self

        class R:
            def fetchall(self):
                return [("journal_emailed",)] if "voided_at=now()" in conn.calls[-1][0] else []
        return R()


def _connect(conn):
    @contextmanager
    def go():
        yield conn
    return go


def test_sent_adds_one_event_per_kind_of_recipient_and_refreshes_the_snapshot(tmp_path):
    paper, conn, snaps = _draft(tmp_path), FakeConn(), []
    site = tmp_path / "site"
    site.mkdir()
    out = S.run(paper, NAME, True, "Dan", site, connect=_connect(conn),
                snapshot=lambda d: snaps.append(d) or {"files": {"written": 2}, "papers": 3})
    assert out["events"] == ["journal_emailed", "authors_emailed"]
    inserts = [p for sql, p in conn.calls if sql.startswith("insert into outreach_events")]
    assert [(p[0], p[2], str(p[3]), p[6], p[7]) for p in inserts] == [
        ("10.1038/x_1", "journal_emailed", "2026-11-17", "Dan", f"journal_emailed:10.1038/x_1:{NAME}"),
        ("10.1038/x_1", "authors_emailed", "2026-11-17", "Dan", f"authors_emailed:10.1038/x_1:{NAME}"),
    ]
    assert snaps == [site / "data" / "forensic_findings"] and out["snapshot"]["papers"] == 3
    saved = json.loads((paper / "drafts" / NAME).read_text())
    assert saved["sent"]["db"]["events"] == ["journal_emailed", "authors_emailed"]


def test_only_ticked_recipients_count(tmp_path):
    out = S.run(_draft(tmp_path, cc=False), NAME, True, "Dan", tmp_path, connect=_connect(FakeConn()),
                snapshot=lambda d: {})
    assert out["events"] == ["journal_emailed"]


def test_undo_voids_exactly_this_drafts_events(tmp_path):
    conn = FakeConn()
    out = S.run(_draft(tmp_path, sent=False), NAME, False, "Dan", tmp_path, connect=_connect(conn),
                snapshot=lambda d: {})
    sql, params = conn.calls[0]
    assert sql.startswith("update outreach_events set voided_at=now() where event_uid = any(")
    assert params[0] == [f"journal_emailed:10.1038/x_1:{NAME}", f"authors_emailed:10.1038/x_1:{NAME}"]
    assert out["events"] == ["journal_emailed"]


def test_a_database_failure_is_reported_not_raised_and_skips_the_snapshot(tmp_path):
    snaps = []
    out = S.run(_draft(tmp_path), NAME, True, "Dan", tmp_path, connect=_connect(FakeConn(fail="connection refused")),
                snapshot=lambda d: snaps.append(d))
    assert "connection refused" in out["error"] and snaps == []


def test_a_missing_site_checkout_is_reported(tmp_path):
    out = S.run(_draft(tmp_path), NAME, True, "Dan", tmp_path / "nowhere", connect=_connect(FakeConn()),
                snapshot=lambda d: {})
    assert "no site checkout" in out["snapshot_error"]


def test_the_site_is_found_beside_the_toolkit(tmp_path, monkeypatch):
    monkeypatch.delenv("METASCIENCE_FORENSICS_SITE_DIR", raising=False)
    assert S.site_dir(tmp_path / "AA" / "toolkit") == (tmp_path / "website" / "metascience-observatory-website").resolve()
    monkeypatch.setenv("METASCIENCE_FORENSICS_SITE_DIR", str(tmp_path / "s"))
    assert S.site_dir() == (tmp_path / "s").resolve()


def test_a_posted_pubpeer_draft_records_pubpeer_submitted_and_undo_voids_it(tmp_path):
    name = "pubpeer-20261120-100000.json"
    paper = tmp_path / "10.1038--x"
    (paper / "drafts").mkdir(parents=True)
    (paper / "drafts" / name).write_text(json.dumps({
        "kind": "pubpeer", "paper": {"doi": "10.1038/X_1"}, "to": [], "cc": [{"email": "a@u.edu", "selected": True}],
        "sent": {"at": "2026-11-20T09:00:00Z", "by": "Dan"}}))
    conn = FakeConn()
    out = S.run(paper, name, True, "Dan", tmp_path, connect=_connect(conn), snapshot=lambda d: {})
    assert out["events"] == ["pubpeer_submitted"]
    inserts = [p for sql, p in conn.calls if sql.startswith("insert into outreach_events")]
    assert [(p[2], str(p[3]), p[7]) for p in inserts] == [
        ("pubpeer_submitted", "2026-11-20", f"pubpeer_submitted:10.1038/x_1:{name}")]
    conn = FakeConn()
    S.run(paper, name, False, "Dan", tmp_path, connect=_connect(conn), snapshot=lambda d: {})
    assert f"pubpeer_submitted:10.1038/x_1:{name}" in conn.calls[0][1][0]
