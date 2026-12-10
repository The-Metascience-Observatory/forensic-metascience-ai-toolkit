"""`tool-stamp/1` (forensic-metascience-ai-toolkit/docs/tool_stamp.md): every Observatory tool
says which code produced a result in the same shape, with a full commit and a code hash."""
import re

from forensic_metascience_ai_toolkit.version import tool_stamp, fresh_tool_stamp, package_sha256, __version__


def test_shape():
    s = tool_stamp()
    assert list(s) == ["schema", "tool", "version", "git_commit", "git_dirty", "code_sha256"]
    assert s["schema"] == "tool-stamp/1"
    assert s["tool"] == "forensic-metascience-ai-toolkit"
    assert s["version"] == __version__
    assert s["git_commit"] is None or re.fullmatch(r"[0-9a-f]{40}([0-9a-f]{24})?", s["git_commit"])
    assert s["git_dirty"] in (True, False, "unknown")
    assert re.fullmatch(r"[0-9a-f]{64}", s["code_sha256"])


def test_cached_and_copied():
    a = tool_stamp()
    a["version"] = "changed"
    assert tool_stamp()["version"] != "changed"


def test_code_hash_algorithm(tmp_path):
    import hashlib
    (tmp_path / "b").mkdir()
    (tmp_path / "a.py").write_bytes(b"x = 1\n")
    (tmp_path / "b" / "c.py").write_bytes(b"y = 2\n")
    (tmp_path / "b" / "__pycache__").mkdir()
    (tmp_path / "b" / "__pycache__" / "c.py").write_bytes(b"ignored")
    (tmp_path / "notes.md").write_bytes(b"ignored")
    want = hashlib.sha256(b"a.py\0x = 1\nb/c.py\0y = 2\n").hexdigest()
    assert package_sha256(tmp_path) == want


def test_outside_a_checkout(monkeypatch):
    import forensic_metascience_ai_toolkit.version as m
    monkeypatch.setattr(m, "_stamp_git", lambda *a: None)
    s = fresh_tool_stamp()
    assert s["git_commit"] is None and s["git_dirty"] == "unknown"


def test_copy_paste_run_names_the_detector_commit_not_the_toolkits():
    """Before 2026-12-10 a copy-paste run recorded only the toolkit's commit beside the
    detector's version: the commit did not identify the detector code that ran."""
    import pytest
    from forensic_metascience_ai_toolkit import analysis_runs, copypaste_plugin
    if not copypaste_plugin.available():
        pytest.skip("copy-paste detector not installed")
    tools = analysis_runs.run_tools("copy_paste")
    assert [t["role"] for t in tools] == ["detector", "runner"]
    assert tools[0]["tool"] == "copy-paste-detector"
    assert tools[1]["tool"] == "forensic-metascience-ai-toolkit"
    assert tools[0]["version"] == copypaste_plugin.load().__version__


def test_missing_detector_is_named_not_borrowed():
    from forensic_metascience_ai_toolkit import analysis_runs
    tools = analysis_runs.run_tools("image_forensics", installed=False)
    assert tools[0] == {"role": "detector", "schema": "tool-stamp/1",
                        "tool": "metascience-observatory-image-analysis", "version": None,
                        "git_commit": None, "git_dirty": "unknown", "code_sha256": None}
    assert tools[1]["tool"] == "forensic-metascience-ai-toolkit"


def test_toolkit_component_has_one_entry():
    from forensic_metascience_ai_toolkit import analysis_runs
    assert [t["tool"] for t in analysis_runs.run_tools("text_track")] == ["forensic-metascience-ai-toolkit"]
