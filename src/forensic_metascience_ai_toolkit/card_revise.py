"""Revise an existing RNG finding card for its figure overlays (Dan, 2026-12-19).

When the matched data is used in the paper, the card says how it is used, shows the figure overlay
from the reproduction repository (at least one when the repository has any, the most representative
and useful when there are several) and quotes the figure caption when that helps. New drafts do this
themselves (`drafts.OVERLAY_RULE`); this pass brings a card drafted before that up to the same rule
without rewriting it: the model gets the card's current text and changes it as little as it can.

The result is saved beside the paper's email drafts as `drafts/card-YYYYmmdd-HHMMSS.json`
(`kind: "card"`: `one_line`, `finding_md`, `card_images`, `from_draft`). The website's
`draft_import` takes a card file newer than the newest email draft in its place. No email or
PubPeer draft is made or changed.

    python -m forensic_metascience_ai_toolkit.card_revise SCREEN_DIR [--only NAME ...] [--workers N]
        [--model opus|sonnet] [--overlays-only] [--dry-run]

Only top-level papers with a card text (an email draft with `finding_md`) and at least one overlay
the card may show (`drafts.repo_overlays`) are revised; a paper whose newest card file is newer than
its newest email draft is skipped unless `--again`. Runs on the Claude Code CLI (Dan, 2026-12-15).
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from . import drafts as D

CARD_PREFIX = "card-"

SYSTEM = """You revise the text of one finding card on a public research-integrity web page.
The card reports numbers in a paper that match a random number generator. You get the card's
current text, the reproduction repository's README, the triage note, the paper's text and the list
of FIGURE OVERLAYS (images in the repository: the matched values drawn on the published figure).

Change the text as little as possible. Keep every sentence that is right, its wording, its numbers
and its code block. Only:
- If the matched values are plotted in a figure (or a figure is drawn from them) and the text does
  not say so, add one sentence saying which figure and how the values appear in it.
- If the text has no paragraph on what the values are used for in the paper and PAPER TEXT shows
  a use, add that paragraph at the end (one to three sentences, in the paper's own terms, with no
  judgement of your own about how important the result is; never say a conclusion is wrong).
- You may quote a few words of the figure's caption (in double quotes) where they say what the
  figure shows better than a paraphrase; never a whole caption.
- Write without "I", "we" or "you". Do not mention the overlay images themselves, the repository,
  a detector, a screen, AI or how the match was found: the page shows the images and the
  repository link on its own.

Pick `card_images`: the overlays to show with the text, each as `file` (exactly as listed) and
`legend`. First open each listed image (Read its [image: path]): its title states how many values
agree. Pick one: the overlay that best shows the matched values on the published figure, where the
README reports the closest agreement (most reproduced points or bars), preferring the figure the use
paragraph is about, and a full figure over a close-up. Never pick one where most of the drawn values
do not match. Add a second only from a different figure that shows a different use of the values
(another result or claim), never another panel or a close-up of the same figure; at most two, most
important first.

`legend`: one plain sentence of at most 25 words saying what the marks drawn on the figure mean
(e.g. "Top: as published. Bottom: red rings are values the generator reproduces, grey rings are
not."), from the README and the image. On the page a side-by-side overlay is shown with the
published figure above the marked copy, so say "Top" and "Bottom", not left and right.

Place each chosen image in `finding_md` with a line of its own, `[[image 1]]` for the first in
`card_images`, `[[image 2]]` for the second: right after the paragraph that first names that figure
(or, if none does, at the end). Never inside a code block, never twice.

Return `finding_md` (the whole revised text, Markdown, code in fenced blocks that name their
language), `card_images`, and `changes`: one short sentence on what you changed ("none" if nothing)."""

SCHEMA = {
    "type": "object",
    "properties": {"finding_md": {"type": "string"}, "card_images": {"type": "array", "items": D.CARD_IMAGE},
                   "changes": {"type": "string"}},
    "required": ["finding_md", "card_images", "changes"],
}


def _top_level(screen: Path) -> list[Path]:
    from .draft_batch import top_level  # noqa: PLC0415
    return top_level(screen)


def newest(paper: Path, prefix: str) -> Path | None:
    files = sorted((paper / D.DRAFTS_DIRNAME).glob(f"{prefix}*.json"))
    return files[-1] if files else None


def newest_email(paper: Path) -> tuple[Path, dict] | None:
    """The newest email draft with the card text (not an addresses-only lookup)."""
    for f in sorted((paper / D.DRAFTS_DIRNAME).glob("email-*.json"), reverse=True):
        d = D._read_json(f)
        if isinstance(d, dict) and not d.get("addresses_only"):
            return (f, d) if str(d.get("finding_md") or "").strip() else None
    return None


def prompt(paper: Path, draft: dict, overlays: list[dict]) -> str:
    triage = (paper / "rng_triage.md").read_text(encoding="utf-8", errors="replace") \
        if (paper / "rng_triage.md").is_file() else ""
    text, _ = D.relevance_text(paper)
    parts = ["Revise the card.", "", "THE CARD'S HEADLINE (shown above the text; not part of `finding_md`)",
             str(draft.get("one_line") or ""), "", "CURRENT CARD TEXT (`finding_md`)",
             str(draft.get("finding_md") or ""), "", "FIGURE OVERLAYS"]
    parts += [D.overlay_line(o) for o in overlays]
    if triage.strip():
        parts += ["", "TRIAGE NOTE", D._clip(triage.strip(), 8000)]
    readme = D._repo_readme(paper)
    if readme.strip():
        parts += ["", "REPOSITORY README", D._clip(readme.strip(), D._README_CHARS)]
    if text:
        parts += ["", "PAPER TEXT (for which figure the values are in and what they are used for; not to be summarised)", text]
    return "\n".join(parts)


def strip_headline(text: str) -> str:
    """The text without a leading "Finding: ..." line (the card's headline, shown above it)."""
    lines = text.strip().split("\n")
    if lines and lines[0].lstrip("*_ ").lower().startswith("finding:"):
        lines = lines[1:]
    return "\n".join(lines).strip()


def image_markers(text: str, n: int) -> str:
    """`[[image N]]` lines kept only for N in 1..n, once each and outside code blocks (the page shows
    an image whose line is missing after the text)."""
    out, seen, fence = [], set(), False
    for line in text.split("\n"):
        if line.strip().startswith("```"):
            fence = not fence
        m = re.fullmatch(r"\s*\[\[image (\d+)\]\]\s*", line)
        if m and not fence:
            k = int(m.group(1))
            if 1 <= k <= n and k not in seen:
                seen.add(k)
                out.append(f"[[image {k}]]")
            continue
        out.append(line)
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out)).strip()


def revise(paper: Path, model: str = "opus", overlays_only: bool = False, run_cli=None) -> dict:
    got = newest_email(paper)
    if not got:
        return {"paper": paper.name, "skipped": "no card text (email draft with finding_md)"}
    src, draft = got
    overlays = D.repo_overlays(paper)
    if not overlays:
        return {"paper": paper.name, "skipped": "no overlay the card may show"}
    if overlays_only:
        out = {"finding_md": draft["finding_md"], "card_images": [{"file": o["file"], "legend": ""} for o in overlays[:1]],
               "changes": "none (images only)"}
        via = "none"
    else:
        out, err, via = D._run_model(prompt(paper, draft, overlays), SYSTEM, model, "Read", SCHEMA,
                                     D._DRAFT_TIMEOUT_S, 3.0, run_cli, None, False, True)
        if err or not out or not str(out.get("finding_md") or "").strip():
            return {"paper": paper.name, "error": err or "empty answer"}
    # the model opened the images; an empty choice is its judgement that none fits (2026-12-20)
    imgs = D.pick_card_images(out.get("card_images") if out else None, overlays,
                              fallback=overlays_only or not isinstance((out or {}).get("card_images"), list))
    card = {"kind": "card", "created_at": D._iso(D._now()), "model": model if not overlays_only else None, "via": via,
            "from_draft": src.name, "one_line": draft.get("one_line"),
            "finding_md": draft["finding_md"] if overlays_only else
            image_markers(D.join_code_blocks(D.name_code_language(strip_headline(str(out["finding_md"])))),
                          len(imgs)),
            "card_images": imgs, "changes": str(out.get("changes") or "")}
    path = paper / D.DRAFTS_DIRNAME / f"{CARD_PREFIX}{D._now().strftime('%Y%m%d-%H%M%S')}.json"
    D._write_json(path, card)
    return {"paper": paper.name, "card": path.name, "images": [o["file"] for o in card["card_images"]],
            "changes": card["changes"], "via": via}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("screen")
    ap.add_argument("--only", nargs="*", default=None)
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--model", choices=("opus", "sonnet"), default="opus")
    ap.add_argument("--overlays-only", action="store_true", help="no model: keep the text, show the first overlay")
    ap.add_argument("--again", action="store_true", help="revise papers that already have a newer card file")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args(argv)
    screen = Path(a.screen).resolve()
    todo = []
    for p in _top_level(screen):
        if a.only is not None and p.name not in set(a.only):
            continue
        e, c = newest_email(p), newest(p, CARD_PREFIX)
        if not e or not D.repo_overlays(p):
            continue
        if c and c.name[len(CARD_PREFIX):] > e[0].name[len("email-"):] and not a.again:
            continue
        todo.append(p)
    if a.dry_run:
        print(json.dumps({"to_revise": [p.name for p in todo]}, indent=1))
        return 0
    results = []
    with ThreadPoolExecutor(max_workers=max(1, a.workers)) as ex:
        futs = {ex.submit(revise, p, a.model, a.overlays_only): p for p in todo}
        for f in as_completed(futs):
            r = f.result()
            results.append(r)
            print(f"  {'ok ' if 'card' in r else 'err'}  {r['paper']}  {r.get('images') or r.get('error') or r.get('skipped')}  "
                  f"{r.get('changes', '')}", file=sys.stderr, flush=True)
    print(json.dumps({"revised": sum('card' in r for r in results), "results": results}, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
