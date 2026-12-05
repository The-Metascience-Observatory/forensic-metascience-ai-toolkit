"""The parts of a paper's JATS XML a reader needs to understand its supplementary data.

Title, abstract, methods, every figure / table / supplementary-material caption,
data-availability and other back-matter notes. The introduction, results and
discussion prose and the reference list are left out: they cost the most
characters and rarely say what a spreadsheet column is. Output is plain
Markdown, bounded, with a note when it was cut.

The same extraction the copy-paste detector gives its Sonnet reviewer
(`copy_paste_detector/article_text.py`); kept as a copy here because the
toolkit never imports the detector.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from pathlib import Path

MAX_CHARS = 60000
_METHODS = re.compile(r"method|material|experimental|procedure|statistic|data (collection|analysis)", re.I)
_BACK_NOTES = re.compile(r"data availab|availability|supplementary|supporting|code availab", re.I)


def _local(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _text(el):
    """All text inside an element, whitespace collapsed; references and formulas kept short."""
    if el is None:
        return ""
    parts = []
    for node in el.iter():
        if _local(node.tag) in ("xref",):
            pass
        if node.text:
            parts.append(node.text)
        if node.tail and node is not el:
            parts.append(node.tail)
    return re.sub(r"\s+", " ", "".join(parts)).strip()


def _children(el, name):
    return [c for c in el if _local(c.tag) == name]


def _first(el, name):
    for c in el.iter():
        if _local(c.tag) == name:
            return c
    return None


def _caption(el):
    label = _first(el, "label")
    cap = _first(el, "caption")
    media = [m.get("{http://www.w3.org/1999/xlink}href") for m in el.iter() if _local(m.tag) == "media"]
    head = _text(label) or el.get("id") or _local(el.tag)
    line = f"- **{head}**: {_text(cap)}"
    if media and any(media):
        line += f" (file: {', '.join(m for m in media if m)})"
    return line


def _sections(body, wanted):
    """Top-level sections whose type or title matches `wanted`, with their subsections."""
    out = []
    for sec in body.iter():
        if _local(sec.tag) != "sec":
            continue
        title = _text(_first(sec, "title")) if _children(sec, "title") else ""
        if wanted.search(sec.get("sec-type") or "") or wanted.search(title):
            out.append(sec)
    # keep only the outermost matches
    inner = {id(s) for parent in out for s in parent.iter() if s is not parent and _local(s.tag) == "sec"}
    return [s for s in out if id(s) not in inner]


def _section_text(sec, depth=3):
    lines = []
    for node in sec:
        tag = _local(node.tag)
        if tag == "title":
            lines.append(f"{'#' * depth} {_text(node)}")
        elif tag == "p":
            lines.append(_text(node))
        elif tag == "sec":
            lines.append(_section_text(node, min(depth + 1, 6)))
        elif tag == "list":
            lines.append(_text(node))
    return "\n\n".join(l for l in lines if l)


def article_markdown(xml_path, max_chars=MAX_CHARS):
    """(markdown, info) for a JATS file; ('', {'error': ...}) if it cannot be read."""
    try:
        root = ET.parse(Path(xml_path)).getroot()
    except (OSError, ET.ParseError) as exc:
        return "", {"error": f"{type(exc).__name__}: {exc}"}
    title = _text(_first(root, "article-title"))
    parts = [f"# {title or 'Untitled article'}", ""]
    for abstract in [a for a in root.iter() if _local(a.tag) == "abstract"][:2]:
        parts += ["## Abstract", _section_text(abstract) or _text(abstract), ""]
    body = _first(root, "body")
    if body is not None:
        for sec in _sections(body, _METHODS):
            parts += ["## Methods", _section_text(sec), ""]
    captions = [_caption(el) for el in root.iter() if _local(el.tag) in ("fig", "table-wrap", "supplementary-material")]
    if captions:
        parts += ["## Figure, table and supplementary-file captions", *captions, ""]
    back = _first(root, "back")
    if back is not None:
        for sec in _sections(back, _BACK_NOTES):
            parts += ["## " + (_text(_first(sec, "title")) or "Back matter"), _section_text(sec), ""]
        for note in [n for n in back.iter() if _local(n.tag) in ("fn-group", "notes")]:
            text = _text(note)
            if _BACK_NOTES.search(text[:200]):
                parts += ["## Notes", text, ""]
    text = "\n".join(parts).strip() + "\n"
    info = {"chars": len(text), "truncated": len(text) > max_chars, "captions": len(captions)}
    if info["truncated"]:
        text = text[:max_chars] + "\n\n[article text cut here: the rest exceeded the length limit]\n"
    return text, info
