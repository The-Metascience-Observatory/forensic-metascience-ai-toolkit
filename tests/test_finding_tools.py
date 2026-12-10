"""finding_tools: which code produced a paper's findings, read from its run records, with
nothing invented for runs from before the tool stamp (docs/tool_stamp.md)."""
import json
import subprocess
from pathlib import Path

from forensic_metascience_ai_toolkit import finding_tools as F

STAMP = {"role": "detector", "schema": "tool-stamp/1", "tool": "copy-paste-detector", "version": "0.16.1",
         "git_commit": "a" * 40, "git_dirty": False, "code_sha256": "b" * 64}


def archive(root: Path, runs: list[dict]):
    (root / ".analysis_runs").mkdir(parents=True)
    (root / ".analysis_runs" / "index.json").write_text(json.dumps({"runs": {r["id"]: r for r in runs}}))


def run(rid, paper, component, prov, at, status="completed"):
    return {"id": rid, "paper": paper, "component": component, "provenance": prov, "status": status,
            "completed_at": at}


def test_stamped_run_is_copied_and_newest_completed_wins(tmp_path):
    paper = tmp_path / "proj" / "10.1234--x"
    paper.mkdir(parents=True)
    archive(tmp_path / "proj", [
        run("r1", "10.1234--x", "copy_paste", {"version": "0.3.0"}, "2026-10-01"),
        run("r2", "10.1234--x", "copy_paste", {"tools": [STAMP]}, "2026-12-01"),
        run("r3", "10.1234--x", "copy_paste", {"tools": []}, "2026-12-05", status="failed"),
        run("r4", "10.1234--other", "copy_paste", {"version": "9.0.0"}, "2026-12-09"),
        run("r5", "10.1234--x", "image_forensics", {"version": "0.30.0"}, "2026-12-09")])
    out = F.tools_for_paper(paper, "copy_paste")
    assert out["run_id"] == "r2" and out["tools"] == [STAMP]
    assert F.tools_for_paper(paper, "image_forensics")["tools"][0]["tool"] == F.IMAGE


def test_old_copy_paste_run_does_not_borrow_the_toolkit_commit(tmp_path):
    paper = tmp_path / "proj" / "PMC1.1"
    paper.mkdir(parents=True)
    archive(tmp_path / "proj", [run("r1", "PMC1.1", "copy_paste", {
        "version": "0.4.0", "git_sha": "6631a2849e8c", "code_sha256": "c" * 64,
        "backend": "claude", "model": "sonnet"}, "2026-12-03")])
    tools = F.tools_for_paper(paper, "copy_paste")["tools"]
    assert tools[0] == {"role": "detector", "schema": "tool-stamp/1", "tool": F.COPY_PASTE, "version": "0.4.0",
                        "git_commit": None, "git_dirty": "unknown", "code_sha256": None}
    assert tools[1] == {"role": "reviewer", "kind": "model", "name": "sonnet", "provider": "claude"}


def test_copy_paste_model_not_listed_when_no_ai_ran(tmp_path):
    paper = tmp_path / "proj" / "PMC1.1"
    paper.mkdir(parents=True)
    archive(tmp_path / "proj", [run("r1", "PMC1.1", "copy_paste",
                                    {"version": "0.3.0", "backend": "none", "model": "grok-4.6"}, "2026-11-03")])
    assert [t["tool"] for t in F.tools_for_paper(paper, "copy_paste")["tools"]] == [F.COPY_PASTE]


def test_image_run_from_before_the_split_is_the_toolkit(tmp_path):
    paper = tmp_path / "proj" / "10.1234--x"
    paper.mkdir(parents=True)
    head = subprocess.run(["git", "-C", str(F._TOOLKIT_REPO), "rev-parse", "HEAD"],
                          capture_output=True, text=True).stdout.strip()
    archive(tmp_path / "proj", [run("r1", "10.1234--x", "image_forensics",
                                    {"version": "1.46.0", "git_sha": head[:12], "git_dirty": True}, "2026-09-01")])
    t = F.tools_for_paper(paper, "image_forensics")["tools"][0]
    assert t["tool"] == F.TOOLKIT and t["version"] == "1.46.0" and t["git_dirty"] is True
    assert t["git_commit"] == (head or None)


def test_short_commit_unknown_to_the_checkout_is_dropped():
    assert F.full_commit(F.TOOLKIT, "0000000deadbeef") is None
    assert F.full_commit(F.TOOLKIT, "not-a-sha") is None
    assert F.full_commit(F.TOOLKIT, "A" * 40) == "a" * 40


def test_rng_run_meta(tmp_path):
    d = tmp_path / "10.1234--x" / "forensic_review_rng"
    d.mkdir(parents=True)
    (d / "run_meta.json").write_text(json.dumps({"rngdetect_version": "0.1.0", "analysed_at": "2026-11-20"}))
    out = F.tools_for_paper(d.parent, "rng")
    assert out["tools"][0]["tool"] == F.RNG and out["tools"][0]["version"] == "0.1.0"
    assert out["tools"][0]["git_commit"] is None
    (d / "run_meta.json").write_text(json.dumps({"tools": [{**STAMP, "tool": "rngdetect"}], "run_id": "r_rng_1"}))
    assert F.tools_for_paper(d.parent, "rng")["tools"][0]["git_commit"] == "a" * 40


def test_review_lists_the_toolkit_and_its_models(tmp_path):
    paper = tmp_path / "10.1234--x"
    for name, meta in {
        "forensic_review": {"version": "1.90.0", "git_sha": None, "analysed_at": "2026-11-01",
                            "stages": {"tool_agent": {"models_resolved": ["claude-opus-5-5"]},
                                       "science": {"primary_billed_model": "claude-opus-5-5"}}},
        "forensic_review_2": {"version": "1.95.0", "analysed_at": "2026-11-20",
                              "stages": {"tool_agent": {"models_resolved": ["claude-sonnet-5-5"]}}},
        "forensic_review_rng": {"version": "9", "analysed_at": "2026-12-09"},
        "forensic_review_image": {"version": "0.30.0", "analysed_at": "2026-12-09"},
    }.items():
        (paper / name).mkdir(parents=True)
        (paper / name / "run_meta.json").write_text(json.dumps(meta))
    tools = F.tools_for_paper(paper, "review")["tools"]
    assert [(t.get("tool") or t.get("name"), t.get("version")) for t in tools] == [
        (F.TOOLKIT, "1.95.0"), ("claude-sonnet-5-5", None)]


def test_cli_says_when_there_is_no_run(tmp_path, capsys):
    assert F.main([str(tmp_path), "rng"]) == 0
    assert json.loads(capsys.readouterr().out) == {"tools": None,
                                                   "reason": "no completed rng run recorded for this paper"}
