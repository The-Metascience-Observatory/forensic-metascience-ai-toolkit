"""Copy/paste detector groups as issues on the paper review page.

Every group a copy/paste run recorded for the paper becomes one issue in the
paper's issue list (all of a paper's groups on one page). Each issue carries
the spreadsheet artefact the source pane opens: the run's preserved input file
(`__runs/<run>/<artifact>`), the sheet, and the cells to highlight with a
role -- `a` the first copy, `b` the second, `edit` a pair that differs by an
edited digit, `v` a recurring value. Group cell lists in result.json are
capped (`max_group_cells`), so runs and blocks are expanded from their
recorded extents (`start_*` + `length`, `range_*`) instead.

An optional `copy_review.json` in the paper folder holds a language-model
review of the groups (claude CLI, Sonnet). It is shown as the page headline
and per-issue text, labelled as that model's reading. It never changes the
detector evidence, and an issue without a review says so.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

#: Highlighted cells per issue; a group past this is shown in part.
MAX_CELLS = 3000
REVIEW_FILE = "copy_review.json"

_RANK = {"concerning": 0, "unclear": 1, "benign": 2}
_KIND_LABEL = {
    "row_pair": "Rows sharing values",
    "column_sequence": "Repeated run of values",
    "aligned_block": "Block repeated at a fixed offset",
    "repeated_value": "Recurring high-precision value",
}
_A1 = re.compile(r"^\$?([A-Za-z]{1,3})\$?(\d+)$")


def col_index(letters: str) -> int:
    n = 0
    for ch in letters.upper():
        n = n * 26 + ord(ch) - 64
    return n - 1


def col_letter(i: int) -> str:
    s, i = "", i + 1
    while i:
        i, r = divmod(i - 1, 26)
        s = chr(65 + r) + s
    return s


def parse_range(text):
    """`"A2:C9"` -> (row0, col0, row1, col1), 1-based rows, 0-based columns."""
    parts = str(text or "").split(":")
    if len(parts) not in (1, 2):
        return None
    ends = [_A1.match(p.strip()) for p in parts]
    if not all(ends):
        return None
    (c0, r0), (c1, r1) = [(col_index(m.group(1)), int(m.group(2))) for m in (ends[0], ends[-1])]
    return min(r0, r1), min(c0, c1), max(r0, r1), max(c0, c1)


def _cell(ref, role):
    return {"file": ref.get("file"), "sheet": ref.get("sheet"), "row": ref.get("row"),
            "col": ref.get("col"), "role": role}


def group_cells(g: dict) -> list[dict]:
    """Cells to highlight for one detector group, with roles, at full extent."""
    kind = g.get("kind")
    out: list[dict] = []
    if kind == "column_sequence" and g.get("start_a") and g.get("start_b"):
        n = int(g.get("length") or len(g.get("cells_a") or []))
        for start, role in ((g["start_a"], "a"), (g["start_b"], "b")):
            for k in range(n):
                out.append({**_cell(start, role), "row": start["row"] + k})
    elif kind == "aligned_block" and parse_range(g.get("range_a")) and parse_range(g.get("range_b")):
        ref = (g.get("cells_a") or g.get("cells_b") or [{}])[0]
        edits = set()
        for p in g.get("pairs") or []:
            if p.get("match") not in (None, "identical"):
                m = _A1.match(str(p.get("b") or ""))
                if m:
                    edits.add((int(m.group(2)), col_index(m.group(1))))
        for rng, role, key in ((g["range_a"], "a", "cells_a"), (g["range_b"], "b", "cells_b")):
            r0, c0, r1, c1 = parse_range(rng)
            base = (g.get(key) or [ref])[0]
            for r in range(r0, r1 + 1):
                for c in range(c0, c1 + 1):
                    out.append({**_cell(base, "edit" if role == "b" and (r, c) in edits else role),
                                "row": r, "col": c})
    elif kind == "row_pair":
        cells = g.get("cells") or []
        first = min((c.get("row") for c in cells if isinstance(c.get("row"), int)), default=None)
        out = [_cell(c, "a" if c.get("row") == first else "b") for c in cells]
    else:
        refs = (g.get("cells") or []) + (g.get("cells_a") or []) + (g.get("cells_b") or [])
        out = [_cell(c, "v" if kind == "repeated_value" else "a") for c in refs]
    return [c for c in out if isinstance(c.get("row"), int) and isinstance(c.get("col"), int)]


def rectangles(cells: list[dict]) -> list[dict]:
    """Cells as rectangles: `{sheet, row, col, row_end, col_end, role}`.

    The source pane sends highlights in a GET query string; a 184-row run as
    single cells overflowed the request header limit (431). Rows' consecutive
    columns merge first, then identical column spans in consecutive rows.
    """
    rows: dict[tuple, set] = {}
    for c in cells:
        rows.setdefault((c.get("sheet"), c["role"], c["row"]), set()).add(c["col"])
    spans: dict[tuple, list[int]] = {}
    for (sheet, role, row), cols in rows.items():
        cols = sorted(cols)
        start = prev = cols[0]
        for col in cols[1:] + [None]:
            if col is not None and col == prev + 1:
                prev = col
                continue
            spans.setdefault((sheet, role, start, prev), []).append(row)
            if col is not None:
                start = prev = col
    out = []
    for (sheet, role, c0, c1), rs in spans.items():
        rs = sorted(set(rs))
        top = last = rs[0]
        for r in rs[1:] + [None]:
            if r is not None and r == last + 1:
                last = r
                continue
            out.append({"sheet": sheet, "row": top, "col": c0, "row_end": last, "col_end": c1, "role": role})
            if r is not None:
                top = last = r
    return sorted(out, key=lambda h: (h["row"], h["col"]))


def expand(highlights: list[dict], limit: int = MAX_CELLS * 2) -> list[dict]:
    """Rectangles back to single cells, at most `limit`."""
    out = []
    for h in highlights:
        r0, c0 = h.get("row"), h.get("col")
        if not isinstance(r0, int) or not isinstance(c0, int):
            continue
        r1 = h.get("row_end") if isinstance(h.get("row_end"), int) else r0
        c1 = h.get("col_end") if isinstance(h.get("col_end"), int) else c0
        for r in range(r0, max(r0, r1) + 1):
            for c in range(c0, max(c0, c1) + 1):
                out.append({"sheet": h.get("sheet"), "row": r, "col": c, "role": h.get("role")})
                if len(out) >= limit:
                    return out
    return out


def _span(cells):
    rows = [c["row"] for c in cells]
    cols = sorted({c["col"] for c in cells})
    if not rows:
        return ""
    a = f"{col_letter(cols[0])}{min(rows)}"
    b = f"{col_letter(cols[-1])}{max(rows)}"
    return a if a == b else f"{a}:{b}"


def title(g: dict, cells: list[dict]) -> str:
    kind = g.get("kind")
    label = _KIND_LABEL.get(kind, str(kind or "copy/paste").replace("_", " "))
    by_role: dict[str, list] = {}
    for c in cells:
        by_role.setdefault("b" if c["role"] in ("b", "edit") else c["role"], []).append(c)
    sheet = lambda cs: cs[0].get("sheet") if cs else ""
    if kind == "repeated_value":
        cols = ", ".join(dict.fromkeys(str(x) for x in (g.get("columns") or [])[:3]))
        n = g.get("occurrences_in_file") or len(cells)
        return f"{label}: {g.get('value')!r} × {n}" + (f" ({cols})" if cols else "")
    a, b = by_role.get("a", []), by_role.get("b", [])
    if a and b:
        where_b = _span(b) if sheet(a) == sheet(b) else f"{sheet(b)}!{_span(b)}"
        extra = ""
        if kind == "aligned_block":
            edited = sum(c["role"] == "edit" for c in cells)
            extra = f" · {g.get('n_identical', 0)} identical" + (
                f", {edited} differ by an edited digit" if edited else "")
        elif kind == "column_sequence":
            extra = f" · {g.get('length')} values"
        elif kind == "row_pair":
            extra = f" · {len(a)} shared values"
        return f"{label}: {sheet(a)}!{_span(a)} ↔ {where_b}{extra}"
    return f"{label}: {sheet(cells)}!{_span(cells)}" if cells else label


#: Rows a copy/paste evidence grid may hold (matched rows, their neighbours
#: and the header row); a 400-row block and its copy fit.
GRID_ROWS = 2500
GRID_COLS = 120


def role_grid(path, sheet, highlights):
    """The detector's evidence grid with each highlight's role (`k`).

    Rows are the matched rows, one neighbour either side and the header row,
    each with its original row number (`row_numbers`); the client marks the
    skipped stretches. None when the detector package is not installed (the
    caller falls back to the plain first-rows grid).
    """
    from ..copypaste_plugin import available, load
    from ..finding_files import _check_xlsx_archive

    if not available():
        return None
    path = Path(path)
    if path.suffix.lower() in (".xlsx", ".xlsm"):
        try:
            _check_xlsx_archive(path)
        except Exception as exc:  # noqa: BLE001 - shown in the pane, never raised
            return {"error": f"{type(exc).__name__}: {exc}", "sheets": [], "rows": []}
    cells = expand([h for h in highlights if isinstance(h, dict)])
    grid = load("review_grid").evidence_grid(path, sheet, cells, max_rows=GRID_ROWS, max_columns=GRID_COLS)
    if grid.get("error"):
        return grid
    active = grid.get("sheet")
    roles = {}
    for h in cells:
        if path.suffix.lower() in (".xlsx", ".xlsm") and h.get("sheet") and h["sheet"] != active:
            continue
        key = (h.get("row"), h.get("col"))
        # A cell in two roles (a run overlapping its own copy) shows as the copy.
        if roles.get(key) not in ("b", "edit"):
            roles[key] = h.get("role") or "a"
    rows, cols = grid.get("row_numbers") or [], [col_index(x) for x in grid.get("column_labels") or []]
    for m in grid.get("highlights") or []:
        try:
            m["k"] = roles.get((rows[m["r"]], cols[m["c"]]), "a")
        except (IndexError, KeyError, TypeError):
            m["k"] = "a"
    grid["preview_note"] = (
        f"Matched rows with one row of context either side; row numbers are the sheet's own. "
        f"{len(grid.get('highlights') or [])} of {len(roles)} matched cells shown. "
        "Yellow: first copy · orange: second copy · blue: second copy with an edited digit.")
    return grid


def load_review(paper_dir) -> dict | None:
    """The paper folder's model review, or None. A malformed file is ignored."""
    try:
        doc = json.loads((Path(paper_dir) / REVIEW_FILE).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    review = doc.get("review") if isinstance(doc, dict) else None
    return doc if isinstance(review, dict) and review.get("paper_verdict") else None


def headline(doc: dict | None) -> dict:
    if not doc:
        return {}
    r = doc["review"]
    who = doc.get("reviewer_label") or "Sonnet review (claude CLI)"
    verdict = str(r.get("paper_verdict", "")).replace("_", " ")
    text = f"{who}: {verdict}, {r.get('confidence', '?')} confidence. {r.get('summary', '')}"
    if str(r.get("benign_explanation") or "").strip():
        text += f" Innocent explanation: {r['benign_explanation'].strip()}"
    if r.get("what_to_check_next"):
        text += f" Check next: {r['what_to_check_next']}"
    return {"statement": text.strip(), "source": "copy_review"}


def issues_for(raw_items, run_uid: str, judgments, review: dict | None) -> list[dict]:
    """Issues for one copy/paste run's groups owned by one paper."""
    per_group = {}
    if review:
        for g in review["review"].get("groups") or []:
            per_group[str(g.get("id"))] = g
    out, keys, groups = [], [], []
    for raw in raw_items:
        record = raw.get("record") or {}
        g = record.get("group") or {}
        cells = group_cells(g)
        partial = len(cells) > MAX_CELLS
        cells = cells[:MAX_CELLS]
        refs = {f["name"]: f["path"] for f in record.get("input_files") or [] if f.get("path")}
        artefacts = []
        for (fname, sheet) in dict.fromkeys((c.get("file"), c.get("sheet")) for c in cells):
            rel = refs.get(fname)
            suffix = Path(str(fname or "")).suffix.lower().lstrip(".")
            artefacts.append({
                "kind": "xlsx" if suffix in ("xlsx", "xlsm") else suffix or "xlsx",
                "found": bool(rel), "relpath": rel, "basename": Path(str(fname or "")).name,
                "sheet": sheet, "missing_reason": None if rel else "source file not preserved with the run",
                "cells": rectangles([c for c in cells if c.get("file") == fname]),
            })
        verdict = per_group.get(str(g.get("id")))
        if verdict:
            plain = f"Sonnet: {verdict.get('verdict')}. {verdict.get('reason', '')}"
            rank = _RANK.get(verdict.get("verdict"), 1)
        else:
            plain = ("Not judged by the Sonnet review (it read the 12 highest-scoring groups)."
                     if review else "")
            rank = 3
        if partial:
            plain += f" Only the first {MAX_CELLS} cells are highlighted."
        detector = str(g.get("severity") or "").replace("_", " ")
        if detector:
            plain += f" Detector: {detector}, score {g.get('adjusted_score')}."
        out.append(dict(
            id=raw["item_uid"], kind="numeric", source_id=g.get("id") or raw["item_uid"], run=run_uid,
            title=title(g, cells), plain=plain.strip(), producer="copy_paste", tool="copy_paste",
            # The pill: the model's call, never the detector's label mapped
            # onto the 1-7 error scale (the client reads `highly_suspicious`
            # as a legacy grade). The detector's severity is in `plain`.
            tool_source="component",
            severity=f"sonnet: {verdict.get('verdict')}" if verdict else ("not judged" if review else None),
            severity_9=None, detector_severity=g.get("severity"), passages=[],
            artefacts=artefacts, extras={"score": g.get("adjusted_score"), "detector_kind": g.get("kind"),
                                         "model_verdict": verdict.get("verdict") if verdict else None},
            reviews=judgments(run_uid, raw["item_uid"]), detail_loaded=True,
            sort_rank=(rank, -(g.get("adjusted_score") or 0)),
        ))
        keys.append(frozenset((c.get("file"), c.get("sheet"), c.get("row"), c.get("col")) for c in cells))
        groups.append(g)
    return fold_contained(out, keys, groups)


_TIER = {"highly_suspicious": 0, "suspicious": 1, "indeterminate": 2, "consistent": 3}
_KIND_WORDS = {"row_pair": "row pair", "column_sequence": "column run", "aligned_block": "block",
               "repeated_value": "repeated value"}


def _plural(n, word):
    return f"{n} {word}{'' if n == 1 else 's'}"


def _kinds_text(counts):
    return ", ".join(_plural(n, _KIND_WORDS.get(k, k)) for k, n in sorted(counts.items(), key=lambda kv: -kv[1]))


def fold_contained(issues, keys, groups):
    """Hide findings whose cells all lie inside another shown finding that the
    detector rates at least as severe; the container says what it covers.

    Runs from detector 0.4.0 on are already folded (their containers carry
    `contains_by_kind`); older imported runs are folded here for display only.
    A finding someone has already reviewed is never hidden.
    """
    order = sorted(range(len(issues)), key=lambda i: (-len(keys[i]), _TIER.get(groups[i].get("severity"), 9),
                                                      -(groups[i].get("adjusted_score") or 0)))
    kept, folded = [], {}
    for i in order:
        reviewed = issues[i].get("reviews") or {}
        if keys[i] and not (reviewed.get("decision") or reviewed.get("history")):
            tier = _TIER.get(groups[i].get("severity"), 9)
            host = next((j for j in kept if _TIER.get(groups[j].get("severity"), 9) <= tier
                         and keys[i] <= keys[j]), None)
            if host is not None:
                folded.setdefault(host, []).append(i)
                continue
        kept.append(i)
    for j in kept:
        g, issue = groups[j], issues[j]
        counts = dict(g.get("contains_by_kind") or {})
        verdicts = {}
        for i in folded.get(j, []):
            counts[groups[i].get("kind")] = counts.get(groups[i].get("kind"), 0) + 1
            v = (issues[i].get("extras") or {}).get("model_verdict")
            if v:
                verdicts[v] = verdicts.get(v, 0) + 1
        if counts:
            n = sum(counts.values())
            text = f" Covers {_plural(n, 'smaller finding')} lying wholly inside it ({_kinds_text(counts)}), not listed separately"
            if verdicts:
                text += "; Sonnet on those: " + ", ".join(f"{k} {v}" for k, v in sorted(verdicts.items()))
            issue["plain"] = (issue["plain"] + text + ".").strip()
            issue["extras"] = {**issue["extras"], "contains": [issues[i]["source_id"] for i in folded.get(j, [])],
                               "contains_by_kind": counts}
    return [issues[j] for j in sorted(kept)]
