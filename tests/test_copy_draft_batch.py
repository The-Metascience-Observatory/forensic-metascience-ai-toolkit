"""Copy-paste high-priority papers get the Draft email job, on the claude CLI."""
import json

from forensic_metascience_ai_toolkit import copy_draft_batch as B


def _paper(root, name, verdict, priority=None):
    d = root / name
    d.mkdir()
    review = {"paper_verdict": verdict, **({"priority": priority} if priority else {})}
    (d / "copy_review.json").write_text(json.dumps({"review": review}))
    return d


def test_only_high_priority_leads_are_picked(tmp_path):
    _paper(tmp_path, "A", "worth_investigating", "high")
    _paper(tmp_path, "B", "worth_investigating", "normal")
    _paper(tmp_path, "C", "false_positive")
    (tmp_path / "D").mkdir()
    assert [d.name for d in B.high_priority(tmp_path)] == ["A"]


def test_the_draft_job_runs_on_the_cli(tmp_path, monkeypatch):
    d = _paper(tmp_path, "A", "worth_investigating", "high")
    seen = {}

    class Done:
        stdout, stderr = json.dumps({"ok": True, "path": ""}), ""

    def fake(argv, **kw):
        seen["argv"] = argv
        return Done()
    monkeypatch.setattr(B.subprocess, "run", fake)
    who = {"name": "Dan", "footer": {"plain": [], "html": []}}
    r = B.draft_one(d, tmp_path, who, "sonnet", "python", 60)
    argv = seen["argv"]
    assert r["ok"] and argv[argv.index("--backend") + 1] == "cli" and "--api-only" not in argv
    assert argv[argv.index("--contacts-dir") + 1] == str(tmp_path)
