""""Get emails" on the image review page (Dan, 2026-12-04): the draft job
looks up the addresses as for a drafted email, then writes an email whose body
is only the citation line built from the paper's metadata -- no model drafts
anything."""
import json

from forensic_metascience_ai_toolkit import drafts as D
from tests.test_drafts import FakeCli, _paper, fetch


def test_addresses_only_writes_the_citation_line_and_calls_no_drafting_model(tmp_path):
    paper = _paper(tmp_path, readme="")
    (paper / "forensic_review" / "findings.v2.json").unlink()  # nothing to draft from: still fine
    cli = FakeCli()
    rec = D.run(paper, "email", run_cli=cli, fetch=fetch, addresses_only=True)
    assert rec["ok"], rec
    d = rec["draft"]
    assert d["addresses_only"] is True and d["model"] == "none"
    assert d["body"] == d["citation"]["plain"] and d["body"].startswith('I am writing about "A trial"')
    assert "doi.org/10.1234/x" in d["citation"]["html"]
    assert {c["email"] for c in d["cc"]} >= {"yan@uni.edu"}
    assert {c["email"] for c in d["to"]} >= {"jot@testpub.org"}
    assert len(cli.calls) == 1, "only the address lookup ran, no drafting call"
    job = json.loads(D.job_file(paper, "email").read_text())
    assert job["state"] == "done" and [s["name"] for s in job["steps"]] == ["authors", "contacts"]


def test_addresses_only_is_email_only(tmp_path):
    assert "only an email" in D.run(_paper(tmp_path), "pubpeer", addresses_only=True)["error"]
