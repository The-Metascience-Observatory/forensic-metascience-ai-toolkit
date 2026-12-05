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


def digits_differing(a, b) -> int:
    """How many digit positions differ between two numbers as written (2 when the
    lengths differ: a digit was added or dropped, counted with the swaps)."""
    sa, sb = str(a or ""), str(b or "")
    if len(sa) != len(sb):
        return 2
    return sum(x != y for x, y in zip(sa, sb))


def match_rows(g: dict) -> list[int] | None:
    """The rows of a row pair whose stored cell list was cut, when they all sit in one
    sheet of one file (so the sheet itself shows which of their values match); else None."""
    if g.get("kind") != "row_pair" or not (g.get("lists_truncated") or {}).get("cells"):
        return None
    refs = [r for r in g.get("rows") or [] if isinstance(r, dict) and isinstance(r.get("row"), int)]
    if len(refs) < 2 or len({(r.get("file"), r.get("sheet")) for r in refs}) != 1 or not g.get("cells"):
        return None
    return sorted({r["row"] for r in refs})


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
        # Both cells of a pair whose values differ in their digits: `edit` on the
        # copy, `edit_a` on the original it was edited from; `edit2` / `edit2_a`
        # when two or more digits differ (a swap such as 1.011322 -> 1.101322).
        edits = {"a": {}, "b": {}}
        for p in g.get("pairs") or []:
            if p.get("match") not in (None, "identical"):
                two = digits_differing(p.get("value_a"), p.get("value_b")) >= 2
                for side in ("a", "b"):
                    m = _A1.match(str(p.get(side) or ""))
                    if m:
                        edits[side][(int(m.group(2)), col_index(m.group(1)))] = two
        for rng, role, key in ((g["range_a"], "a", "cells_a"), (g["range_b"], "b", "cells_b")):
            r0, c0, r1, c1 = parse_range(rng)
            base = (g.get(key) or [ref])[0]
            for r in range(r0, r1 + 1):
                for c in range(c0, c1 + 1):
                    edit = edits[role].get((r, c))
                    kind = role if edit is None else ("edit2" if edit else "edit") + ("" if role == "b" else "_a")
                    out.append({**_cell(base, kind),
                                "row": r, "col": c})
    elif kind == "row_pair":
        cells = g.get("cells") or []
        rows = match_rows(g)
        if rows:
            # The stored cell list is cut (`lists_truncated`) and holds the first
            # row's cells only: give every row of the pair the same columns. The
            # whole-sheet view then finds every shared value itself (`row_match`).
            ref = cells[0]
            cols = sorted({c["col"] for c in cells if isinstance(c.get("col"), int)})
            out = [{**_cell(ref, "a" if r == rows[0] else "b"), "row": r, "col": c} for r in rows for c in cols]
        else:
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
        role = c["role"]
        side = "b" if role in ("b", "edit", "edit2") else "a" if role in ("a", "edit_a", "edit2_a") else role
        by_role.setdefault(side, []).append(c)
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
            edited = sum(c["role"] in ("edit", "edit2") for c in cells)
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

    A small sheet comes whole; otherwise rows are the matched rows, a few
    rows above and below each (so a block's title and header show) and the
    header row, each with its original row number (`row_numbers`); the client marks the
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
        if roles.get(key) not in ("b", "edit", "edit2"):
            roles[key] = h.get("role") or "a"
    rows, cols = grid.get("row_numbers") or [], [col_index(x) for x in grid.get("column_labels") or []]
    for m in grid.get("highlights") or []:
        try:
            m["k"] = roles.get((rows[m["r"]], cols[m["c"]]), "a")
        except (IndexError, KeyError, TypeError):
            m["k"] = "a"
    grid["preview_note"] = (
        ("Whole sheet" if grid.get("whole_sheet") else
         "Matched rows with the rows around them (titles and headers above)")
        + "; row numbers are the sheet's own. "
        f"{len(grid.get('highlights') or [])} of {len(roles)} matched cells shown. "
        "Light blue: first copy · darker blue: identical copy · orange: one digit differs · red: two or more digits differ.")
    return grid


#: The whole-sheet view's limits: rows, columns and cells sent to the browser
#: (the pane draws only the rows in view, so these bound the payload).
WHOLE_ROWS = 60000
WHOLE_COLS = 5000
WHOLE_CELLS = 2_000_000


def whole_grid(path, sheet, highlights):
    """The whole sheet, with every highlighted cell's role (`k`) and layer (`g`).

    `highlights` are rectangles as `issues_for` stores them, each with an
    optional integer `g` naming the issue (layer) it belongs to; the client
    colours each layer. A cell in several layers is listed once per layer.
    Rows are the sheet's own, from row 1, up to the limits above; past them
    `truncated` is set and the note says where the grid stops. Rows are
    ragged (trailing blank cells dropped); `column_labels` gives the width.
    """
    import csv

    from ..finding_files import _check_xlsx_archive

    path = Path(path)
    suffix = path.suffix.lower()
    book = None
    try:
        if suffix in (".xlsx", ".xlsm"):
            _check_xlsx_archive(path)
            import openpyxl

            book = openpyxl.load_workbook(path, read_only=True, data_only=True)
            names = list(book.sheetnames)
            active = sheet if sheet in names else names[0]
            iterator = book[active].iter_rows(values_only=True)
        elif suffix in (".csv", ".tsv"):
            names, active = [path.stem], path.stem
            book = path.open(encoding="utf-8-sig", newline="", errors="replace")
            iterator = csv.reader(book, delimiter="\t" if suffix == ".tsv" else ",")
        else:
            return {"error": f"cannot display {suffix or 'this file'} as a sheet",
                    "sheets": [], "rows": []}
        raw, width, truncated, cells = [], 0, False, 0
        for row in iterator:
            row = ["" if v is None else str(v) for v in row[:WHOLE_COLS]]
            used = len(row)
            while used and row[used - 1] == "":
                used -= 1
            row = row[:used]
            if len(raw) >= WHOLE_ROWS or cells + used > WHOLE_CELLS:
                truncated = True
                break
            raw.append(row)
            cells += used
            width = max(width, used)
        while raw and not raw[-1]:
            raw.pop()
    except Exception as exc:  # noqa: BLE001 - shown in the pane, never raised
        return {"error": f"{type(exc).__name__}: {exc}", "sheets": [], "rows": []}
    finally:
        if book is not None:
            book.close()

    marks, seen = [], set()
    by_layer: dict[int, list] = {}
    for h in highlights or []:
        if isinstance(h, dict):
            by_layer.setdefault(h.get("g") if isinstance(h.get("g"), int) else 0, []).append(h)
    for g, rects in by_layer.items():
        roles = {}
        # A cut row pair (`row_match`): every column where all its rows hold the same
        # non-empty value with a digit, read from the sheet itself.
        for h in rects:
            mrows = h.get("match_rows")
            if not isinstance(mrows, list) or len(mrows) < 2:
                continue
            if suffix in (".xlsx", ".xlsm") and h.get("sheet") and h["sheet"] != active:
                continue
            mrows = sorted({r for r in mrows if isinstance(r, int) and 1 <= r <= len(raw)})
            if len(mrows) < 2:
                continue
            first = raw[mrows[0] - 1]
            for c, v in enumerate(first):
                if v and any(ch.isdigit() for ch in v) and all(
                        c < len(raw[r - 1]) and raw[r - 1][c] == v for r in mrows[1:]):
                    for r in mrows:
                        roles[(r, c)] = "a" if r == mrows[0] else "b"
        for c in expand(rects, limit=MAX_CELLS * 4):
            if suffix in (".xlsx", ".xlsm") and c.get("sheet") and c["sheet"] != active:
                continue
            key = (c["row"], c["col"])
            if roles.get(key) not in ("b", "edit", "edit2"):
                roles[key] = c.get("role") or "a"
        for (r, c), k in roles.items():
            if 1 <= r <= len(raw) and 0 <= c < WHOLE_COLS and (r, c, g) not in seen:
                seen.add((r, c, g))
                marks.append({"r": r - 1, "c": c, "k": k, "g": g})
                width = max(width, c + 1)
    rows = raw  # ragged: trailing blanks are not sent; the client pads
    note = f"Whole sheet: {len(rows)} rows × {width} columns."
    if truncated:
        note = (f"The first {len(rows)} rows of this sheet (the view stops at "
                f"{WHOLE_ROWS:,} rows or {WHOLE_CELLS:,} cells).")
    return {
        "sheets": names, "sheet": active, "rows": rows,
        "row_numbers": list(range(1, len(rows) + 1)),
        "column_labels": [col_letter(c) for c in range(width)],
        "highlights": marks, "n_rows": len(rows), "truncated": truncated,
        "whole_sheet": not truncated, "preview_note": note,
    }


#: The whole-sheet view's colours, as `WholeSheet.tsx` draws them (`HUES`,
#: `layerColor`, `EDIT_FILL`, `EDIT2_FILL`), laid on white for a spreadsheet fill.
SHEET_HUES = [210, 140, 270, 185, 235, 110, 290, 160, 250, 195, 125, 220]
_DARK_ROLES = ("b", "edit", "edit2")


def _on_white(r, g, b, alpha):
    return "".join(f"{round(255 - (255 - v) * alpha):02X}" for v in (r, g, b))


def sheet_fill(color, role):
    """A cell's fill as RRGGBB: the viewer's colour for layer slot `color`
    (-1: the open finding Sonnet did not call concerning) and role `role`."""
    import colorsys

    if role in ("edit", "edit_a"):
        return _on_white(255, 165, 50, 0.60)
    if role in ("edit2", "edit2_a"):
        return _on_white(235, 55, 95, 0.55)
    dark = role in _DARK_ROLES
    if not isinstance(color, int) or color < 0:
        return _on_white(90, 110, 140, 0.45) if dark else _on_white(120, 140, 170, 0.28)
    hue = SHEET_HUES[color % len(SHEET_HUES)]
    light = 0.68 if color >= len(SHEET_HUES) else 0.55
    r, g, b = (round(v * 255) for v in colorsys.hls_to_rgb(hue / 360, light, 0.80))
    return _on_white(r, g, b, 0.55 if dark else 0.28)


def highlighted_xlsx(path, highlights, layers=None, selected=None, name=None):
    """The file as an .xlsx with the whole-sheet view's highlighting on every sheet.

    `highlights` are the rectangles the view sends (`g` names the layer);
    `layers` maps each `g` to its colour slot and label (`[{g, color, label}]`);
    the cells of layer `selected` (the open finding) get a thick border, as the
    view rings them. A cell in several layers takes the selected layer's colour,
    else the first. Values, formulas and formatting of an .xlsx are kept; a
    .csv/.tsv becomes a one-sheet workbook. A "Highlight key" sheet is added.
    Returns `{filename, data}` with the workbook base64-encoded.
    """
    import base64
    import csv
    import io

    import openpyxl
    from openpyxl.styles import Border, Font, PatternFill, Side

    from ..finding_files import _check_xlsx_archive

    path = Path(path)
    suffix = path.suffix.lower()
    stem = Path(name or path.name).stem
    if suffix in (".xlsx", ".xlsm"):
        _check_xlsx_archive(path)
        book = openpyxl.load_workbook(path, keep_vba=False)
        names = list(book.sheetnames)
    elif suffix in (".csv", ".tsv"):
        book = openpyxl.Workbook()
        ws = book.active
        ws.title = (stem or "Sheet1")[:31]
        with path.open(encoding="utf-8-sig", newline="", errors="replace") as fh:
            for row in csv.reader(fh, delimiter="\t" if suffix == ".tsv" else ","):
                ws.append([_number(v) for v in row])
        names = [path.stem]
    else:
        raise ValueError(f"cannot write {suffix or 'this file'} as a highlighted spreadsheet")
    slots = {l.get("g"): l for l in layers or [] if isinstance(l, dict) and isinstance(l.get("g"), int)}
    thick = Side(style="thick", color="000000")
    edit_side = Side(style="thin", color="CD5F28")
    used = set()
    for i, sheet_name in enumerate(names):
        grid = whole_grid(path, sheet_name, highlights)
        ws = book.worksheets[i] if suffix in (".xlsx", ".xlsm") else book.active
        by_cell: dict[tuple, list] = {}
        for m in grid.get("highlights") or []:
            by_cell.setdefault((m["r"], m["c"]), []).append(m)
        chosen = {key for key, ms in by_cell.items() if any(m.get("g") == selected for m in ms)}
        for (r, c), ms in by_cell.items():
            pick = next((m for m in ms if m.get("g") == selected), ms[0])
            used.add(pick.get("g"))
            slot = (slots.get(pick.get("g")) or {}).get("color", -1)
            k = pick.get("k") or "a"
            cell = ws.cell(row=r + 1, column=c + 1)
            rgb = sheet_fill(slot, k)
            cell.fill = PatternFill(fill_type="solid", start_color=rgb, end_color=rgb)
            if (r, c) in chosen:
                # The open finding's outline, as the view rings it: a thick
                # edge wherever the neighbouring cell is not part of it.
                cell.border = Border(
                    top=thick if (r - 1, c) not in chosen else None,
                    bottom=thick if (r + 1, c) not in chosen else None,
                    left=thick if (r, c - 1) not in chosen else None,
                    right=thick if (r, c + 1) not in chosen else None)
            elif k.startswith("edit"):
                cell.border = Border(top=edit_side, bottom=edit_side, left=edit_side, right=edit_side)
    key_title = "Highlight key"
    while key_title in book.sheetnames:
        key_title += " "
    key = book.create_sheet(key_title)
    key.append(["Colour", "Meaning"])
    key["A1"].font = key["B1"].font = Font(bold=True)
    slot_of = lambda g: (slots.get(g) or {}).get("color", -1)
    rows = [(sheet_fill(slot_of(g), "a"), sheet_fill(slot_of(g), "b"),
             str((slots.get(g) or {}).get("label") or f"group {g}")
             + (" (the open finding)" if g == selected else ""))
            for g in sorted(used, key=lambda g: (g is None, g if isinstance(g, int) else 0))]
    for light, dark, label in rows:
        key.append(["", f"{label}: first copy (lighter)"])
        key.cell(row=key.max_row, column=1).fill = PatternFill(fill_type="solid", start_color=light, end_color=light)
        key.append(["", f"{label}: identical copy (darker)"])
        key.cell(row=key.max_row, column=1).fill = PatternFill(fill_type="solid", start_color=dark, end_color=dark)
    for role, text in (("edit", "one digit differs (both copies)"),
                       ("edit2", "two or more digits differ (both copies)")):
        key.append(["", text])
        rgb = sheet_fill(-1, role)
        key.cell(row=key.max_row, column=1).fill = PatternFill(fill_type="solid", start_color=rgb, end_color=rgb)
    if selected is not None:
        key.append(["", "thick black border: the cells of the open finding"])
    key.column_dimensions["A"].width = 10
    key.column_dimensions["B"].width = 70
    out = io.BytesIO()
    book.save(out)
    return {"filename": f"{stem} (highlighted).xlsx",
            "data": base64.b64encode(out.getvalue()).decode("ascii")}


def _number(v):
    """A CSV value as a number when it reads as one, so the sheet sorts and sums."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return v
    if v.strip() != v or not v or v.lower() in ("nan", "inf", "-inf", "infinity"):
        return v
    return int(v) if f.is_integer() and v.lstrip("-").isdigit() else f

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
                # A cut row pair: the whole-sheet view marks every value these rows share.
                **({"row_match": match_rows(g)} if match_rows(g) else {}),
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
