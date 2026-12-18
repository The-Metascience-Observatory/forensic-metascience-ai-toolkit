"""draft_batch: which papers of a screen get an email draft, and with what."""
import json

from forensic_metascience_ai_toolkit import draft_batch as B


def _paper(root, name, cat, artefact=False, drafts=()):
    d = root / name
    d.mkdir(parents=True)
    (d / "metadata.json").write_text("{}")
    verdict = "plot_jitter" if artefact else {"A": "disclosed_use", "B": "borderline", "C": "finding"}[cat]
    (d / "rng_triage.md").write_text(f"# Triage\n\nVerdict: {verdict}\nDecision: repo\n\n")
    for i, sent in enumerate(drafts):
        (d / "drafts").mkdir(exist_ok=True)
        (d / "drafts" / f"email-2026111{i}-000000.json").write_text(json.dumps({"sent": {"at": "x"} if sent else None}))
    return d


def test_top_level_is_finding_or_borderline_and_not_grouped(tmp_path):
    _paper(tmp_path, "b", "B")
    _paper(tmp_path, "c", "C")
    _paper(tmp_path, "a", "A")
    _paper(tmp_path, "c_art", "C", artefact=True)
    _paper(tmp_path / "likely_innocent", "grouped", "C")
    assert [d.name for d in B.top_level(tmp_path)] == ["b", "c"]


def test_skips_sent_and_with_new_only_any_existing_draft(tmp_path, monkeypatch):
    monkeypatch.setattr(B, "emailed", lambda d: "2026-11-20" if d.name == "mailed" else "")
    assert B.skip_reason(_paper(tmp_path, "sent", "C", drafts=[True]), False) == "an email draft is already marked sent"
    assert "already emailed (2026-11-20)" in B.skip_reason(_paper(tmp_path, "mailed", "C"), False)
    old = _paper(tmp_path, "old", "C", drafts=[False])
    assert B.skip_reason(old, False) == ""
    assert B.skip_reason(old, True) == "already has an email draft"


def test_footer_parts_matches_the_webapp():
    f = B.footer_parts("Founder, [The Observatory](https://example.org)\n")
    assert f == {"plain": ["Founder, The Observatory"],
                 "html": ['Founder, <a href="https://example.org">The Observatory</a>']}


def test_sender_from_settings_and_profile(tmp_path, monkeypatch):
    s = tmp_path / "settings.json"
    s.write_text(json.dumps({"reviewers": [{"name": "Remy", "role": "reviewer", "email": "r@x"},
                                           {"name": "Dan Elton", "role": "admin", "email": "D@x"}]}))
    (tmp_path / "profiles.json").write_text(json.dumps({"d@x": {"email_footer": "Director", "draft_model": "opus"}}))
    monkeypatch.setenv("METASCIENCE_SETTINGS_FILE", str(s))
    who = B.sender()
    assert who["name"] == "Dan Elton" and who["model"] == "opus" and who["footer"]["plain"] == ["Director"]
    assert B.sender("Remy")["model"] == "sonnet", "no profile: the webapp's default"


def test_batch_drafts_use_the_cli_by_default_and_api_only_on_request(tmp_path, monkeypatch):
    seen = []

    class P:
        stdout, stderr = '{"ok": false, "error": "x"}', ""
    monkeypatch.setattr(B.subprocess, "run", lambda argv, **k: seen.append(argv) or P())
    d = _paper(tmp_path, "c", "C")
    who = {"name": "Dan", "footer": {"plain": [], "html": []}}
    B.draft_one(d, tmp_path, who, "sonnet", "python", 5)
    B.draft_one(d, tmp_path, who, "sonnet", "python", 5, "api")
    default, api = [a for a in seen if "forensic_metascience_ai_toolkit.drafts" in a]
    assert "--api-only" not in default and default[default.index("--backend") + 1] == "cli"
    assert "--api-only" in api


def test_draft_one_cli_backend_uses_the_cli_only(tmp_path, monkeypatch):
    import forensic_metascience_ai_toolkit.draft_batch as B
    seen = []

    class P:
        stdout, stderr = '{"ok": false, "error": "x"}', ""
    monkeypatch.setattr(B.subprocess, "run", lambda argv, **k: seen.append(argv) or P())
    d = _paper(tmp_path, "c", "C")
    B.draft_one(d, tmp_path, {"name": "Dan", "footer": {"plain": [], "html": []}}, "opus", "python", 5, "cli")
    argv = [a for a in seen if "forensic_metascience_ai_toolkit.drafts" in a][0]
    assert "--api-only" not in argv and argv[argv.index("--backend") + 1] == "cli"
    assert argv[argv.index("--model") + 1] == "opus"


def test_verdict_reads_the_triage_notes_line(tmp_path):
    from forensic_metascience_ai_toolkit.draft_batch import artefact_type, top_level, verdict
    d = tmp_path / "paper"; d.mkdir(); (d / "metadata.json").write_text("{}")
    assert verdict(d) is None and artefact_type(d) is None
    (d / "rng_triage.md").write_text("# Triage: x\n\nVerdict: loose_fit\nDecision: not reproducible\n")
    assert verdict(d) == "loose_fit" and artefact_type(d) == "loose_fit" and top_level(tmp_path) == []
    (d / "rng_triage.md").write_text("- **Verdict:** `plot_jitter`\n")
    assert artefact_type(d) == "plot_jitter"
    for v in ("finding", "borderline"):
        (d / "rng_triage.md").write_text(f"# Triage: x\n\nVerdict: {v}\nDecision: repo\n")
        assert verdict(d) == v and artefact_type(d) is None and top_level(tmp_path) == [d]
    (d / "rng_triage.md").write_text("Category: C\nArtefact type: none\n")       # the old format is not read
    assert verdict(d) is None and top_level(tmp_path) == []
