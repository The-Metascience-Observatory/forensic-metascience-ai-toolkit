"""Put the image findings submitted to PubPeer on the public findings pages.

The image findings live in the main website repo as one JSON list
(`app/forensic-metascience-ai-toolkit/findings/image-findings/findings.json`,
written by the review webapp's "Add to website" form). This module loads that
list into the findings database as the candidates of one screening project, so
they appear under `/scaling-forensic-metascience/findings` like every other
project:

- each entry becomes a `publications` row whose single finding carries the
  annotated images (and the video comparison, when there is one);
- every entry was reviewed by a person before it was submitted, so a new row is
  marked `published`. A row a person has since withdrawn is left withdrawn;
- the PubPeer link and submission date become a `pubpeer_submitted` event.

Running it again is safe: rows and events are updated in place. The image files
stay where they are, under `public/assets/` of the website repo.

    python -m forensic_metascience_ai_toolkit.image_findings_site FINDINGS.json [--by NAME]

Then write the snapshot with `metascience publish snapshot`.
"""
from __future__ import annotations

import argparse
import getpass
import json
from pathlib import Path

from . import publication as P

PROJECT = "biomedical-within-paper-image-scan"
IMAGE_KEYS = ("src", "width", "height", "alt", "wide", "caption")


def _name(author: str) -> str:
    """Metadata providers return some names in capitals; show those in title case."""
    a = " ".join(author.split())
    return a.title() if a.isupper() else a


def _images(entry: dict) -> list[dict]:
    raw = entry.get("images") or ([entry["image"]] if entry.get("image") else [])
    return [{k: im[k] for k in IMAGE_KEYS if im.get(k) is not None} for im in raw]


def _video(entry: dict) -> dict | None:
    if not (entry.get("videoUrl") and entry.get("videoEmbedUrl")):
        return None
    return {"url": entry["videoUrl"], "embed_url": entry["videoEmbedUrl"],
            "thumbnail": entry.get("videoThumbnail"), "thumbnail_alt": entry.get("videoThumbnailAlt"),
            "caption": entry.get("videoCaption")}


def candidate(entry: dict) -> dict:
    """One website entry as a `publication.import_candidates` candidate."""
    c = entry.get("citation") or {}
    authors = [_name(a) for a in str(c.get("authors") or "").split(";") if a.strip()]
    finding = {"title": "Annotated image comparison", "location": None, "description": None,
               "images": _images(entry)}
    video = _video(entry)
    if video:
        finding["video"] = video
    return {
        "doi": entry["doi"],
        "citation": {"title": c.get("title"), "authors": "; ".join(authors) or None,
                     "first_author": authors[0] if authors else None, "journal": c.get("journal"),
                     "year": c.get("year"), "volume": c.get("volume") or None,
                     "issue": c.get("issue") or None, "pages": c.get("pages") or None, "pmcid": None},
        "one_line": " ".join(str(entry.get("summary") or "").split()) or None,
        "summary_md": None,
        "findings": [finding],
        "repo_url": None,
        "ai_eligible": False,
        "ai_review": None,
    }


def load(conn, entries: list[dict], by: str) -> dict[str, int]:
    """Import the entries, publish the new ones and record their PubPeer submissions."""
    counts = P.import_candidates(conn, PROJECT, [candidate(e) for e in entries])
    pid = P._project_id(conn, PROJECT)
    published = 0
    for e in entries:
        doi = P.norm_doi(e["doi"])
        state = conn.execute("select state from publications where project_id=%s and doi=%s",
                             (pid, doi)).fetchone()[0]
        if state == "draft":
            # Reviewed before submission, on a date this list does not record.
            P.set_state(conn, doi, PROJECT, "published", by=by,
                        note="reviewed by a person before the PubPeer submission", record_event=False)
            published += 1
        if e.get("pubpeerUrl") and e.get("submitted"):
            P.add_event(conn, doi, "pubpeer_submitted", e["submitted"], project=PROJECT,
                        url=e["pubpeerUrl"], actor=by, event_uid=f"pubpeer_submitted:{PROJECT}:{doi}")
    return {"entries": counts["candidates"], "newly_published": published}


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("findings", type=Path, help="The website repo's image-findings/findings.json")
    ap.add_argument("--by", default=getpass.getuser(), help="Who approved these (default: you)")
    a = ap.parse_args(argv)
    entries = json.loads(a.findings.read_text())
    with P._connect() as conn, conn.transaction():
        print(json.dumps(load(conn, entries, a.by)))


if __name__ == "__main__":
    main()
