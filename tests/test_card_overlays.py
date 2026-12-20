"""The card's figure overlays (Dan, 2026-12-19): the repository's committed overlays, the drafter's choice."""
import json
import subprocess
from pathlib import Path

from forensic_metascience_ai_toolkit import card_revise as C
from forensic_metascience_ai_toolkit import drafts as D

PNG = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082")

README = """# Repo

## Figure overlays

![Figure 2: 40 of 40 points reproduced](overlays/figure_2_overlay.png)

Figure 2 of Doe et al. 2024 (CC BY 4.0), with markers added.

![Figure 3: 10 of 50 points reproduced](overlays/figure_3_overlay.png)

Figure 3 of Doe et al. 2024 (CC BY-NC-ND 4.0), with markers added.

![Figure 4 replotted from data.csv](overlays/figure_4_overlay.png)

Figure 4 of Doe et al. 2024 (CC BY-NC-ND 4.0), replotted from the file.

## Next
"""


def _paper(tmp_path: Path, committed=("figure_2_overlay.png", "figure_3_overlay.png", "figure_4_overlay.png", "figure_5_overlay.png")) -> Path:
    paper = tmp_path / "10.1--x"
    repo = paper / "Repo-x"
    (repo / "overlays").mkdir(parents=True)
    (repo / "README.md").write_text(README)
    for n in ("figure_2_overlay.png", "figure_3_overlay.png", "figure_4_overlay.png", "figure_5_overlay.png", "uncommitted.png"):
        (repo / "overlays" / n).write_bytes(PNG)
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run(["git", "-C", str(repo), "add", "README.md"] + [f"overlays/{n}" for n in committed], check=True)
    return paper


def test_repo_overlays_lists_committed_ones_with_readme_captions_and_drops_nd_derivatives(tmp_path):
    got = D.repo_overlays(_paper(tmp_path))
    assert [o["file"] for o in got] == ["overlays/figure_2_overlay.png", "overlays/figure_4_overlay.png",
                                        "overlays/figure_5_overlay.png"]
    assert got[0]["alt"] == "Figure 2: 40 of 40 points reproduced"
    assert got[0]["credit"] == "Figure 2 of Doe et al. 2024 (CC BY 4.0), with markers added."
    assert {k: v for k, v in got[2].items() if k != "path"} == {"file": "overlays/figure_5_overlay.png", "alt": "", "credit": "", "context": ""}
    assert got[2]["path"].endswith("Repo-x/overlays/figure_5_overlay.png")
    assert got[0]["context"] == "## Figure overlays"


def test_no_repository_no_overlays(tmp_path):
    (tmp_path / "p").mkdir()
    assert D.repo_overlays(tmp_path / "p") == []


def test_pick_card_images_keeps_listed_names_in_order_and_at_least_one():
    ov = [{"file": f"overlays/f{i}.png", "alt": "", "credit": ""} for i in range(5)]
    assert [o["file"] for o in D.pick_card_images(["f3.png", "overlays/f1.png", "nope.png"], ov)] == \
        ["overlays/f3.png", "overlays/f1.png"]
    assert D.pick_card_images([], ov) == ov[:1]
    assert len(D.pick_card_images([o["file"] for o in ov], ov)) == 2
    assert D.pick_card_images(["x"], []) == []


def test_prompt_lists_the_overlays():
    p = D.draft_prompt("email", {"title": "T"}, [], [], "Dan", None, "note", "readme", "",
                       overlays=[{"file": "overlays/figure_2_overlay.png", "alt": "Figure 2: 40 of 40"}])
    assert "FIGURE OVERLAYS" in p and "- overlays/figure_2_overlay.png: Figure 2: 40 of 40" in p
    assert "README just before it: 9 of 9 bars" in D.draft_prompt("email", {}, [], [], "", None, "", "", "",
        overlays=[{"file": "overlays/a.png", "alt": "A", "context": "9 of 9 bars"}])
    assert "FIGURE OVERLAYS" not in D.draft_prompt("email", {"title": "T"}, [], [], "Dan", None, "n", "r", "")


def test_revise_overlays_only_keeps_the_text_and_writes_a_card_file(tmp_path):
    paper = _paper(tmp_path)
    (paper / "drafts").mkdir()
    (paper / "drafts" / "email-20261210-120000.json").write_text(json.dumps(
        {"kind": "email", "one_line": "Values match", "finding_md": "Text.", "model": "opus"}))
    r = C.revise(paper, overlays_only=True)
    card = json.loads((paper / "drafts" / r["card"]).read_text())
    assert card["kind"] == "card" and card["finding_md"] == "Text." and card["one_line"] == "Values match"
    assert [c["file"] for c in card["card_images"]] == ["overlays/figure_2_overlay.png"]
    assert card["from_draft"] == "email-20261210-120000.json"


def test_revise_uses_the_models_text_and_choice(tmp_path):
    paper = _paper(tmp_path)
    (paper / "drafts").mkdir()
    (paper / "drafts" / "email-20261210-120000.json").write_text(json.dumps(
        {"kind": "email", "one_line": "Values match", "finding_md": "Text.", "model": "opus"}))
    seen = {}

    def cli(argv, prompt="", timeout=0, **kw):
        seen["prompt"] = prompt
        return {"finding_md": "Finding: Values match\n\nText. They are the dots of Fig. 4.\n\n[[image 1]]\n\n[[image 3]]",
                "card_images": [{"file": "overlays/figure_4_overlay.png", "legend": "Top: published. Bottom: red rings reproduced."}],
                "changes": "added the figure"}, None

    D_run = D._run_model
    try:
        D._run_model = lambda *a, **k: (cli(None, a[0]), None, "test")[0][:1] + (None, "test")
        r = C.revise(paper)
    finally:
        D._run_model = D_run
    card = json.loads((paper / "drafts" / r["card"]).read_text())
    assert card["finding_md"] == "Text. They are the dots of Fig. 4.\n\n[[image 1]]"
    assert card["card_images"][0]["legend"] == "Top: published. Bottom: red rings reproduced."
    assert [c["file"] for c in card["card_images"]] == ["overlays/figure_4_overlay.png"]
    assert "CURRENT CARD" in seen["prompt"] and "overlays/figure_2_overlay.png" in seen["prompt"]


def test_no_overlays_no_card(tmp_path):
    paper = _paper(tmp_path, committed=())
    (paper / "drafts").mkdir()
    (paper / "drafts" / "email-20261210-120000.json").write_text(json.dumps({"one_line": "x", "finding_md": "y"}))
    assert "skipped" in C.revise(paper, overlays_only=True)


def test_strip_headline():
    assert C.strip_headline("**Finding:** x\n\nBody.") == "Body."
    assert C.strip_headline("Body.\nFinding: later") == "Body.\nFinding: later"


def test_image_markers_kept_in_range_once_and_not_in_code():
    t = "A\n[[image 1]]\n```python\n[[image 2]]\n```\n[[image 1]]\n[[image 2]]\n[[image 5]]"
    assert C.image_markers(t, 2) == "A\n[[image 1]]\n```python\n[[image 2]]\n```\n[[image 2]]"


def test_pick_card_images_takes_objects_with_legends():
    ov = [{"file": "overlays/a.png"}, {"file": "overlays/b.png"}]
    got = D.pick_card_images([{"file": "b.png", "legend": " Top:  as published. "}], ov)
    assert got == [{"file": "overlays/b.png", "legend": "Top: as published."}]
