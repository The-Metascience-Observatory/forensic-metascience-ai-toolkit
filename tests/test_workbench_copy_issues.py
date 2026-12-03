"""Copy/paste groups as paper-page issues (workbench/copy_issues.py)."""

import json

import openpyxl
import pytest

from forensic_metascience_ai_toolkit.workbench import copy_issues as ci


def _ref(row, col, sheet="S", file="f.xlsx", value=1.5):
    return {"file": file, "sheet": sheet, "row": row, "col": col, "value": value}


def test_parse_range_and_letters():
    assert ci.parse_range("A2:C9") == (2, 0, 9, 2)
    assert ci.parse_range("$J$2") == (2, 9, 2, 9)
    assert ci.parse_range("bad") is None
    assert ci.col_letter(ci.col_index("AB")) == "AB"


def test_column_sequence_expands_past_the_capped_cell_list():
    g = {"kind": "column_sequence", "length": 184, "start_a": _ref(1115, 2), "start_b": _ref(1299, 2),
         "cells_a": [_ref(1115 + k, 2) for k in range(100)], "cells_b": [_ref(1299 + k, 2) for k in range(100)]}
    cells = ci.group_cells(g)
    assert sum(c["role"] == "a" for c in cells) == 184
    assert max(c["row"] for c in cells if c["role"] == "b") == 1482
    assert "C1115:C1298 ↔ C1299:C1482" in ci.title(g, cells)


def test_aligned_block_marks_edited_pairs():
    g = {"kind": "aligned_block", "range_a": "B2:B4", "range_b": "E2:E4", "n_identical": 2, "n_digit_edit": 1,
         "cells_a": [_ref(2, 1)], "cells_b": [_ref(2, 4)],
         "pairs": [{"a": "B3", "b": "E3", "match": "digit_edit"}, {"a": "B2", "b": "E2", "match": "identical"}]}
    roles = {(c["row"], c["col"]): c["role"] for c in ci.group_cells(g)}
    assert roles[(3, 4)] == "edit" and roles[(2, 4)] == "b" and roles[(2, 1)] == "a"


def test_row_pair_roles_by_row():
    g = {"kind": "row_pair", "cells": [_ref(16, 1), _ref(22, 1), _ref(16, 2), _ref(22, 2)]}
    assert {(c["row"], c["role"]) for c in ci.group_cells(g)} == {(16, "a"), (22, "b")}


def test_issues_carry_artefact_review_text_and_order(tmp_path):
    groups = [
        {"id": "CP-1", "kind": "repeated_value", "value": 2.5, "occurrences_in_file": 3, "adjusted_score": 50,
         "severity": "suspicious", "cells": [_ref(5, 1), _ref(9, 1)]},
        {"id": "CP-2", "kind": "row_pair", "adjusted_score": 10, "severity": "highly_suspicious",
         "cells": [_ref(16, 1), _ref(22, 1)]},
    ]
    raws = [{"item_uid": f"copy:p:{g['id']}", "record": {"group": g, "input_files": [
        {"name": "f.xlsx", "path": "__runs/cp_x/source-0"}]}} for g in groups]
    (tmp_path / ci.REVIEW_FILE).write_text(json.dumps({"review": {
        "paper_verdict": "worth_investigating", "confidence": "high", "summary": "Rows repeat.",
        "what_to_check_next": "Raw data.",
        "groups": [{"id": "CP-1", "verdict": "benign", "reason": "A cap."},
                   {"id": "CP-2", "verdict": "concerning", "reason": "Different patients."}]}}))
    review = ci.load_review(tmp_path)
    issues = ci.issues_for(raws, "cp_x", lambda run, item: {"decision": None, "history": []}, review)
    issues.sort(key=lambda i: i["sort_rank"])
    assert [i["source_id"] for i in issues] == ["CP-2", "CP-1"]  # concerning first, despite score
    art = issues[0]["artefacts"][0]
    assert art["relpath"] == "__runs/cp_x/source-0" and art["sheet"] == "S" and art["found"]
    assert {c["role"] for c in art["cells"]} == {"a", "b"}
    assert issues[0]["plain"].startswith("Sonnet: concerning.")
    assert "worth investigating, high confidence" in ci.headline(review)["statement"]


def test_rectangles_round_trip_and_stay_small():
    run = [{"sheet": "S", "row": r, "col": 2, "role": "a"} for r in range(1115, 1299)]
    pair = [{"sheet": "S", "row": 16, "col": c, "role": "b"} for c in (1, 2, 3, 7)]
    rects = ci.rectangles(run + pair)
    assert len(rects) == 3  # one 184-row run, two column spans of the row
    key = lambda h: (h["sheet"], h["row"], h["col"], h["role"])
    assert sorted(map(key, ci.expand(rects))) == sorted(map(key, run + pair))


def test_missing_or_malformed_review_is_ignored(tmp_path):
    assert ci.load_review(tmp_path) is None
    (tmp_path / ci.REVIEW_FILE).write_text("{not json")
    assert ci.load_review(tmp_path) is None
    assert ci.headline(None) == {}


def test_role_grid_windows_rows_and_names_roles(tmp_path):
    pytest.importorskip("copy_paste_detector")
    from forensic_metascience_ai_toolkit.copypaste_plugin import available
    if not available():
        pytest.skip("copy-paste detector not installed")
    book = openpyxl.Workbook()
    ws = book.active
    ws.title = "S"
    for r in range(1, 1300):
        ws.append([r, r * 1.5])
    path = tmp_path / "f.xlsx"
    book.save(path)
    hl = [{"sheet": "S", "row": r, "col": 1, "role": "a"} for r in range(1100, 1103)] + \
         [{"sheet": "S", "row": r, "col": 1, "role": "b"} for r in range(1200, 1203)]
    grid = ci.role_grid(path, "S", hl)
    assert grid["row_numbers"][0] == 1 and 1100 in grid["row_numbers"] and 1202 in grid["row_numbers"]
    assert len(grid["row_numbers"]) < 20  # a window, not the first rows of the sheet
    kinds = sorted(m["k"] for m in grid["highlights"])
    assert kinds == ["a"] * 3 + ["b"] * 3

def test_headline_shows_the_innocent_explanation_when_given():
    doc = {"review": {"paper_verdict": "false_positive", "confidence": "high", "summary": "Two exports.",
                      "benign_explanation": "Table S2 is a subset of Table S1.",
                      "what_to_check_next": "Nothing.", "groups": []}}
    text = ci.headline(doc)["statement"]
    assert "Innocent explanation: Table S2 is a subset of Table S1." in text
    assert text.index("Innocent explanation") < text.index("Check next")
    doc["review"]["benign_explanation"] = "  "
    assert "Innocent explanation" not in ci.headline(doc)["statement"]


def _raws(groups):
    return [{"item_uid": f"copy:p:{g['id']}", "record": {"group": g, "input_files": [
        {"name": "f.xlsx", "path": "__runs/cp_x/source-0"}]}} for g in groups]


def test_findings_inside_a_block_are_folded_into_it():
    # PMC9744163.1: a 4-row block with its own row pairs listed again below it.
    block = {"id": "CP-B", "kind": "aligned_block", "range_a": "B17:J20", "range_b": "B24:J27",
             "severity": "highly_suspicious", "adjusted_score": 34.1,
             "cells_a": [_ref(17, 1)], "cells_b": [_ref(24, 1)]}
    pair = {"id": "CP-P", "kind": "row_pair", "severity": "highly_suspicious", "adjusted_score": 7.0,
            "cells": [_ref(r, c) for r in (17, 24) for c in range(1, 9)]}
    other = {"id": "CP-O", "kind": "row_pair", "severity": "suspicious", "adjusted_score": 4.7,
             "cells": [_ref(r, c) for r in (3, 40) for c in range(1, 4)]}
    review = {"review": {"paper_verdict": "worth_investigating", "confidence": "high", "summary": "",
                         "groups": [{"id": "CP-P", "verdict": "concerning", "reason": "same rows"}]}}
    none = lambda run, item: {"decision": None, "history": []}  # noqa: E731
    issues = ci.issues_for(_raws([pair, block, other]), "cp_x", none, review)
    assert [i["source_id"] for i in issues] == ["CP-B", "CP-O"]
    assert "Covers 1 smaller finding" in issues[0]["plain"] and "concerning 1" in issues[0]["plain"]
    assert issues[0]["extras"]["contains"] == ["CP-P"]
    reviewed = lambda run, item: {"decision": "retain" if item.endswith("CP-P") else None, "history": []}  # noqa: E731
    assert "CP-P" in [i["source_id"] for i in ci.issues_for(_raws([pair, block]), "cp_x", reviewed, review)]
    block["severity"] = "suspicious"  # never fold a more severe finding into a milder one
    assert len(ci.issues_for(_raws([pair, block]), "cp_x", none, review)) == 2
