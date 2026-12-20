"""Drafts of an email to the journal and authors, and of a PubPeer comment.

The review page's "Draft email" and "Draft PubPeer comment" buttons each
run `run()` as a background job (the model calls take minutes; a request
through the tunnel may not):

1. author addresses -- handed in by the webapp, which reads them from the
   paper's XML (`webapp/lib/emails.ts`); the JATS XML is read here only when
   none are given (the CLI). An email copies them; a PubPeer comment offers
   them for PubPeer's "notify authors" field;
2. journal contacts (email only) -- found by a model with web search,
   cached per journal in `JOURNAL_CONTACTS.json` at the project root. Every
   address must come with the page it was read from, and that page is
   fetched here (a GET, nothing else) to check the address is really on it:
   a model without that check fills in plausible addresses from memory;
3. the draft -- by a model (Opus by default) from the paper's metadata,
   findings, triage note and reproduction repository README; for a paper
   with an imported copy-paste run and no findings.v2.json problems, from
   the copy-paste groups its model review judged concerning
   (`copy_payload`) and the reviewer's `REVIEW_NOTE.md`.

Each model call goes to the Anthropic API when a key is found
(`ANTHROPIC_API_KEY`, else the file named by `FMS_ANTHROPIC_ENV`, default
`~/.config/ber/anthropic.env`). If there is no key, or the API call fails
(credit exhausted, rate or usage limit, outage), the same call runs through
the `claude -p` CLI on the machine's Claude Code login instead. The
reviewer's Settings can pin either one (`--backend api` / `--backend cli`).

Progress is written to `<paper>/drafts/job-<kind>.json`, the result to
`<paper>/drafts/<kind>-<stamp>.json`. NOTHING IS SENT OR POSTED: the
reviewer sends the email from their own mail program and pastes the comment
into PubPeer.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .anthropic_key import DEFAULT_ENV_FILE
from .anthropic_key import api_key as _shared_api_key

DRAFTS_DIRNAME = "drafts"
KINDS = ("email", "pubpeer")


def _is_partial(doc: dict) -> bool:
    pipeline = doc.get("pipeline")
    return isinstance(pipeline, dict) and pipeline.get("complete_review") is False


def _findings_payload(paper_dir: Path, finding_ids: list[str] | None) -> dict | None:
    docs = sorted(paper_dir.glob("forensic_review*/findings.v2.json")) \
        + list(paper_dir.glob("findings.v2.json"))
    if not docs:
        return None
    loaded = []
    for p in docs:
        # One unreadable historical document must not block drafting from a
        # valid review beside it.
        try:
            d = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(d, dict):
            loaded.append(d)
    if not loaded:
        return None
    # A COMPLETE REVIEW BY DEFAULT. A partial pipeline (one tool, no
    # adjudicator) is drafted from only when the caller names its findings,
    # and then its scope travels in the payload so the draft can say it.
    complete = [d for d in loaded if not _is_partial(d)]
    if complete:
        doc = complete[-1]
    elif finding_ids:
        doc = loaded[-1]
    else:
        return {"paper_id": None, "findings": [], "partial_only": True}
    if finding_ids and not any(
            f.get("finding_id") in finding_ids or f.get("slug") in finding_ids
            for f in doc.get("findings") or [] if isinstance(f, dict)):
        # Named findings may live in a partial experiment.
        doc = next((d for d in reversed(loaded) if any(
            f.get("finding_id") in finding_ids or f.get("slug") in finding_ids
            for f in d.get("findings") or [] if isinstance(f, dict))), doc)
    rows = [f for f in doc.get("findings") or [] if isinstance(f, dict)]
    if finding_ids:
        wanted = {i.strip() for i in finding_ids if i.strip()}
        rows = [f for f in rows
                if f.get("finding_id") in wanted or f.get("slug") in wanted]
    else:
        rows = [f for f in rows
                if f.get("outcome") == "problem"
                and (f.get("adjudication") or {}).get("action") != "discarded"]
    keep = ("finding_id", "slug", "title", "description", "location",
            "severity", "severity_is_provisional", "impossible", "quote",
            "reproduction", "technique", "producer")
    return {"paper_id": doc.get("paper_id"),
            "paper_metadata": doc.get("paper_metadata") or {},
            "adjudication_summary": (doc.get("adjudication") or {}).get("summary"),
            **({"pipeline_scope": (
                f"PARTIAL PIPELINE {doc['pipeline'].get('name')!r}: not a "
                "complete review; modules run: "
                + ", ".join(str(m.get("use")) for m in doc["pipeline"].get(
                    "modules") or [] if isinstance(m, dict))
                + ". Say so in the draft.")} if _is_partial(doc) else {}),
            "findings": [{k: f.get(k) for k in keep if f.get(k) is not None}
                         for f in rows]}

CONTACTS_FILE = "JOURNAL_CONTACTS.json"
LOOKUP_MODEL = "sonnet"
DRAFT_MODEL = "opus"
CONTACTS_MAX_AGE = timedelta(days=180)
_LOOKUP_TIMEOUT_S = 900
_DRAFT_TIMEOUT_S = 420
_README_CHARS = 14_000
_FINDINGS_CHARS = 16_000
_COPY_CHARS = 48_000  # copy-paste groups with their table context
STEPS = {"email": ("authors", "contacts", "draft"), "pubpeer": ("authors", "draft")}

ADDRESS = re.compile(r"[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def pid_alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
    except (OSError, ValueError, TypeError):
        return False
    return True


# ---------------------------------------------------------------- the paper

def _xml_path(paper_dir: Path) -> Path | None:
    own = paper_dir / f"{paper_dir.name}.xml"
    if own.is_file():
        return own
    found = sorted(paper_dir.glob("*.xml"))
    return found[0] if found else None


def _strip(s: str) -> str:
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", s))).strip()


_EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")


def pdf_emails(paper_dir: Path, pages: int = 3) -> list[str]:
    """Addresses on the first pages of the paper's PDF (mailto links first,
    then the text), lowercased, in order. `[]` without a PDF or PyMuPDF."""
    own = paper_dir / f"{paper_dir.name}.pdf"
    pdf = own if own.is_file() else next(iter(sorted(paper_dir.glob("*.pdf"))), None)
    if pdf is None:
        return []
    try:
        import fitz  # PyMuPDF
        found: list[str] = []
        with fitz.open(pdf) as doc:
            for page in list(doc)[:pages]:
                for link in page.get_links():
                    uri = str(link.get("uri") or "")
                    if uri.lower().startswith("mailto:"):
                        found.append(uri[7:].split("?")[0])
                found += _EMAIL.findall(page.get_text())
    except Exception:  # noqa: BLE001 -- no addresses rather than no draft
        return []
    return list(dict.fromkeys(e.strip().strip(".").lower() for e in found if "@" in e))


_OPENING_CHARS = 8000


def opening_text(paper_dir: Path, chars: int = _OPENING_CHARS) -> str:
    """The start of the paper's text (abstract, introduction, the first of
    the methods), where its groups and conditions are defined, so an image
    draft can say what "test A" is. Read cheaply: the XML with its tags
    stripped, else the PDF's first pages via PyMuPDF; "" when neither."""
    xml_file = _xml_path(paper_dir)
    if xml_file is not None:
        xml = xml_file.read_text(encoding="utf-8", errors="replace")
        xml = re.sub(r"<(ref-list|back|table-wrap)\b.*?</\1>", " ", xml, flags=re.S)
        m = re.search(r"<abstract\b", xml)
        return " ".join(_strip(xml[m.start() if m else 0:]).split())[:chars]
    own = paper_dir / f"{paper_dir.name}.pdf"
    pdf = own if own.is_file() else next(iter(sorted(paper_dir.glob("*.pdf"))), None)
    if pdf is None:
        return ""
    try:
        import fitz  # PyMuPDF
        with fitz.open(pdf) as doc:
            text = " ".join(page.get_text() for page in list(doc)[:4])
    except Exception:  # noqa: BLE001 -- no excerpt rather than no draft
        return ""
    return " ".join(text.split())[:chars]


def draft_paper_text(paper_dir: Path, copy: bool) -> tuple[str, bool]:
    """(text, is_article) for the draft prompt. A copy-paste draft gets the
    sections its reviewer read (methods and every caption, which say what the
    flagged sheets are); without XML, or for an image draft, the opening."""
    if copy:
        xml_file = _xml_path(paper_dir)
        if xml_file is not None:
            from .paper_article import article_markdown
            text, _ = article_markdown(xml_file)
            if text.strip():
                return text, True
    return opening_text(paper_dir), False


_RELEVANCE_CHARS = 40000


def relevance_text(paper_dir: Path, chars: int = _RELEVANCE_CHARS) -> tuple[str, bool]:
    """(text, is_article) for a source-data (RNG) draft, which says what the
    matched values are used for in the paper: the article's sections from its
    XML (abstract, methods, results, captions), else the whole PDF's text,
    else ("", False)."""
    xml_file = _xml_path(paper_dir)
    if xml_file is not None:
        try:
            from .paper_article import article_markdown
            text, _ = article_markdown(xml_file)
        except Exception:  # noqa: BLE001 -- fall back to the PDF
            text = ""
        if len(text) >= 5000:  # a shorter one is an XML without its body: read the PDF
            return text[:chars], True
    else:
        text = ""
    own = paper_dir / f"{paper_dir.name}.pdf"
    pdf = own if own.is_file() else next(iter(sorted(paper_dir.glob("*.pdf"))), None)
    if pdf is None:
        return text[:chars], bool(text.strip())
    try:
        import fitz  # PyMuPDF
        with fitz.open(pdf) as doc:
            pdf_text = " ".join(" ".join(page.get_text() for page in doc).split())
    except Exception:  # noqa: BLE001 -- the short XML text, or none, rather than no draft
        pdf_text = ""
    if len(pdf_text) > len(text):
        return pdf_text[:chars], False
    return text[:chars], bool(text.strip())


def paper_facts(paper_dir: Path) -> dict:
    """Title, DOI, journal, ISSNs, publisher, authors, the handling editor
    the XML names, and the addresses it marks as corresponding."""
    meta = _read_json(paper_dir / "metadata.json") or {}
    facts = {
        "title": meta.get("title") or "",
        "doi": meta.get("doi") or "",
        "journal": meta.get("journal_normalized") or meta.get("journal") or "",
        "authors": meta.get("authors") or "",
        "year": meta.get("year"),
        "issns": [], "publisher": "", "handling_editor": "",
        "volume": str(meta.get("volume") or ""), "pages": str(meta.get("pages") or "").replace("-", "\u2013"),
        "xml_emails": [], "corresponding": [], "corresponding_names": [],
    }
    # The title is plain text everywhere (subject, prompt); its italics and
    # sub/superscripts are kept only in `title_html`, for the citation.
    facts["title"], facts["title_html"] = title_markup(str(facts["title"]))
    xml_file = _xml_path(paper_dir)
    if xml_file is None:
        # A paper with only a PDF (most image-screen papers): the addresses
        # printed on its first pages.
        facts["xml_emails"] = pdf_emails(paper_dir)
        return facts
    xml = xml_file.read_text(encoding="utf-8", errors="replace")
    if not facts["journal"]:
        m = re.search(r"<journal-title>(.*?)</journal-title>", xml, re.S)
        facts["journal"] = _strip(m.group(1)) if m else ""
    if not facts["title"]:
        m = re.search(r"<article-title>(.*?)</article-title>", xml, re.S)
        facts["title"], facts["title_html"] = title_markup(m.group(1), xml=True) if m else ("", "")
    if not facts["doi"]:
        m = re.search(r'<article-id pub-id-type="doi">(.*?)</article-id>', xml)
        facts["doi"] = _strip(m.group(1)) if m else ""
    # Volume, pages and year of THIS article: its <article-meta>, not the
    # reference list (whose <volume> tags come later in the file).
    meta_block = re.search(r"<article-meta\b.*?</article-meta>", xml, re.S)
    am = meta_block.group(0) if meta_block else ""
    tag = lambda name: (lambda m: _strip(m.group(1)) if m else "")(  # noqa: E731
        re.search(rf"<{name}\b[^>]*>(.*?)</{name}>", am, re.S))
    facts["volume"] = tag("volume") or facts["volume"]
    first, last, eloc = tag("fpage"), tag("lpage"), tag("elocation-id")
    facts["pages"] = eloc or (f"{first}\u2013{last}" if first and last and last != first else first) or facts["pages"]
    if not facts["year"]:
        years = re.findall(r"<pub-date\b[^>]*>.*?<year>(\d{4})</year>", am, re.S)
        facts["year"] = years[0] if years else None
    facts["issns"] = list(dict.fromkeys(_strip(i) for i in re.findall(r"<issn\b[^>]*>(.*?)</issn>", xml, re.S)))
    m = re.search(r"<publisher-name>(.*?)</publisher-name>", xml, re.S)
    facts["publisher"] = _strip(m.group(1)) if m else ""
    m = re.search(r'<contrib\b[^>]*contrib-type="editor"[^>]*>(.*?)</contrib>', xml, re.S)
    if m:
        given = re.search(r"<given-names>(.*?)</given-names>", m.group(1), re.S)
        surname = re.search(r"<surname>(.*?)</surname>", m.group(1), re.S)
        name = " ".join(_strip(x.group(1)) for x in (given, surname) if x)
        facts["handling_editor"] = name or _strip(m.group(1)).replace(" Editor", "").strip()
    facts["xml_emails"] = list(dict.fromkeys(
        _strip(e).lower() for e in re.findall(r"<email\b[^>]*>(.*?)</email>", xml, re.S) if "@" in e))
    # A corresponding author: <contrib corresp="yes"> with its own <email>, or
    # the address inside a <corresp> note.
    corr = []
    for c in re.findall(r'<contrib\b[^>]*corresp="yes"[^>]*>(.*?)</contrib>', xml, re.S):
        corr += re.findall(r"<email\b[^>]*>(.*?)</email>", c, re.S)
    for c in re.findall(r"<corresp\b[^>]*>(.*?)</corresp>", xml, re.S):
        corr += re.findall(r"<email\b[^>]*>(.*?)</email>", c, re.S)
    facts["corresponding"] = list(dict.fromkeys(_strip(e).lower() for e in corr))
    facts["corresponding_names"] = corresponding_names(am or xml, xml)
    return facts


def _contrib_name(contrib: str) -> str:
    given = re.search(r"<given-names\b[^>]*>(.*?)</given-names>", contrib, re.S)
    surname = re.search(r"<surname\b[^>]*>(.*?)</surname>", contrib, re.S)
    return " ".join(_strip(x.group(1)) for x in (given, surname) if x and _strip(x.group(1)))


def corresponding_names(article_meta: str, xml: str) -> list[str]:
    """The corresponding authors' names, for the greeting ("and author Hong
    Chen"): authors marked `corresp="yes"` or pointing at a `<corresp>` note;
    failing those, the names a "Correspondence: Hong Chen, <email>" note
    gives before each address."""
    names = []
    # `<contrib` followed by a space or ">": never `<contrib-group>`.
    for c in re.findall(r"<contrib(?=[\s>])[^>]*>.*?</contrib>", article_meta, re.S):
        head = c[:c.find(">") + 1]
        if 'contrib-type="editor"' in head:
            continue
        if 'corresp="yes"' in head or re.search(r'<xref\b[^>]*ref-type="corresp"', c):
            name = _contrib_name(c)
            if name:
                names.append(name)
    if not names:
        for note in re.findall(r"<corresp\b[^>]*>(.*?)</corresp>", xml, re.S):
            for before in re.findall(r"([^<>;]*?)<email\b", note, re.S):
                t = _strip(before)
                t = re.sub(r"^.*?(correspondence|corresponding authors?)\s*:?\s*", "", t, flags=re.I)
                t = re.sub(r"^\W+|[\s,;:(]+$", "", t).strip()
                # A name only: two to four words of letters, no affiliation.
                if re.fullmatch(r"[^\W\d_][\w.'\-]*(?: [^\W\d_][\w.'\-]*){1,3}", t):
                    names.append(t)
    return list(dict.fromkeys(names))


def author_greeting(names: list[str]) -> str:
    """"author Hong Chen" or "authors Wenru Su and Yehong Zhuo"."""
    if len(names) == 1:
        return f"author {names[0]}"
    return "authors " + (", ".join(names[:-1]) + f", and {names[-1]}" if len(names) > 2
                         else " and ".join(names))


def name_authors_in_greeting(body: str, names: list[str]) -> str:
    """A greeting that ends "and authors," names the corresponding authors
    when the paper gives their names (Dan, 2026-12-07): "Dear Frontiers in
    Medicine Editorial Office, Frontiers Research Integrity, and author Hong
    Chen,". A greeting that already names one of them is left alone."""
    if not names:
        return body
    first, sep, rest = body.partition("\n")
    if not re.match(r"\s*dear\b", first, re.I) or any(n.lower() in first.lower() for n in names):
        return body
    fixed = re.sub(r"\bauthors\s*,\s*$", author_greeting(names) + ",", first.rstrip())
    return fixed + sep + rest


#: Title markup kept in the HTML citation (italic species names, H<sub>2</sub>O).
_TITLE_TAG = re.compile(r"<(/?)(i|em|italic|sup|sub)\s*>", re.I)


def title_markup(raw: str, xml: bool = False) -> tuple[str, str]:
    """A title as (plain text, HTML). Italic, superscript and subscript tags
    (`<i>`, `<em>`, JATS `<italic>`, `<sup>`, `<sub>`) are dropped from the
    plain text and kept in the HTML; everything else is text there, escaped.
    For an XML title, other tags (`<xref>` ...) are removed first."""
    raw = re.sub(r"\s+", " ", raw or "").strip()
    if xml:
        raw = re.sub(r"<(?!/?(?:i|em|italic|sup|sub)\s*>)[^>]+>", "", raw, flags=re.I)
    plain, rich, pos = [], [], 0
    for m in _TITLE_TAG.finditer(raw):
        text = html.unescape(raw[pos:m.start()])
        plain.append(text)
        rich.append(html.escape(text, quote=False))
        name = m.group(2).lower()
        rich.append(f"<{m.group(1)}{'i' if name in ('em', 'italic') else name}>")
        pos = m.end()
    text = html.unescape(raw[pos:])
    plain.append(text)
    rich.append(html.escape(text, quote=False))
    return re.sub(r"\s+", " ", "".join(plain)).strip(), "".join(rich).strip()


def citation(facts: dict) -> dict:
    """The email's fixed opening sentence, as plain text and as HTML:
    'I am writing about "Title", Journal 13, 3853 (2022), doi:10.x/y.'
    In the HTML the title links to the DOI, the journal is in italics and the
    volume in bold. `{}` when the paper has no title."""
    title, journal, doi = facts.get("title") or "", facts.get("journal") or "", facts.get("doi") or ""
    if not title:
        return {}
    vol, pages, year = facts.get("volume") or "", facts.get("pages") or "", facts.get("year") or ""
    tail = ", ".join(x for x in [" ".join(x for x in [journal, vol] if x), pages] if x)
    tail += f" ({year})" if year else ""
    plain = f'I am writing about "{title}"' + (f", {tail}" if tail else "") + (f", doi:{doi}" if doi else "") + "."
    e = html.escape
    url = f"https://doi.org/{doi}" if doi else ""
    title_html = facts.get("title_html") or e(title)
    t_html = f'<a href="{e(url)}">{title_html}</a>' if url else title_html
    j_html = " ".join(x for x in [f"<i>{e(journal)}</i>" if journal else "", f"<b>{e(str(vol))}</b>" if vol else ""] if x)
    tail_html = ", ".join(x for x in [j_html, e(str(pages))] if x) + (f" ({e(str(year))})" if year else "")
    rich = f'I am writing about "{t_html}"' \
        + (f", {tail_html}" if tail_html else "") \
        + (f', doi:<a href="{e(url)}">{e(doi)}</a>' if doi else "") + "."
    return {"plain": plain, "html": rich}


def _quote_title(s: str, title: str) -> str:
    """The article title in the subject between straight double quotes,
    whether the model quoted it (straight, curly or single) or not."""
    t = re.sub(r"\s+", " ", title or "").strip().rstrip(".")
    if not t:
        return s
    q = "\"'\u201c\u201d\u2018\u2019"
    m = re.search(rf"[{q}]?{re.escape(t)}\.?[{q}]?", s, re.IGNORECASE)
    if not m:
        return s
    inner = re.sub(rf"^[{q}]|[{q}]$", "", m.group(0))
    return s[:m.start()] + f'"{inner}"' + s[m.end():]


def subject_line(subject: str, facts: dict) -> str:
    """The subject always starts "Question about" and quotes the article
    title; a model subject that does not start so is replaced by the default
    form without a figure."""
    s = re.sub(r"\s+", " ", subject or "").strip()
    title = facts.get("title") or ""
    if s.lower().startswith("question about"):
        return _quote_title("Question about" + s[len("question about"):], title)
    return f'Question about source data in "{title}"' if title else "Question about source data in the article"


# Appended to the subject of every email about a paper from an RNG screen
# (Dan, 2026-12-07). Such a paper is known by its triage note, `rng_triage.md`.
RNG_SUBJECT_SUFFIX = "- it appears to be generated by a random number generator (?)"


def rng_subject(subject: str) -> str:
    """`subject` with the RNG screen's suffix, added once."""
    s = (subject or "").strip()
    return s if s.endswith(RNG_SUBJECT_SUFFIX) else f"{s} {RNG_SUBJECT_SUFFIX}".strip()


# Wording: Dan, 2026-12-07 (was "...in the next week or two but I wanted to give the authors a chance to
# respond first.").
CLOSING_PLAN = "I plan to post about this on Pubpeer and on my website shortly."


IMAGE_CLOSING = "An annotated figure showing the matching regions is available on request."

# The reproduction code: since 2026-12-07 (Dan) the email links the GitHub
# repository (the RNG-screen repositories are made public), with the first
# sentence as a Markdown link that the webapp's formatted copy turns into a
# link. Without a known repository the code still goes as a .zip attachment
# (wording: Dan, 2026-11-21).
README_NOTE = ("Please look at the README.md for a detailed explanation of everything (note: the code and "
               "README text were written using the Claude Code Sonnet 5.5 and/or Claude Code Opus 5.5 AI models).")
ATTACH_CLOSING = "I am attaching a .zip file with code to reproduce these findings. " + README_NOTE


# How the findings were found, the paragraph before the code paragraph of every
# source-data (RNG) email and PubPeer comment (Dan, 2026-12-11).
# "code I developed" links the detector's public repository (Dan, 2026-12-11).
RNG_DETECTOR_URL = "https://github.com/The-Metascience-Observatory/metascience-observatory-rng-detector"
METHOD_NOTE = (f"These findings were found using a [code I developed]({RNG_DETECTOR_URL}) for finding unreported "
               "random number generator usage in scientific papers and datasets. The initial findings from the code "
               "were first reviewed by an AI model and then were reviewed by myself personally in detail.")


def repo_closing(repo_url: str, model: str = "") -> str:
    """The method paragraph, then the code paragraph: the repository linked
    when known, else the .zip."""
    return METHOD_NOTE + "\n\n" + (pubpeer_repo_closing(repo_url, model) if repo_url else ATTACH_CLOSING)


_MODEL_NAME = re.compile(r"\bClaude (Opus|Sonnet|Haiku|Fable) (\d+(?:\.\d+)?)\b")


def repo_model(repo: Path | None) -> str:
    """The AI model(s) that wrote a reproduction repository, from its commit
    trailers ("Co-Authored-By: Claude Opus 5.5 ...") and README, e.g.
    "Claude Opus 5.5", or "Claude Sonnet 5.5 and Claude Opus 5.5"; "" when
    neither names one (Dan, 2026-12-12: say which model made the repo)."""
    if not repo or not repo.is_dir():
        return ""
    found: list[str] = []
    try:
        log = subprocess.run(["git", "-C", str(repo), "log", "--format=%b"], capture_output=True,
                             text=True, timeout=30).stdout
    except (OSError, subprocess.SubprocessError):
        log = ""
    readme = repo / "README.md"
    text = log + "\n" + (readme.read_text(encoding="utf-8", errors="replace") if readme.is_file() else "")
    for m in _MODEL_NAME.finditer(text):
        name = f"Claude {m.group(1)} {m.group(2)}"
        if name not in found:
            found.append(name)
    return " and ".join(found)


def pubpeer_repo_closing(repo_url: str, model: str = "") -> str:
    """The code paragraph linking the repository, in emails and PubPeer
    comments alike (Dan, 2026-12-11): one linked sentence and the note on the
    README's author, naming `model` (`repo_model`) when known. The webapp's
    `lib/draftLinks.ts` `repoClosing` writes the same."""
    who = f"an AI model, {model}" if model else "an AI model"
    return (f"[Code to reproduce these findings can be found in this Github repository]({repo_url}). "
            f"Note that the README.md in that repository, which contains more granular information, was written by {who}.")


def email_closing(repo_url: str, who: str, footer_lines: list[str], sign: str = "",
                  image: bool = False, copy: bool = False, model: str = "") -> str:
    """The fixed end of every email, after the model's text: where the code
    is, the plan to post, the sign-off and the sender's footer. The sign-off
    is `sign` (the "Name in emails" setting) when set, else the sender's
    first name. The code paragraph links the repository when its URL is
    known, else says the code is attached as a .zip (`repo_closing`). An image email offers the annotated figure; a copy-paste email
    adds nothing (its cells are in the reviewer's screenshot)."""
    first = " ".join(sign.split()) or ((who or "").split() or ["[Your name]"])[0]
    parts = []
    if image:
        parts.append(IMAGE_CLOSING)
    elif not copy:  # a copy-paste email shows its cells in a screenshot
        parts.append(repo_closing(repo_url, model))
    parts.append(CLOSING_PLAN)
    parts.append("\n".join(["Best regards,", f"-- {first}", *footer_lines]))
    return "\n\n".join(parts)


# A PubPeer comment from the email (Dan, 2026-12-07): the email's text as it
# is, without the greeting, the opening citation (the comment sits on the
# article's page), the plan to post and the sign-off, in Markdown: code as a
# fenced block (```python ... ```) and the repository sentence as a link.


def _code_lang(code: str) -> str:
    # Python first when it imports or calls NumPy: its comments often name
    # the MATLAB call it mirrors ("same stream as MATLAB rng('default')").
    if re.search(r"^\s*(import|from)\s+\w|\bnp\.", code, re.M):
        return "python"
    if re.search(r"<-|\bset\.seed\(|\brnorm\(|\brunif\(", code):
        return "r"
    if re.search(r"^\s*%|\brng\(|\brandn?\(\s*\d|;\s*(%|$)", code, re.M):
        return "matlab"
    if re.search(r"\bimport\b|\bnp\.|^\s*#|\bdef\b", code, re.M):
        return "python"
    if re.search(r"^\s*set seed\b|\brnormal\(|\bruniform\(", code, re.M):
        return "stata"
    return ""


LANGUAGE_NAMES = {"python": "Python", "r": "R", "matlab": "MATLAB", "stata": "Stata"}
_CODE_INTRO = re.compile(r"^The code to reproduce\b")


def name_code_language(text: str) -> str:
    """"The code to reproduce ..." becomes "The Python code to reproduce ..."
    (R, MATLAB, Stata) when the paragraph right after it is a code block, an
    indented one (email) or a fence (Markdown), whose language `_code_lang`
    can tell (Dan, 2026-12-11). Anything else is left as it is."""
    paras = re.split(r"(\n\s*\n)", text)
    blocks = [i for i in range(0, len(paras), 2)]
    for k, i in enumerate(blocks[:-1]):
        p = paras[i]
        if not _CODE_INTRO.match(p.strip()):
            continue
        nxt = paras[blocks[k + 1]]
        lines = nxt.split("\n")
        fence = re.match(r"\s*```(\w*)\s*$", lines[0])
        if fence:
            lang = fence.group(1).lower() or _code_lang("\n".join(lines[1:]))
        elif all(re.match(r"( {4}|\t)", l) or not l.strip() for l in lines):
            lang = _code_lang("\n".join(re.sub(r"^( {4}|\t)", "", l) for l in lines))
        else:
            continue
        if lang in LANGUAGE_NAMES:
            paras[i] = re.sub(r"^(\s*)The code\b", rf"\1The {LANGUAGE_NAMES[lang]} code", p, count=1)
    return "".join(paras)


# A PubPeer comment asks the authors only (Dan, 2026-12-11): "I ask the
# editors to assess this matter, and the authors to clarify ..." becomes
# "I ask the authors to clarify ...".
_ASK_EDITORS = re.compile(r"^I ask the editors to assess this matter, and the (authors?) to\b")


def ask_authors_only(paragraph: str) -> str:
    return _ASK_EDITORS.sub(r"I ask the \1 to", paragraph)


def pubpeer_from_email(main: str, citation_plain: str = "", repo_url: str = "",
                       image: bool = False, copy: bool = False, model: str = "") -> str:
    """The PubPeer comment (Markdown) made from an email's main text (its
    body before the fixed closing)."""
    out = []
    for p in re.split(r"\n\s*\n", main.strip()):
        lines = p.split("\n")
        if not p.strip():
            continue
        if re.match(r"\s*(dear|hi|hello)\b", lines[0], re.I) and len(lines) == 1:
            continue  # the greeting
        if citation_plain and p.strip() == citation_plain.strip() or re.match(r"I am writing about\b", p.strip()):
            continue  # the opening citation: the comment is on the article's page
        if all(re.match(r"( {4}|\t)", l) or not l.strip() for l in lines):
            code = "\n".join(re.sub(r"^( {4}|\t)", "", l) for l in lines)
            out.append(f"```{_code_lang(code)}\n{code}\n```")
            continue
        p = drop_on_request_availability(ask_authors_only(p))
        if p.strip():
            out.append(p)
    out = [join_code_blocks("\n\n".join(out))] if out else out
    if not (image or copy):
        out.append(METHOD_NOTE)
        out.append(pubpeer_repo_closing(repo_url, model) if repo_url else "The code to reproduce these findings is available on request.")
    return "\n\n".join(out).strip()


_ASK = re.compile(r"I ask the (editors|authors)\b", re.I)


def finding_from_email(main: str, citation_plain: str = "") -> str:
    """The finding alone, in Markdown, from an email's main text: no greeting,
    no opening citation, no paragraph asking the editors and authors, no
    sentence about where the code is. Code is a fenced block that names its
    language (```matlab), which the findings website colours. This is the
    text of the finding's card on the website (Dan, 2026-12-10)."""
    md = pubpeer_from_email(main, citation_plain, image=True)  # image: no code paragraph is added
    return "\n\n".join(p for p in md.split("\n\n") if not _ASK.match(p.strip())).strip()


SEED42_NOTE = "A seed of 42 is commonly used, especially in Python code tutorials."
_OLD_SEED42_NOTES = ("Seed 42 is a standard seed value used in Python codes.",)
_SEED42 = re.compile(r"\bseed\s*\(\s*42\b|\bseeds?\s+(?:of\s+|=\s*)?42\b"
                     r"|RandomState\(\s*42\s*\)|default_rng\(\s*42\s*\)", re.I)
# The sentence must be about the values coming from that seed, not, say, a
# bootstrap the paper seeded with 42 that has nothing to do with the finding.
_SEED42_CLAIM = re.compile(r"match|generat|draw|reproduc|stream|produc|equal", re.I)


_ABBREV = {"fig", "figs", "eq", "eqs", "no", "vs", "e.g", "i.e", "ref", "refs", "al", "approx", "tab", "sec"}


def _sentence_end(line: str, at: int) -> int | None:
    """Index just past the full stop ending the sentence that runs through
    `at` ("Fig. 5" and "e.g." do not end one), or None at end of line."""
    for m in re.finditer(r"[.!?](?=\s+[A-Z0-9(\"]|\s*$)", line[at:]):
        word = re.search(r"([A-Za-z.]+)$", line[:at + m.start()])
        if m.group() == "." and word and word.group(1).lower().rstrip(".") in _ABBREV:
            continue
        return at + m.end()
    return None


# One code block, not two (Dan, 2026-12-11): code blocks with only blank
# lines between them are joined, unless they are in different languages.
def _same_lang(a: str, b: str) -> bool:
    return not a or not b or a == b


def join_code_blocks(text: str) -> str:
    """Join adjacent code blocks: indented paragraphs (an email) separated by
    blank lines only, and ```fenced``` blocks (PubPeer Markdown) likewise.
    Blocks in different languages, or with text between them, stay apart."""
    # indented paragraphs
    parts = re.split(r"(\n[ \t]*\n)", text)
    def indented(p: str) -> bool:
        return bool(p.strip()) and all(re.match(r"( {4}|\t)", l) or not l.strip() for l in p.split("\n"))
    def lang(p: str) -> str:
        return _code_lang("\n".join(re.sub(r"^( {4}|\t)", "", l) for l in p.split("\n")))
    i = 0
    while i + 2 < len(parts):
        if indented(parts[i]) and indented(parts[i + 2]) and _same_lang(lang(parts[i]), lang(parts[i + 2])):
            parts[i:i + 3] = [parts[i] + "\n" + parts[i + 2]]
        else:
            i += 2
    text = "".join(parts)
    # fenced blocks
    lines = text.split("\n"); segs: list[list] = []  # [kind, lang, lines]
    fence = None
    for l in lines:
        m = re.match(r"^```(\w*)\s*$", l)
        if fence is None and m:
            fence = ["fence", m.group(1), []]
        elif fence is not None and re.match(r"^```\s*$", l):
            segs.append(fence); fence = None
        elif fence is not None:
            fence[2].append(l)
        elif segs and segs[-1][0] == "text":
            segs[-1][2].append(l)
        else:
            segs.append(["text", "", [l]])
    if fence is not None:  # unclosed: leave the text as it is
        return text
    out: list[list] = []
    for s in segs:
        if (s[0] == "fence" and len(out) >= 2 and out[-1][0] == "text" and not "".join(out[-1][2]).strip()
                and out[-2][0] == "fence" and _same_lang(out[-2][1] or _code_lang("\n".join(out[-2][2])),
                                                        s[1] or _code_lang("\n".join(s[2])))):
            out.pop(); out[-1][1] = out[-1][1] or s[1]; out[-1][2] += s[2]
        else:
            out.append(s)
    return "\n".join("\n".join([f"```{s[1]}", *s[2], "```"]) if s[0] == "fence" else "\n".join(s[2]) for s in out)


# Not mentioned (Dan, 2026-12-11): a Data Availability Statement offering the data on request.
_ON_REQUEST = re.compile(r"[ \t]*The Data Availability Statement says the data are available\b[^.\n]*\brequest\b[^.\n]*\.")


def drop_on_request_availability(text: str) -> str:
    """`text` without the sentence saying the Data Availability Statement
    offers the data on request; a paragraph left empty goes too."""
    if not _ON_REQUEST.search(text):
        return text
    return re.sub(r"\n[ \t]*\n([ \t]*\n)+", "\n\n", _ON_REQUEST.sub("", text)).strip("\n")


def add_seed42_note(body: str) -> str:
    """After the first prose sentence saying the values come from seed 42,
    add `SEED42_NOTE` (Dan's wording). Code lines (indented or fenced) are
    skipped; a body that already has the note is returned unchanged, and
    an earlier wording of it is replaced."""
    for old in _OLD_SEED42_NOTES:
        body = body.replace(old, SEED42_NOTE)
    if SEED42_NOTE in body:
        return body
    lines = body.split("\n")
    fenced = False
    for i, line in enumerate(lines):
        if line.lstrip().startswith("```"):
            fenced = not fenced
            continue
        if fenced or line.startswith(("    ", "\t")):
            continue
        m = _SEED42.search(line)
        if not m:
            continue
        end = _sentence_end(line, m.end())
        start = max(line.rfind(". ", 0, m.start()) + 1, 0)
        stop = end if end is not None else len(line)
        if not _SEED42_CLAIM.search(line[start:stop]):
            continue
        if end is not None:
            lines[i] = line[:stop] + " " + SEED42_NOTE + line[stop:]
        else:
            lines[i] = line.rstrip() + ("" if line.rstrip().endswith((".", ":")) else ".") + " " + SEED42_NOTE
        return "\n".join(lines)
    return body


def strip_closing(body: str) -> str:
    """Drop a closing or signature the model wrote anyway (from a line like
    "Best regards," on), so the fixed one is not doubled."""
    lines = body.rstrip().split("\n")
    for i, line in enumerate(lines):
        if re.match(r"\s*(best|kind|warm)?\s*(regards|wishes)|\s*(sincerely|thank you|thanks)[,.!]?\s*$", line, re.I) \
                and i >= len(lines) - 4:
            return "\n".join(lines[:i]).rstrip()
    return body.rstrip()


def place_citation(body: str, sentence: str) -> str:
    """Make sure the body says `sentence` as its own paragraph, right after
    the greeting: the model is asked to, and this puts it there when it did
    not (or reworded it)."""
    if not sentence or sentence in body:
        return body
    paras = body.split("\n\n")
    # Drop a paragraph the model wrote in its place ("I am writing about ...").
    paras = [p for p in paras if not p.strip().startswith("I am writing about")]
    at = 0
    while at < len(paras) and re.match(r"\s*(dear|hello|hi)\b", paras[at], re.I):
        at += 1
    return "\n\n".join(paras[:at] + [sentence] + paras[at:])


# ---------------------------------------------------------- the model calls

# The webapp's model setting is a `claude --model` alias; the API wants an id.
API_MODELS = {"opus": "claude-opus-5-5", "sonnet": "claude-sonnet-5-5"}
ANTHROPIC_ENV = DEFAULT_ENV_FILE
_API_MAX_TOKENS = 32_000
# Server-side web tools for the contact lookup (the CLI's WebSearch,WebFetch).
_WEB_TOOLS = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 10},
              {"type": "web_fetch_20260209", "name": "web_fetch", "max_uses": 15}]


def api_key(environ=None) -> str | None:
    """The Anthropic API key: the environment's, else the env file's
    (`anthropic_key`, shared with the `anthropic` LLM backend)."""
    return _shared_api_key(environ)


def _api_client():
    """An Anthropic client, or None (no key, or no `anthropic` package)."""
    key = api_key()
    if not key:
        return None
    try:
        import anthropic
    except ImportError:
        return None
    return anthropic.Anthropic(api_key=key, max_retries=2)


def _strict(schema):
    """The schema as structured outputs wants it: no extra keys anywhere."""
    if isinstance(schema, dict):
        out = {k: _strict(v) for k, v in schema.items()}
        if out.get("type") == "object":
            out.setdefault("additionalProperties", False)
        return out
    if isinstance(schema, list):
        return [_strict(v) for v in schema]
    return schema


def _json_object(text: str) -> dict | None:
    try:
        out = json.loads(text)
    except ValueError:
        m = re.search(r"\{.*\}", text, re.S)
        try:
            out = json.loads(m.group(0)) if m else None
        except ValueError:
            out = None
    return out if isinstance(out, dict) else None


def _run_api(client, prompt: str, system: str, model: str, web: bool, schema: dict,
             timeout_s: int) -> tuple[dict | None, str | None]:
    """One Messages API call returning a JSON object, or `(None, reason)`.
    API errors (billing, rate limit, auth, outage) are RAISED, so the caller
    can fall back to the CLI; a reply without the JSON is a returned reason."""
    kw: dict = {"model": API_MODELS.get(model, model), "max_tokens": _API_MAX_TOKENS,
                "system": system, "timeout": timeout_s}
    if web:
        # Structured outputs cannot be combined with the citations web
        # results carry, so the lookup asks for the JSON in words.
        kw["tools"] = _WEB_TOOLS
        prompt += ("\n\nWhen you are done, reply with ONLY a JSON object matching this "
                   "JSON schema, no other text:\n" + json.dumps(schema))
        kw["extra_body"] = {"output_config": {"effort": "medium"}}
    else:
        kw["extra_body"] = {"output_config": {
            "effort": "high", "format": {"type": "json_schema", "schema": _strict(schema)}}}
    messages: list = [{"role": "user", "content": prompt}]
    for _ in range(6):  # a long server-tool turn pauses; send it back to continue
        msg = client.messages.create(messages=messages, **kw)
        if msg.stop_reason != "pause_turn":
            break
        messages = [messages[0], {"role": "assistant", "content": [
            b.model_dump(exclude_none=True) for b in msg.content]}]
    if msg.stop_reason == "refusal":
        return None, "the model declined the request"
    if msg.stop_reason == "max_tokens":
        return None, "the model's reply was cut off (max_tokens)"
    texts = [b.text for b in msg.content if getattr(b, "type", "") == "text"]
    out = _json_object(texts[-1]) if texts else None
    if out is None and texts:
        out = _json_object("".join(texts))
    if out is None:
        return None, "the model did not return the JSON asked for"
    return out, None


def _run_model(prompt: str, system: str, model: str, tools: str, schema: dict,
               timeout_s: int, budget_usd: float, run_cli=None, api=None, api_only: bool = False,
               cli_only: bool = False) -> tuple[dict | None, str | None, str]:
    """The API first, the `claude -p` CLI when the API is not there or fails.
    Returns `(out, error, via)`; `via` says which ran, and why the CLI did.
    A test that hands in `run_cli` alone never reaches the API.

    `api_only` (automatic drafts: `draft_batch`, the screen's auto-draft) never
    falls back: no key or an API failure is the error, and the CLI is not run.
    A safety mechanism, Dan 2026-11-20: unattended drafting must not spend the
    Claude Code subscription.

    `cli_only` (the reviewer's "Claude Code CLI" drafting setting) never
    touches the API: the call goes straight to `claude -p`."""
    if cli_only and not api_only:
        out, err = _run_claude(prompt, system, model, tools, schema, timeout_s, budget_usd, run_cli)
        return out, err, "claude CLI (setting)"
    client = api if api is not None else (None if run_cli and not api_only else _api_client())
    why = "no API key" if client is None else ""
    if client is not None:
        try:
            out, err = _run_api(client, prompt, system, model, bool(tools), schema, timeout_s)
            return out, err, "API"
        except Exception as e:  # noqa: BLE001 -- any API failure falls back to the CLI
            why = _api_failure(e)
    if api_only:
        return None, f"{why} (API only: the claude CLI is not used for automatic drafts)", "API"
    out, err = _run_claude(prompt, system, model, tools, schema, timeout_s, budget_usd, run_cli)
    return out, err, f"claude CLI ({why})"


def _api_failure(e: Exception) -> str:
    status = getattr(e, "status_code", None)
    body = getattr(e, "body", None)
    detail = ""
    if isinstance(body, dict):
        err = body.get("error") if isinstance(body.get("error"), dict) else body
        detail = str(err.get("message") or err.get("type") or "")
    detail = detail or str(getattr(e, "message", "") or e)
    return (f"API {status}: " if status else "API: ") + detail[:200]


def _run_claude(prompt: str, system: str, model: str, tools: str, schema: dict,
                timeout_s: int, budget_usd: float, run_cli=None) -> tuple[dict | None, str | None]:
    """One `claude -p` call returning a JSON object, or `(None, reason)`."""
    argv = ["claude", "-p", "--model", model, "--tools", tools,
            "--append-system-prompt", system,
            "--permission-mode", "bypassPermissions",
            "--output-format", "json",
            "--json-schema", json.dumps(schema),
            "--max-budget-usd", str(budget_usd)]

    def default(a, text):
        # A scratch folder: no project CLAUDE.md or settings is read into it.
        with tempfile.TemporaryDirectory(prefix="email-draft-") as cwd:
            env = {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}
            return subprocess.run(a, input=text, capture_output=True, text=True,
                                  timeout=timeout_s, cwd=cwd, env=env)

    try:
        proc = (run_cli or default)(argv, prompt)
    except FileNotFoundError:
        return None, "the claude CLI is not on PATH"
    except subprocess.TimeoutExpired:
        return None, f"the model call timed out ({timeout_s}s)"
    if proc.returncode != 0:
        return None, f"claude exited {proc.returncode}: {(proc.stderr or proc.stdout or '')[:300]}"
    try:
        envelope = json.loads(proc.stdout)
    except ValueError:
        envelope = {"result": proc.stdout}
    if isinstance(envelope, dict) and envelope.get("is_error"):
        return None, f"the model call failed: {str(envelope.get('result') or envelope.get('subtype'))[:300]}"
    out = envelope.get("structured_output") if isinstance(envelope, dict) else None
    if not isinstance(out, dict):
        text = str(envelope.get("result") if isinstance(envelope, dict) else envelope or "")
        m = re.search(r"\{.*\}", text, re.S)
        try:
            out = json.loads(m.group(0)) if m else None
        except ValueError:
            out = None
    if not isinstance(out, dict):
        return None, "the model did not return the JSON asked for"
    return out, None


_LOOKUP_SYSTEM = """You find the email addresses to write to about a
concern with a published article. Use web search and fetch pages to read
them. Rules, non-negotiable:
- Only report an address you have READ on a web page, and give that page's
  URL as source_url. The address must appear on that page as written.
- Never construct, guess or complete an address from a name or a domain
  pattern. An address you did not read is left out.
- Prefer the journal's and publisher's own pages (editorial board, contact,
  "publication ethics" / "research integrity" pages) and the editor's
  institutional page.
- At most 6 contacts. Fewer is fine; none is fine."""

_CONTACT_SCHEMA = {
    "type": "object",
    "properties": {
        "contacts": {"type": "array", "items": {
            "type": "object",
            "properties": {
                "name": {"type": "string"},
                "role": {"type": "string", "enum": [
                    "handling editor", "editor-in-chief", "editorial office",
                    "research integrity", "other"]},
                "email": {"type": "string"},
                "source_url": {"type": "string"},
            },
            "required": ["name", "role", "email", "source_url"]}},
        "notes": {"type": "string"},
    },
    "required": ["contacts"],
}


def _lookup_prompt(facts: dict, want_journal: bool) -> str:
    asks = []
    if facts.get("handling_editor"):
        asks.append(f"- the handling (academic) editor of this article, {facts['handling_editor']}, "
                    "as named in the article: their email address (role \"handling editor\");")
    if want_journal:
        asks += ["- the journal's editor-in-chief (or chief editors) and the editorial office "
                 "(roles \"editor-in-chief\", \"editorial office\");",
                 "- the publisher's research-integrity / publication-ethics contact for this "
                 "journal (role \"research integrity\")."]
    return "\n".join([
        "Find these contacts:",
        *asks,
        "",
        "The article:",
        f"- title: {facts.get('title')}",
        f"- DOI: {facts.get('doi')} (https://doi.org/{facts.get('doi')})",
        f"- journal: {facts.get('journal')}",
        f"- ISSN: {', '.join(facts.get('issns') or []) or 'unknown'}",
        f"- publisher: {facts.get('publisher') or 'unknown'}",
        f"- year: {facts.get('year') or 'unknown'}",
    ])


# ------------------------------------------------- checking an address's page

_CF_EMAIL = re.compile(r'data-cfemail="([0-9a-fA-F]+)"')


def _cf_decode(hexstr: str) -> str:
    """Cloudflare's email protection: the first byte is the XOR key."""
    try:
        data = bytes.fromhex(hexstr)
        return "".join(chr(b ^ data[0]) for b in data[1:])
    except ValueError:
        return ""


def page_addresses(page: str) -> set[str]:
    """Every address a page shows, including `name [at] host [dot] org`
    spellings, HTML entities, mailto links and Cloudflare-protected ones."""
    text = html.unescape(page)
    text = re.sub(r"\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\})\s*", "@", text, flags=re.I)
    text = re.sub(r"\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\})\s*", ".", text, flags=re.I)
    found = {a.lower().rstrip(".") for a in ADDRESS.findall(text)}
    found |= {_cf_decode(h).lower() for h in _CF_EMAIL.findall(page)}
    return {a for a in found if a}


def fetch_page(url: str) -> str:
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) metascience-email-check/1.0",
        "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        return resp.read(4_000_000).decode("utf-8", errors="replace")


def check_contacts(contacts: list[dict], fetch=None) -> list[dict]:
    """Mark each contact `verified` when its address is on its source page."""
    fetch = fetch or fetch_page
    pages: dict[str, set[str] | str] = {}
    out = []
    for c in contacts:
        email = str(c.get("email") or "").strip().lower()
        url = str(c.get("source_url") or "").strip()
        row = {"name": str(c.get("name") or "").strip(), "role": str(c.get("role") or "other"),
               "email": email, "source_url": url, "verified": False, "check": ""}
        if not ADDRESS.fullmatch(email):
            continue
        if not re.match(r"https?://", url):
            row["check"] = "no source page given"
        else:
            if url not in pages:
                try:
                    pages[url] = page_addresses(fetch(url))
                except Exception as e:  # noqa: BLE001 -- any fetch failure is "unchecked"
                    pages[url] = f"the source page could not be read ({str(e)[:120]})"
            got = pages[url]
            if isinstance(got, str):
                row["check"] = got
            elif not got:
                # A bot wall (a CAPTCHA page, a 'checking your browser' page)
                # shows no address at all: that is unchecked, not absent.
                row["check"] = "the source page could not be checked (it shows no addresses; it may be blocked)"
            elif email in got:
                row["verified"] = True
                row["check"] = "address found on the source page"
            else:
                row["check"] = "address NOT found on the source page"
        out.append(row)
    return out


# ------------------------------------------------------ the journal contacts

def journal_key(facts: dict) -> str:
    issns = sorted(i for i in facts.get("issns") or [] if i)
    if issns:
        return "issn:" + issns[0]
    return "journal:" + re.sub(r"[^a-z0-9]+", " ", str(facts.get("journal") or "").lower()).strip()


def cached_contacts(contacts_file: Path, key: str, now: datetime | None = None) -> dict | None:
    entry = (_read_json(contacts_file) or {}).get(key)
    if not isinstance(entry, dict):
        return None
    try:
        at = datetime.strptime(str(entry.get("looked_up_at")), "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None
    return entry if (now or _now()) - at < CONTACTS_MAX_AGE else None


def store_contacts(contacts_file: Path, key: str, entry: dict) -> None:
    # Drafts run in parallel (`draft_batch`): the read-modify-write is done
    # under a lock, or two journals looked up at once lose one entry.
    contacts_file.parent.mkdir(parents=True, exist_ok=True)
    with open(contacts_file.with_name(f".{contacts_file.name}.lock"), "w") as lock:
        try:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        except ImportError:  # Windows: no lock, as before
            pass
        data = _read_json(contacts_file) or {}
        data[key] = entry
        _write_json(contacts_file, data)


def find_contacts(facts: dict, contacts_file: Path, model: str = LOOKUP_MODEL,
                  run_cli=None, fetch=None, api=None, api_only: bool = False,
                  cli_only: bool = False) -> tuple[list[dict], str]:
    """The journal's contacts (cached) plus the article's handling editor.
    Returns `(contacts, note)`; raises nothing."""
    key = journal_key(facts)
    hit = cached_contacts(contacts_file, key)
    want_journal = hit is None
    want_editor = bool(facts.get("handling_editor"))
    journal_rows = list(hit["contacts"]) if hit else []
    editor_rows: list[dict] = []
    note = f"journal contacts from the cache ({hit['looked_up_at'][:10]})" if hit else ""
    if want_journal or want_editor:
        out, err, via = _run_model(_lookup_prompt(facts, want_journal), _LOOKUP_SYSTEM, model,
                                   "WebSearch,WebFetch", _CONTACT_SCHEMA, _LOOKUP_TIMEOUT_S, 3.0,
                                   run_cli, api, api_only, cli_only)
        if err:
            return journal_rows, (note + "; " if note else "") + f"lookup failed via {via}: {err}"
        rows = check_contacts([c for c in out.get("contacts") or [] if isinstance(c, dict)], fetch)
        editor_rows = [r for r in rows if r["role"] == "handling editor"]
        if want_journal:
            journal_rows = [r for r in rows if r["role"] != "handling editor"]
            store_contacts(contacts_file, key, {
                "journal": facts.get("journal"), "issns": facts.get("issns"),
                "looked_up_at": _iso(_now()), "model": model, "via": via,
                "contacts": journal_rows, "notes": str(out.get("notes") or "")[:600]})
            note = f"journal contacts looked up now ({len(journal_rows)} found)"
        if want_editor:
            note += f"; handling editor {facts['handling_editor']}: " + (
                "address found" if editor_rows else "no address found")
    seen, merged = set(), []
    for r in editor_rows + journal_rows:
        if r["email"] not in seen:
            seen.add(r["email"])
            merged.append(r)
    return merged, note


# Springer Nature journals: the publisher's research-integrity address is
# always a recipient, ticked (Dan, 2026-12-11), whatever the lookup found.
SPRINGER_NATURE_ETHICS = "ethics.reporting@springernature.com"
SPRINGER_NATURE_PREFIXES = ("10.1038/", "10.1007/", "10.1186/", "10.1057/", "10.1245/")
_SPRINGER_NATURE_NAME = re.compile(r"springer|nature publishing|nature portfolio|biomed central|\bBMC\b|palgrave", re.I)


def is_springer_nature(facts: dict) -> bool:
    doi = str(facts.get("doi") or "").strip().lower()
    return doi.startswith(SPRINGER_NATURE_PREFIXES) or bool(_SPRINGER_NATURE_NAME.search(str(facts.get("publisher") or "")))


def with_publisher_contacts(to: list[dict], facts: dict) -> list[dict]:
    """`to` with Springer Nature's ethics address for its journals: marked
    verified (so ticked), once."""
    if not is_springer_nature(facts):
        return to
    row = {"name": "Springer Nature research integrity (ethics reporting)", "role": "research integrity",
           "email": SPRINGER_NATURE_ETHICS, "source_url": "", "verified": True,
           "check": "Springer Nature's research-integrity address, always included for its journals"}
    rest = [c for c in to if str(c.get("email") or "").strip().lower() != SPRINGER_NATURE_ETHICS]
    return rest + [{**row, **{k: v for k, v in next((c for c in to if c not in rest), {}).items()
                              if k in ("name", "source_url")}, "verified": True}]


SPRINGER_NATURE_TEAM = "Springer Nature Research Integrity Team"


def greet_springer_ethics(body: str) -> str:
    """The greeting names the Springer Nature Research Integrity Team, after
    the first addressee (Dan, 2026-12-11): "Dear Nature Communications
    Editorial Office, Springer Nature Research Integrity Team, and author Dr.
    Claudio Luchinat,". A greeting naming it already gets the full name."""
    first, sep, rest = body.partition("\n")
    m = re.match(r"(\s*Dear\s+)(.*?),\s*$", first, re.I)
    if not m:
        return body
    who = m.group(2)
    if re.search(r"springer nature research integrity", who, re.I):
        who = re.sub(r"(the\s+)?springer nature research integrity(\s+(team|group))?", SPRINGER_NATURE_TEAM, who, flags=re.I)
        return m.group(1) + who + "," + sep + rest
    a = re.search(r",?\s+and\s+(authors?\b.*)$", who) or re.match(r"()(authors?\b.*)$", who)
    editors_text, author = (who[:a.start()], a.group(a.lastindex)) if a else (who, "")
    # Commas only: "and" is also inside names ("Surgery and Research").
    editors = [e for e in re.split(r",\s*(?:and\s+)?", editors_text) if e.strip()]
    items = editors[:1] + [SPRINGER_NATURE_TEAM] + editors[1:] + ([author] if author else [])
    line = items[0] if len(items) == 1 else (" and ".join(items) if len(items) == 2
                                             else ", ".join(items[:-1]) + ", and " + items[-1])
    return m.group(1) + line + "," + sep + rest


# --------------------------------------------------------------- the draft

_RULES = """- Describe inconsistencies, never intent. Banned words: fabricated,
  fabrication, fraud, fraudulent, manipulated, manipulation, misconduct,
  fake. Keep the strength of language within what the findings state;
  provisional findings stay provisional, and an innocent explanation the
  notes give (e.g. simulated data disclosed elsewhere) is mentioned.
- Do not mention a Data Availability Statement that offers the data on
  request.
- State what was found with its numbers (which figure or table, how many
  values, what they match). Quote the paper only where a few words settle a
  point.
- Name figures and tables by their labels only, never with page numbers:
  "Fig. 8(b), Fig. 9(a)-(c), the box plots of Fig. 4", not "Fig. 8(b)
  (page 25)". Leave out page numbers even when the notes give them.
- When you name a supplementary or source-data file, put its exact file
  name in parentheses right after it, e.g. "In the Source Data workbook
  (41467_2022_31772_MOESM4_ESM.xlsx), ...". Take the name from
  SUPPLEMENTARY FILES or the notes; never invent one, and leave the
  parentheses out when no file name is given for it.
- Show the code that generates the numbers, taken from the reproduction
  scripts or README given (never invented beyond what they show): the
  seed, the generator calls, the scaling and rounding, with a short comment
  on each line saying which column or value it makes (e.g. `% column
  "Unrectified 10 Vpp"`). Write it as a clear, procedural walk-through, as
  simple as possible: the steps in the order the draws are made, one step
  per line or short group, plain loops and named constants rather than
  clever one-liners or helper functions (Dan, 2026-12-12). Give it IN FULL
  when it is about 150 lines or fewer:
  every call that draws from the generator, in order, so the block runs
  as shown and reproduces the values. Never replace draws with a comment
  such as "# pain and swelling: stream 540-719" -- skipped draws shift
  everything after them. Only when the full code is over about 150 lines, keep
  the lines that show the method and replace the repetitive rest with one
  comment line saying what is left out (e.g. `% ... 17 more columns`), so
  the block stays at about 150 lines or fewer. Introduce
  it with a sentence such as "The MATLAB code to reproduce the columns looks
  like this:", naming its language (Python, R, MATLAB, Stata). Indent each code line by four spaces, with a blank line before
  and after the block and none inside it. The code does not count towards
  the word limit.
- Name the generator and seed in the prose: e.g. "all 20 output-voltage
  columns match numbers generated by MATLAB's default random number
  generator after setting the seed to zero with rng(0)".
- After the code, say how the paper describes these values, quoting its
  words (e.g. "N = 32 measurements of independent piezoelectric
  element"), and whether the paper says anywhere that they were simulated;
  when the notes give no such statement, say you found none and that the
  text and caption present them as measurements.
- When the notes report that the paper's own reported statistics were
  recomputed from the matched values (means, SDs, correlations, Cronbach's
  alpha, test statistics, p-values, n; e.g. a README's checks.py results),
  say so in one or two sentences after the paragraph on how exactly the
  values match: which reported tables, figures or numbers are reproduced
  from these values and how closely (e.g. "The means, SDs and Cronbach's
  alphas in Tables 2-4 are recomputed exactly from this file."), and name
  any reported numbers the notes say do not follow from them. Mention what
  the notes say was not recomputed only if they say it. Take this only from
  the notes; leave it out when they do not report such a check. This
  sentence does not count towards the word limit.
- Then, when PAPER TEXT is given, end the finding with a paragraph of its
  own (a blank line before it; in an email it is the paragraph just before
  the one asking the editors and authors), of one to three sentences, on
  what these values are used for in the paper: which result, comparison or conclusion
  the paper draws from them, in the paper's own terms (e.g. "These values
  underlie Fig. 4, which the paper presents as evidence that the change in
  propionate correlates with the change in VO2max; that correlation is one
  of the three findings listed in the abstract."). Say what the paper
  concludes from them, not just what the caption shows: the result or claim
  the paper's text or abstract ties to that figure, table or file, quoting
  a few of its words where that settles it. Do not repeat what the
  paragraph before already said about how the paper describes the values.
  Take every statement from PAPER TEXT; add no judgement of your own about
  how central or important the result is ("the property on which the
  architecture is built"). Never say a conclusion is wrong, invalid,
  unsupported or in doubt, and do not guess: only when the paper text
  really does not show what the values are used for (e.g. a table of
  participant demographics that no result is drawn from), leave this
  paragraph out.
  When the matched values sit in several figures or tables with different
  uses, cover them all in this paragraph by grouping them
  (e.g. "Figs. 3J-K and 4H-I are the survival curves behind the paper's
  claim that high X expression predicts shorter survival; Fig. 5C is a
  validation cohort for the same claim."), most central use first; do not
  write a sentence per panel.
  This paragraph does not count towards the word limit.
- Open the finding with ONE sentence that carries the whole claim: where the
  values are, how many, and which generator and seed they match. The next
  sentence says how exactly they match (e.g. "All 440 of 440 dot
  coordinates agree within 0.003 pt.").
- Do not say how the match was found (a screen, a detector, automated
  comparison) or that a person checked it. Where the notes report that the
  values reproduce, state that result plainly, with its numbers; call the
  finding provisional only when the notes do.
- The finding (everything after the opening sentence about the article and
  before the paragraph asking the editors and authors) is also shown on a
  public web page, so write it without "I", "we" or "you": "No statement
  that they were simulated was found; the text and caption present them as
  measurements", not "I found no statement".
The reviewer's notes (triage note, repository README) are the reviewed
account: where they and the raw findings differ, follow the notes."""

_SYSTEM = {
    "email": """You draft one short email from a research-integrity
reviewer to a journal's editors, with the article's authors in copy.
Rules, non-negotiable:
- Very concise and to the point: 120-200 words in the body, not counting
  the code. No filler, no
  flattery, no background on what the reviewer's project is.
- After the greeting, the first paragraph is the OPENING SENTENCE given,
  word for word and on its own. Do not name the article again after it.
- Ask the editors and authors in this form: "I ask the editors to assess
  this matter, and the authors to clarify how these values were obtained
  and to share any relevant raw data and code behind these figures." (say
  "tables" or "figures and tables" instead of "figures" when that fits).
- Greet the editors (by name when given) and the authors in ONE greeting
  line with "Dear" said once, at the start -- never repeat "dear" ("dear
  editors, and dear authors"). Name the CORRESPONDING AUTHORS given, after
  "author" (one) or "authors" (several), e.g. "Dear Frontiers in Medicine
  Editorial Office, Frontiers Research Integrity, and author Hong Chen," or
  "Dear Science Advances Editorial Office and authors Wenru Su and Yehong
  Zhuo,". Only when no name is given: "..., and authors,".
- END with the paragraph asking the editors and authors. Write NO sentence
  about where the code is, no plan to post, no closing ("Best regards") and
  no signature: a fixed closing with all of these is added after your text.
- Plain text, no markdown.
- The subject starts with "Question about". Default form: "Question about
  source data for Fig. 3e in \"<full article title>\"" (the title in double
  quotes), naming the figure(s) or
  table(s) concerned (e.g. "Figs. 5-7"). No accusations.
""" + _RULES,
    "pubpeer": """You draft one short PubPeer comment for a
research-integrity reviewer. PubPeer readers know the article (the comment
is posted on its page), so do not restate its title or DOI.
Rules, non-negotiable:
- Very concise and to the point: 80-180 words. No greeting, no sign-off, no
  filler, no background on what the reviewer's project is.
- Lead with the observation; then the evidence with its numbers; then a
  one-line invitation to the authors to clarify how these values were
  obtained and to share any relevant raw data and code.
- PubPeer markdown is fine: short paragraphs or a short bullet list. The
  subject field is unused: return an empty string for it.
- When a reproduction repository URL is given, link it in one line. When
  none is given, say the reproduction code is available on request.
""" + _RULES,
}

# Image findings have their own prompts (Dan, 2026-11-25): the issue is
# told in a sentence or two, the way a reviewer writes it on PubPeer, with
# none of the code and source-data rules above.
IMAGE_EXAMPLE = ("An image is apparently duplicated after being mirrored/flipped. In figure 3 the image "
                 "it is said to be from the \"test B group\" (zirconia-microgrooved implants) while in "
                 "figure 7 it is said to be from the \"test A\" group (zirconia implants).")

_IMAGE_RULES = """The text is about ONE image duplication, given as IMAGE FINDING:
panels that appear to show the same image. Describe it VERY briefly: one
to three sentences, at most 70 words. Example of the length and tone wanted:

    """ + IMAGE_EXAMPLE + """

- Say what is repeated (an image, a panel, part of a panel), how it
  matches when it is not a plain copy (mirrored/flipped, rotated by a
  clear angle such as 90 or 180 degrees, cropped, partly overlapping), and
  where: the figures and panels by their labels only, never with page
  numbers. Leave out small rotations (under about 10 degrees) and small
  changes of scale: they are measurement noise, not part of the finding.
- Then say what each copy is said to show, from its caption (the group,
  condition, sample, time point), quoting only the few words that name
  it (the "test B group"), never a whole caption sentence. When the
  PAPER TEXT defines that name, add the definition in parentheses, e.g.
  (zirconia-microgrooved implants). That contrast is the point. When the
  captions give no difference, just say the same image appears in both
  places.
- For a finding between two papers, name the other paper briefly (first
  author, year, journal) for the copy that is in it.
- Hedge as a reviewer would ("apparently", "appears to"). Describe the
  observation, never intent. Banned words: fabricated, fabrication, fraud,
  fraudulent, manipulated, manipulation, misconduct, fake.
- Nothing about how it was found: no detector, software, AI, scores,
  screening or review process, and no "checked by a person".
- The reviewer's decision and note are the reviewed account: follow the
  note where it differs from the detector's sentence, the screening or the
  adjudication text."""

_IMAGE_SYSTEM = {
    "email": """You draft one short email from a research-integrity
reviewer to a journal's editors, with the article's authors in copy, about
an apparent image duplication in the article.
Rules, non-negotiable:
- Three short paragraphs after the greeting and nothing else: the OPENING
  SENTENCE given, word for word and on its own; the description of the
  duplication (rules below); and this request: "I ask the editors to
  assess this matter, and the authors to clarify how these figures were
  prepared and to share the original, unprocessed images."
- Greet the editors (by name when given) and the authors in ONE greeting
  line with "Dear" said once. Name the CORRESPONDING AUTHORS given, after
  "author" (one) or "authors" (several), e.g. "Dear Professor Hermens, Bern
  Open Publishing editors, and author Hong Chen,". Only when no name is
  given: "..., and authors,".
- Write NO closing, no "Best regards" and no signature: a fixed closing is
  added after your text.
- Plain text, no markdown.
- The subject: "Question about Fig. 3 and Fig. 7 in \"<full article
  title>\"", naming the figures concerned. No accusations.
""" + _IMAGE_RULES,
    "pubpeer": """You draft one short PubPeer comment for a
research-integrity reviewer about an apparent image duplication. PubPeer
readers know the article (the comment is posted on its page), so do not
restate its title or DOI.
Rules, non-negotiable:
- The comment is the description of the duplication and nothing else: no
  greeting, no sign-off, no request to the authors, no mention of code or
  data. Plain sentences, no headings or bullet lists. The subject field is
  unused: return an empty string for it.
""" + _IMAGE_RULES,
}


# Copy-paste findings in supplementary data (repeated or near-repeated
# values): told with their numbers, no code, and a request for raw data.
_COPY_RULES = """The text is about values that appear to be copied within the
article's supplementary data, given as COPY-PASTE FINDINGS: groups of cells
with their file, sheet, cell addresses and values, the reviewer's notes, and
a verdict: "concerning" (the main finding) or "unclear" (secondary).
Style (Dan's edits, 2026-12-03): describe blocks, not cells; the reader sees
the cells in a screenshot.
- The main finding: say what repeats and where: the file (its exact name in
  parentheses, e.g. "the reference-gene Ct table (Table S2.xlsx, Sheet1)"),
  the rows of each copy and what each is headed in the table, in quotes
  (e.g. the block headed "Raw data for the Cold stress" (rows 17-20) and the
  block headed "Raw data for the Salt stress" (rows 24-27)).
- Give the counts only: how many values were compared, how many match
  exactly and to how many decimal places, and how many differ and how (e.g.
  "The other five differ in a single digit"). Do NOT list the values, the
  matching cells or example pairs.
- Right after the counts, put this line on its own, for the reviewer to
  replace with a screenshot: "[Screenshot: the matching blocks, with the
  cells that differ highlighted]". In the sentence before it, say the cells
  that differ are highlighted.
- Then one plain sentence on what the paper says the copies are (e.g. "The
  paper describes "Cold stress" and "Salt stress" as separate stress
  treatments."), from the paper text or the labels. Do not argue what would
  or would not be expected. When the paper text or notes give an innocent
  explanation (a shared control, the same data shown twice), say so.
- When the same pattern also appears in other sheets or files, say so in one
  sentence, naming them, without cells (e.g. "The same duplications appear
  on the cold- and salt-stress sheets as well; Sheet1 appears to compile
  data from those sheets.").
- Groups marked "unclear", and further concerning groups beyond the main
  one, get one short paragraph at the end of the description: how many other
  sets of duplicated numbers there are and where (file, sheet, rows), then
  "The significance of these duplications is unclear but I thought them
  worth mentioning." Leave this paragraph out when there are none.
- Leave out groups the reviewer judged benign.
- Name figures and tables by their labels only, never with page numbers.
- Hedge as a reviewer would ("appear to", "apparently"). Describe the
  observation, never intent. Banned words: fabricated, fabrication, fraud,
  fraudulent, manipulated, manipulation, misconduct, fake.
- No code, and nothing about how it was found: no detector, software, AI,
  scores, screening or review process.
- The reviewer's note (REVIEWER NOTE) is the reviewed account: follow it
  where it differs from the model review or the detector's fields."""

_COPY_SYSTEM = {
    "email": """You draft one short email from a research-integrity
reviewer to a journal's editors, with the article's authors in copy, about
values that appear to be copied in the article's supplementary data.
Rules, non-negotiable:
- Very concise: 120-220 words in the body. No filler, no flattery, no
  background on the reviewer's project.
- After the greeting, the first paragraph is the OPENING SENTENCE given,
  word for word and on its own. Do not name the article again after it.
- Then the description of the repeated values (rules below), then this
  request as the last paragraph: "I ask the editors to assess this matter,
  and the authors to clarify how these values were obtained and to share
  the original raw data behind the results described in their paper."
- Greet the editors and the authors in ONE greeting line with "Dear" said
  once. Name an editor only when TO gives a person; an office or mailbox
  (Editorial Support, Editorial Office) is "<Journal> editors". Name the
  CORRESPONDING AUTHORS given, after "author" (one) or "authors" (several),
  e.g. "Dear PeerJ editors and author Fenglan Zhang," or "Dear PeerJ editors
  and authors Fenglan Zhang and Xiumei Huang,"; only when no name is given,
  "Dear PeerJ editors and authors,".
- Write NO closing, no "Best regards" and no signature: a fixed closing is
  added after your text.
- Plain text, no markdown.
- The subject: "Question about source data for Table S2 in \"<full article
  title>\"", naming the table(s) or figure(s) concerned. No accusations.
""" + _COPY_RULES,
    "pubpeer": """You draft one short PubPeer comment for a
research-integrity reviewer about values that appear to be copied in the
article's supplementary data. PubPeer readers know the article (the comment
is posted on its page), so do not restate its title or DOI.
Rules, non-negotiable:
- 80-180 words. No greeting, no sign-off. Lead with the observation; then
  the evidence with its counts; then a one-line invitation to the authors
  to clarify how these values were obtained and to share the original raw
  data.
- PubPeer markdown is fine: short paragraphs or a short bullet list. The
  subject field is unused: return an empty string for it.
""" + _COPY_RULES,
}


# When the notes rule the concern out, the model says so in `declined` and
# no draft is saved: the pane shows the reason instead (Dan, 2026-12-09; a
# refusal had been saved as an email between the citation and the closing).
DECLINE_RULE = """
If the reviewer's notes rule the concern out (for example a triage
decision of "not reproducible", or a note that the match is chance or the
values are explained), do not write the text: put why in `declined`, in
one to three plain sentences, and leave `subject` and `body` empty.
Otherwise `declined` is an empty string."""

# The line that heads the finding's card on the findings website (Dan,
# 2026-12-10): asked of every draft, kept in the draft file as `one_line`.
ONE_LINE_RULE = """
Also give `one_line`: the finding in one plain sentence of at most 30
words, without "I" or "we" and with no full stop at the end, saying where
the values are and what they match, e.g. "The plotted dots of Figs. 2B, 4A
and 4B match numbers generated by MATLAB's randn after rng(123) and
rng(456)". Empty when you decline."""


# The card's figure (Dan, 2026-12-19): when the repository has figure overlays (the matched values
# drawn on the published figure), the card shows at least one, the most representative and useful.
OVERLAY_RULE = """
Also give `card_images`: when FIGURE OVERLAYS are listed, the overlays to
show under the finding on its web page, each as `file` (exactly as listed)
and `legend`: one plain sentence of at most 25 words saying what the marks
drawn on the figure mean (e.g. "Top: as published. Bottom: red rings are
values the generator reproduces, grey rings are not."), from the README and
the image; the layout is shown with the published figure above the marked
copy. The overlays to show under the finding on its web
page. When you can read files, open each listed image (its [image: path])
before choosing: its title states how many values agree. Pick one: the overlay that best shows the matched values on the
published figure, where the README reports the closest agreement (most
reproduced points or bars), preferring the figure the paragraph on what
the values are used for is about, and a full figure over a close-up.
Never pick one where most of the drawn values do not match. Add a second
only from a different figure that shows a different use of the values
(another result or claim), never another panel or a close-up of the same
figure; at most two, most important first. An empty list when none are listed or when you decline.
When the matched values are plotted in a figure, the finding says which
figure, and the paragraph on what the values are used for may quote a few
words of that figure's caption (in double quotes) when they say what the
figure shows better than a paraphrase; never a whole caption."""


def system_prompt(kind: str, image: bool = False, copy: bool = False) -> str:
    """The drafter's system prompt: the image prompts for an image finding,
    the copy-paste ones for copied supplementary values, else the
    source-data (RNG) ones; each ends with `DECLINE_RULE` and `ONE_LINE_RULE`."""
    return ((_IMAGE_SYSTEM if image else _COPY_SYSTEM if copy else _SYSTEM)[kind] + "\n" + DECLINE_RULE + ONE_LINE_RULE
            + ("" if (image or copy) else OVERLAY_RULE))


# One chosen overlay: its file name as listed, and a legend of at most about 25 words for its caption
# (what the marks and colours drawn on the figure mean).
CARD_IMAGE = {"type": "object", "properties": {"file": {"type": "string"}, "legend": {"type": "string"}},
              "required": ["file", "legend"]}

_DRAFT_SCHEMA = {
    "type": "object",
    "properties": {"subject": {"type": "string"}, "body": {"type": "string"},
                   "one_line": {"type": "string"}, "declined": {"type": "string"},
                   "card_images": {"type": "array", "items": CARD_IMAGE}},
    "required": ["subject", "body", "one_line", "declined", "card_images"],
}

# A refusal written into the body instead of `declined`.
_DECLINED_IN_BODY = re.compile(
    r"^\s*(?:No (?:email|PubPeer comment|comment|draft|message) (?:was|has been|is) (?:drafted|written)"
    r"|I (?:have not|haven't|did not|didn't|will not|won't) (?:drafted|draft|written|write)\b).*",
    re.I | re.M | re.S)


def declined_reason(out: dict) -> str:
    """Why the model would not draft, or "" when it drafted: its `declined`
    field, else a body that is only a refusal ("No email was drafted. ...")."""
    reason = " ".join(str(out.get("declined") or "").split())
    if reason:
        return reason
    m = _DECLINED_IN_BODY.search(str(out.get("body") or ""))
    return " ".join(m.group(0).split()) if m else ""


def overlay_line(o: dict) -> str:
    """One FIGURE OVERLAYS line of a prompt: the file, the README's caption and what it says before it."""
    line = f"- {o['file']}: {o.get('alt') or '(no caption in the README)'}" + (f" [image: {o['path']}]" if o.get("path") else "")
    return line + (f"\n  README just before it: {o['context']}" if o.get("context") else "")


def pick_card_images(chosen, overlays: list[dict], most: int = 2, fallback: bool = True) -> list[dict]:
    """The overlays the model chose for the card (`card_images`), as listed in `overlays`
    (`repo_overlays`); names not listed are dropped. At least one when there are any: the first
    listed when the model chose none, unless `fallback` is off (a model that looked at the images
    and chose none, e.g. because most marks in them do not match)."""
    by = {o["file"]: o for o in overlays}
    out: list[dict] = []
    for item in chosen if isinstance(chosen, list) else []:
        name = str(item.get("file") if isinstance(item, dict) else item).strip()
        o = by.get(name) or by.get("overlays/" + name.rsplit("/", 1)[-1])
        if o and all(x["file"] != o["file"] for x in out):
            legend = " ".join(str(item.get("legend") or "").split()) if isinstance(item, dict) else ""
            out.append({**o, **({"legend": legend} if legend else {})})
    return (out or (overlays[:1] if fallback else []))[:most]


def _clip(text: str, n: int) -> str:
    return text if len(text) <= n else text[:n] + "\n[... truncated]"


def draft_prompt(kind: str, facts: dict, to: list[dict], cc: list[str], who: str,
                 findings: dict | None, triage: str, readme: str, repo_url: str,
                 scripts: dict[str, str] | None = None, supplementary: list[str] | None = None,
                 image: dict | None = None, opening: str = "", copy: dict | None = None,
                 opening_is_article: bool = False, overlays: list[dict] | None = None) -> str:
    parts = [
        "Draft the email." if kind == "email" else "Draft the PubPeer comment.",
        "",
        "ARTICLE",
        json.dumps({k: facts.get(k) for k in ("title", "journal", "doi", "authors", "year",
                                              "handling_editor")}, ensure_ascii=False, indent=1),
        "",
    ]
    if kind == "email":
        parts += [
            "TO (editors): " + ("; ".join(f"{c.get('name') or '?'} ({c.get('role')})" for c in to) or "the editors"),
            "CC (authors): " + (", ".join(cc) or "none found")
            + (f"; corresponding: {', '.join(facts.get('corresponding') or [])}" if facts.get("corresponding") else ""),
            "CORRESPONDING AUTHORS (name them in the greeting): "
            + (", ".join(facts.get("corresponding_names") or []) or "no name known"),
            f"OPENING SENTENCE (verbatim, its own paragraph after the greeting): {citation(facts).get('plain', '')}",
        ]
    elif not (image or copy):  # an image or copy-paste comment mentions no code
        parts.append(f"REPRODUCTION REPOSITORY: {repo_url}" if repo_url
                     else "REPRODUCTION REPOSITORY: none -- say the code is available on request")
    if supplementary:
        parts += ["", "SUPPLEMENTARY FILES (exact file names): " + ", ".join(supplementary)]
    if triage.strip():
        parts += ["", "TRIAGE NOTE", _clip(triage.strip(), 8000)]
    if readme.strip():
        parts += ["", "REPOSITORY README", _clip(readme.strip(), _README_CHARS)]
    for name, text in (scripts or {}).items():
        parts += ["", f"REPRODUCTION SCRIPT {name}", text]
    if overlays:
        parts += ["", "FIGURE OVERLAYS (images in the repository: the matched values drawn on the published figure)"]
        parts += [overlay_line(o) for o in overlays]
    if copy and copy.get("note"):
        parts += ["", "REVIEWER NOTE (the reviewed account)", _clip(copy["note"].strip(), 8000)]
    if opening and not (image or copy):
        parts += ["", "PAPER TEXT (for what the matched values are used for in the paper; not to be summarised)",
                  opening]
    if (image or copy) and opening:
        label = ("PAPER TEXT (title, abstract, methods, every figure / table / supplementary caption and "
                 "data availability: for what the sheets, groups and conditions are; not to be summarised)"
                 if opening_is_article else
                 "PAPER TEXT (its opening, for what the groups and conditions are; not to be summarised)")
        parts += ["", label, opening]
    if image:
        parts += ["", "IMAGE FINDING (the duplication a person reviewed; the text is about this)",
                  _clip(json.dumps(image, indent=1, ensure_ascii=False, default=str), _FINDINGS_CHARS)]
    if copy:
        parts += ["", "COPY-PASTE FINDINGS (concerning groups first, then unclear ones; cells as file :: sheet!cell = value [column])",
                  _clip(json.dumps({k: v for k, v in copy.items() if k != "note"}, indent=1,
                                   ensure_ascii=False, default=str), _COPY_CHARS)]
    if findings and findings.get("findings"):
        parts += ["", "FINDINGS (structured)", _clip(json.dumps(findings, indent=1, default=str), _FINDINGS_CHARS)]
    return "\n".join(parts)


COPY_REVIEW_FILE = "copy_review.json"  # the model review an import writes (workbench.copy_issues)
COPY_NOTE_FILE = "REVIEW_NOTE.md"      # a person's note on the copy-paste finding
_COPY_CELLS = 40


def _archived_copy_run(paper_dir: Path, run_id: str) -> tuple[dict | None, Path | None]:
    """The imported copy-paste run from the project's `.analysis_runs` archive,
    and the project root that holds it."""
    if not re.fullmatch(r"[\w.-]{1,80}", run_id or ""):
        return None, None
    for root in (paper_dir.parent, paper_dir.parent.parent):
        doc = _read_json(root / ".analysis_runs" / "runs" / f"{run_id}.json")
        if isinstance(doc, dict):
            return doc, root
    return None, None


def _display_file(name) -> str:
    """`x.zip.contents/Raw data/Table S2.xlsx` -> `Table S2.xlsx (in x.zip, folder Raw data)`:
    the importer's unpacking path is not a name the authors know."""
    name = str(name or "")
    if ".zip.contents/" not in name:
        return Path(name).name or name
    archive, inner = name.split(".zip.contents/", 1)
    folder = str(Path(inner).parent)
    return (f"{Path(inner).name} (in {Path(archive).name}.zip"
            + (f", folder {folder})" if folder not in ("", ".") else ")"))


def _copy_cell(c: dict) -> str:
    v = c.get("value")
    where = f"{Path(str(c.get('file') or '').split('.zip.contents/')[-1]).name} :: {c.get('sheet')}!{c.get('cell')}"
    return f"{where} = {v!r}" + (f"  [{c.get('column')}]" if c.get("column") else "")


def _copy_group(g: dict) -> dict:
    """A detector group cut down for the drafter: its fields and cells."""
    out = {k: v for k, v in g.items()
           if not isinstance(v, (list, dict)) and k not in ("id", "severity", "adjusted_score")}
    for key in ("cells_a", "cells_b", "cells", "rows"):
        cells = [c for c in g.get(key) or [] if isinstance(c, dict)]
        if cells:
            out[key] = [_copy_cell(c) for c in cells[:_COPY_CELLS]]
            if len(cells) > _COPY_CELLS:
                out[key].append(f"... {len(cells) - _COPY_CELLS} more")
    for key in ("start_a", "start_b"):
        if isinstance(g.get(key), dict):
            out[key] = _copy_cell(g[key])
    if isinstance(g.get("pairs"), list):
        out["pairs"] = [f"{p.get('a')} = {p.get('value_a')!r} vs {p.get('b')} = {p.get('value_b')!r} ({p.get('match')})"
                        for p in g["pairs"][:_COPY_CELLS] if isinstance(p, dict)]
    return out


_CONTEXT_ABOVE, _CONTEXT_ROWS, _CONTEXT_COLS = 4, 16, 14


def _sheet_rows(path: Path, sheet, wanted: set[int]) -> dict[int, list[str]]:
    """The given 1-based rows of one sheet (xlsx) or file (csv/tsv), as text."""
    import csv
    out: dict[int, list[str]] = {}
    if not wanted:
        return out
    head = path.read_bytes()[:4]
    try:
        if head.startswith(b"PK"):
            import openpyxl
            # A handle, not the path: archived objects are named by hash, with
            # no .xlsx extension, which openpyxl refuses by name.
            handle = path.open("rb")
            book = openpyxl.load_workbook(handle, read_only=True, data_only=True)
            try:
                ws = book[sheet] if sheet in book.sheetnames else book.worksheets[0]
                for n, row in enumerate(ws.iter_rows(values_only=True), 1):
                    if n > max(wanted):
                        break
                    if n in wanted:
                        out[n] = ["" if v is None else str(v) for v in row[:_CONTEXT_COLS]]
            finally:
                book.close()
                handle.close()
        else:
            text = path.read_text(encoding="utf-8-sig", errors="replace").splitlines()
            delim = "\t" if text and text[0].count("\t") > text[0].count(",") else ","
            for n, row in enumerate(csv.reader(text, delimiter=delim), 1):
                if n > max(wanted):
                    break
                if n in wanted:
                    out[n] = row[:_CONTEXT_COLS]
    except Exception:  # noqa: BLE001 -- context is a help, never a reason to fail the draft
        return {}
    return out


def _copy_context(root: Path, run: dict, item: dict, g: dict) -> dict:
    """For each copy in a group, the rows just above it and its own rows (first
    columns only): the block's title, header and row labels, which the detector
    fields do not carry."""
    names = {f.get("name"): str(f.get("path") or "") for f in item.get("input_files") or [] if isinstance(f, dict)}
    out = {}
    for side, key in (("first copy", "cells_a"), ("second copy", "cells_b"), ("cells", "cells"), ("rows", "rows")):
        cells = [c for c in g.get(key) or [] if isinstance(c, dict) and isinstance(c.get("row"), int)]
        if not cells or (key in ("cells", "rows") and out):
            continue
        ref = names.get(cells[0].get("file"), "")
        aid = ref.rsplit("/", 1)[-1] if ref.startswith("__runs/") else ""
        art = (run.get("artifacts") or {}).get(aid) or {}
        sha = str(art.get("sha256") or "")
        path = root / ".analysis_runs" / "objects" / sha[:2] / sha
        if not re.fullmatch(r"[0-9a-f]{64}", sha) or not path.is_file():
            continue
        rows = sorted({c["row"] for c in cells})
        top = rows[0]
        wanted = set(range(max(1, top - _CONTEXT_ABOVE), top)) | set(rows[:_CONTEXT_ROWS - _CONTEXT_ABOVE])
        got = _sheet_rows(path, cells[0].get("sheet"), wanted)
        if got:
            out[side] = [f"row {n}: " + " | ".join(v for v in got[n]).rstrip(" |") for n in sorted(got)]
    return out


def copy_payload(paper_dir: Path, exclude: list[str] | None = None) -> dict | None:
    """The copy-paste findings to draft from, or None.

    Read from the paper's model review (`copy_review.json`) and its imported
    detector run: the groups the review judged concerning, then the unclear
    ones (marked by `verdict`, drafted as secondary),
    minus those a reviewer ruled out (`exclude` holds item ids such as
    `copy:<paper>:<hash>` or detector group ids). A person's note
    (`REVIEW_NOTE.md`) rides along as the reviewed account."""
    review_doc = _read_json(paper_dir / COPY_REVIEW_FILE)
    note_file = paper_dir / COPY_NOTE_FILE
    note = note_file.read_text(encoding="utf-8", errors="replace") if note_file.is_file() else ""
    review = review_doc.get("review") if isinstance(review_doc, dict) else None
    if not isinstance(review, dict):
        return {"note": note, "groups": []} if note.strip() else None
    verdicts = {str(g.get("id")): g for g in review.get("groups") or [] if isinstance(g, dict)}
    # Concerning groups are the finding; unclear ones ride along as secondary.
    wanted = [i for i, g in verdicts.items() if g.get("verdict") == "concerning"] \
        + [i for i, g in verdicts.items() if g.get("verdict") == "unclear"]
    run, root = _archived_copy_run(paper_dir, str(review_doc.get("detector_run") or ""))
    items = [it for it in (run or {}).get("items") or [] if isinstance(it, dict)]
    out = set(exclude or [])
    groups, files = [], []
    for gid in wanted:
        item = next((it for it in items if it.get("source_id") == gid), None)
        if gid in out or (item and item.get("id") in out):
            continue
        g = (item or {}).get("group")
        entry = {"id": gid, "verdict": verdicts[gid].get("verdict"),
                 "review": verdicts[gid].get("reason", "")}
        if isinstance(g, dict):
            entry["detector"] = _copy_group(g)
            context = _copy_context(root, run or {}, item or {}, g) if root else {}
            if context:
                entry["table_context (rows above each copy and its own rows, first columns)"] = context
            for key in ("cells_a", "cells_b", "cells", "rows"):
                for c in g.get(key) or []:
                    name = _display_file(c.get("file")) if isinstance(c, dict) and c.get("file") else ""
                    if name and name not in files:
                        files.append(name)
        groups.append(entry)
    if not groups and not note.strip():
        return None
    return {"review_summary": review.get("summary", ""), "groups": groups,
            "files": files, "detector_run": review_doc.get("detector_run"), "note": note}


def _repo_dir(paper_dir: Path) -> Path | None:
    for sub in sorted(paper_dir.iterdir()):
        if sub.is_dir() and not sub.is_symlink() and (sub / ".git").exists():
            return sub
    return None


def _supplementary_files(paper_dir: Path) -> list[str]:
    """The names of the paper's downloaded supplementary files, which the
    draft names in parentheses when it cites one."""
    d = paper_dir / "supplementary"
    if not d.is_dir():
        return []
    return sorted(f.name for f in d.iterdir() if f.is_file() and not f.name.startswith("."))[:60]


def _repo_readme(paper_dir: Path) -> str:
    repo = _repo_dir(paper_dir)
    f = repo / "README.md" if repo else None
    if f and f.is_file() and not f.is_symlink():
        return f.read_text(encoding="utf-8", errors="replace")
    return ""


def repo_overlays(paper_dir: Path) -> list[dict]:
    """The figure overlays the reproduction repository has committed (`overlays/*.png`; a figure
    without an open licence is not committed, so these may be shown), each with the README's alt
    text and the credit line under it: [{"file", "alt", "credit"}], in README order, then any the
    README does not show. The drafter picks the card's images from these (Dan, 2026-12-19)."""
    repo = _repo_dir(paper_dir)
    if not repo:
        return []
    try:
        tracked = subprocess.run(["git", "-C", str(repo), "ls-files", "overlays"], capture_output=True,
                                 text=True, timeout=30, check=True).stdout.split()
    except (OSError, subprocess.SubprocessError):
        return []
    pngs = [t for t in tracked if t.lower().endswith(".png") and (repo / t).is_file()]
    readme = _repo_readme(paper_dir)
    shown: dict[str, dict] = {}
    prev = 0
    for m in re.finditer(r"!\[([^\]]*)\]\((overlays/[^)\s]+)\)[ \t]*\n(?:[ \t]*\n)?([^\n!#][^\n]*)?", readme):
        credit = (m.group(3) or "").strip()
        # what the README says just before the image (the figure's agreement, what is drawn), which
        # a long README's clipped copy in the prompt may not reach
        before = readme[max(prev, readme.rfind("\n#", 0, m.start()), m.start() - 700):m.start()]
        before = " ".join(re.sub(r"!\[[^\]]*\]\([^)]*\)", "", before).split())
        prev = m.end()
        shown.setdefault(m.group(2), {"file": m.group(2), "alt": m.group(1).strip(),
                                      "credit": credit if re.search(r"\(CC[ -]|licen[cs]e|public domain", credit, re.I) else "",
                                      "context": before})
    out = [shown[f] for f in shown if f in pngs]
    out += [{"file": f, "alt": "", "credit": "", "context": ""} for f in pngs if f not in shown]
    for o in out:
        o["path"] = str(repo / o["file"])
    # A no-derivatives figure (CC BY-NC-ND) with markers drawn on it is a derivative: not shown on
    # the card (older repos committed such overlays; a replot is fine).
    return [o for o in out if not (re.search(r"\bND\b", o["credit"]) and "replot" not in (o["alt"] + o["credit"]).lower())]


_SCRIPT_CHARS = 20000  # the largest replay script in the corpus is 17.5 KB


def _repo_scripts(paper_dir: Path) -> dict[str, str]:
    """The repository's top-level replay / reproduce scripts, for the short
    snippet that generates the numbers. A long script is left out: the
    snippet must come from code short enough to read."""
    repo = _repo_dir(paper_dir)
    if not repo:
        return {}
    out = {}
    for f in sorted(repo.iterdir()):
        if (f.is_file() and not f.is_symlink() and f.suffix.lower() in (".r", ".py", ".jl", ".m")
                and re.match(r"(replay|reproduce|generate)", f.name, re.I)
                and f.stat().st_size <= _SCRIPT_CHARS):
            out[f.name] = f.read_text(encoding="utf-8", errors="replace")
    return out


# ----------------------------------------------------------------- the job

def job_file(paper_dir: Path, kind: str) -> Path:
    return paper_dir / DRAFTS_DIRNAME / f"job-{kind}.json"


class Job:
    def __init__(self, paper_dir: Path, kind: str, steps: tuple[str, ...] | None = None):
        self.file = job_file(paper_dir, kind)
        self.state = {"kind": kind, "state": "running", "pid": os.getpid(), "started_at": _iso(_now()),
                      "steps": [{"name": s, "status": "pending", "detail": ""} for s in steps or STEPS[kind]]}

    def step(self, name: str, status: str, detail: str = "") -> None:
        for s in self.state["steps"]:
            if s["name"] == name:
                s["status"], s["detail"] = status, detail
        _write_json(self.file, self.state)

    def finish(self, state: str, **extra) -> None:
        self.state.update(state=state, finished_at=_iso(_now()), **extra)
        _write_json(self.file, self.state)


def running_job(paper_dir: Path, kind: str) -> dict | None:
    """The job of this kind under way for this paper (by another process)."""
    job = _read_json(job_file(paper_dir, kind))
    if (isinstance(job, dict) and job.get("state") == "running"
            and job.get("pid") != os.getpid() and pid_alive(job.get("pid"))):
        return job
    return None


def _excluding(payload: dict | None, exclude: list[str]) -> dict | None:
    """The findings payload without the findings a reviewer ruled out."""
    if not payload or not exclude:
        return payload
    out = set(exclude)
    return {**payload, "findings": [f for f in payload.get("findings") or []
                                    if f.get("finding_id") not in out and f.get("slug") not in out]}


def run(paper_dir: str | Path, kind: str = "email", authors: list[str] | None = None, who: str = "",
        repo_url: str = "", repo_visibility: str = "", contacts_dir: str | Path | None = None,
        exclude: list[str] | None = None, footer: dict | None = None, sign: str = "",
        draft_model: str = DRAFT_MODEL,
        lookup_model: str = LOOKUP_MODEL, run_cli=None, fetch=None, image: dict | None = None,
        api=None, api_only: bool = False, cli_only: bool = False, addresses_only: bool = False) -> dict:
    """The whole workflow. Returns `{ok, path, draft}` or `{ok: False, error}`;
    never raises, never sends or posts. With `addresses_only` ("Get emails",
    email only) the addresses are looked up as for a draft, but the body is
    only the citation line built from the paper's metadata: no model writes
    anything."""
    paper_dir = Path(paper_dir)
    if kind not in KINDS:
        return {"ok": False, "error": f"unknown draft kind {kind!r}"}
    if not paper_dir.is_dir():
        return {"ok": False, "error": f"no paper folder {paper_dir}"}
    if addresses_only and kind != "email":
        return {"ok": False, "error": "only an email's addresses can be looked up without drafting"}
    other = running_job(paper_dir, kind)
    if other:
        return {"ok": False, "error": f"this {kind} draft is already being made (pid {other.get('pid')})"}
    job = Job(paper_dir, kind, ("authors", "contacts") if addresses_only else None)

    def refuse(msg: str) -> dict:
        # The pane polls the job file, so a refusal is written there too.
        job.finish("error", error=msg)
        return {"ok": False, "error": msg}

    triage = (paper_dir / "rng_triage.md").read_text(encoding="utf-8", errors="replace") \
        if (paper_dir / "rng_triage.md").is_file() else ""
    readme = _repo_readme(paper_dir)
    # An image finding is drafted from the duplication the reviewer is on,
    # not from the detector's whole unreviewed output.
    findings = None if image else _findings_payload(paper_dir, None)
    if image:
        pass
    elif findings and findings.get("partial_only"):
        findings = None
        if not (triage.strip() or readme.strip()):
            return refuse("this paper has only partial-pipeline runs and no triage note "
                          "or repository README to draft from")
    findings = _excluding(findings, exclude or [])
    # Copy-paste findings (an imported copy-paste run and its review) are the
    # source when the paper has no reviewed findings.v2.json problems.
    copy = None if image or (findings and findings.get("findings")) else copy_payload(paper_dir, exclude)
    if not (addresses_only or image or copy or (findings and findings.get("findings"))
            or triage.strip() or readme.strip()):
        return refuse("nothing to draft from: no findings.v2.json problems, copy-paste review, "
                      "triage note or repository README")
    # An email about an RNG-screen paper says so in its subject.
    rng = kind == "email" and bool(triage.strip()) and not image and not copy

    def subject(model_subject: str) -> str:
        s = subject_line(model_subject, facts)
        return rng_subject(s) if rng else s

    job.step("authors", "running")
    try:
        facts = paper_facts(paper_dir)
        cc = list(dict.fromkeys(a.strip().lower() for a in (authors or facts["xml_emails"]) if "@" in a))
        job.step("authors", "done", f"{len(cc)} address(es)" if cc else "no address found in the paper")

        to, note = [], ""
        if kind == "email":
            job.step("contacts", "running", "looking up the journal's editors (web search)")
            contacts_file = Path(contacts_dir or paper_dir.parent) / CONTACTS_FILE
            to, note = find_contacts(facts, contacts_file, lookup_model, run_cli, fetch, api, api_only, cli_only)
            to = with_publisher_contacts(to, facts)
            verified = sum(1 for c in to if c["verified"])
            job.step("contacts", "done" if to else "warning",
                     f"{len(to)} contact(s), {verified} verified on their source page" + (f" -- {note}" if note else ""))

        if addresses_only:
            # "Get emails" (Dan, 2026-12-04): the addresses and the
            # "I am writing about ..." line, rich text from the metadata.
            cite = citation(facts)
            draft = {
                "kind": kind, "created_at": _iso(_now()), "who": who, "model": "none", "via": "no drafting",
                "paper": {k: facts.get(k) for k in ("title", "doi", "journal", "handling_editor")},
                "to": [{**c, "selected": c["verified"]} for c in to],
                "cc": [{"email": a, "selected": True, "corresponding": a in (facts.get("corresponding") or [])}
                       for a in cc],
                "subject": subject(""), "body": cite.get("plain", ""), "citation": cite,
                "repo_url": "", "repo_visibility": "", "contacts_note": note, "sent": None,
                "addresses_only": True,
            **({"image_item": str(image.get("item_id") or "")} if image else {}),
            }
            path = paper_dir / DRAFTS_DIRNAME / f"{kind}-{_now().strftime('%Y%m%d-%H%M%S')}.json"
            _write_json(path, draft)
            job.finish("done", result=path.name)
            return {"ok": True, "path": str(path), "draft": draft}

        job.step("draft", "running", f"drafting with {draft_model}")
        # The repository is linked whatever its visibility: the pane warns
        # while it is private, since recipients cannot open it until then.
        overlays = [] if (image or copy) else repo_overlays(paper_dir)
        paper_text, is_article = (draft_paper_text(paper_dir, bool(copy)) if (image or copy)
                                   else relevance_text(paper_dir))
        prompt = draft_prompt(kind, facts, [c for c in to if c["verified"]] or to, cc, who,
                              findings, "" if (image or copy) else triage, "" if (image or copy) else readme,
                              repo_url, {} if (image or copy) else _repo_scripts(paper_dir),
                              (copy or {}).get("files") or _supplementary_files(paper_dir), image,
                              paper_text, copy, opening_is_article=is_article, overlays=overlays)
        # On the CLI the drafter may open the overlay images to choose the card's figure (the API
        # path reads `tools` as web search, so it gets none).
        out, err, via = _run_model(prompt, system_prompt(kind, bool(image), bool(copy)), draft_model,
                                   "Read" if overlays and cli_only and not api_only else "",
                                   _DRAFT_SCHEMA, _DRAFT_TIMEOUT_S, 3.0, run_cli, api, api_only, cli_only)
        if err:
            err = f"{err} (via {via})"
            job.step("draft", "error", err)
            job.finish("error", error=err)
            return {"ok": False, "error": err}
        declined = declined_reason(out)
        if declined:
            # Nothing is saved as a draft: the pane shows the reason.
            job.step("draft", "warning", f"not drafted (via {via})")
            job.finish("declined", reason=declined)
            return {"ok": True, "declined": declined}
        stamp = _now().strftime("%Y%m%d-%H%M%S")
        cite = citation(facts)
        readme_model = repo_model(_repo_dir(paper_dir))
        foot = footer if isinstance(footer, dict) and kind == "email" else {}
        foot_plain = [str(x) for x in foot.get("plain") or []]
        body = str(out.get("body") or "").strip()
        main = ""
        if kind == "email":
            main = join_code_blocks(drop_on_request_availability(name_code_language(add_seed42_note(place_citation(name_authors_in_greeting(
                strip_closing(body), facts.get("corresponding_names") or []), cite.get("plain", ""))))))
            if kind == "email" and any(c.get("email") == SPRINGER_NATURE_ETHICS for c in to):
                main = greet_springer_ethics(main)
            body = main + "\n\n" + email_closing("" if (image or copy) else repo_url, who, foot_plain, sign,
                                                 image=bool(image), copy=bool(copy), model=readme_model)
        draft = {
            "kind": kind, "created_at": _iso(_now()), "who": who, "model": draft_model, "via": via,
            "paper": {k: facts.get(k) for k in ("title", "doi", "journal", "handling_editor")},
            "to": [{**c, "selected": c["verified"]} for c in to],
            "cc": [{"email": a, "selected": True, "corresponding": a in (facts.get("corresponding") or [])} for a in cc],
            "subject": subject(str(out.get("subject") or "")) if kind == "email" else "",
            "body": body,
            "citation": cite if kind == "email" else {},
            "footer": {"plain": foot_plain, "html": [str(x) for x in foot.get("html") or []][:len(foot_plain)]}
            if foot_plain else {},
            "repo_url": repo_url, "repo_visibility": repo_visibility,
            "contacts_note": note, "sent": None,
            # The finding by itself, for its card on the findings website.
            **({"one_line": " ".join(str(out.get("one_line") or "").split()).rstrip("."),
                "finding_md": finding_from_email(main, cite.get("plain", ""))} if main else {}),
            **({"card_images": pick_card_images(out.get("card_images"), overlays)} if main and overlays else {}),
            **({"image_item": str(image.get("item_id") or "")} if image else {}),
            **({"copy_run": str(copy.get("detector_run") or "")} if copy else {}),
        }
        path = paper_dir / DRAFTS_DIRNAME / f"{kind}-{stamp}.json"
        _write_json(path, draft)
        if kind == "email" and main:
            # The same text as a PubPeer comment, saved as a PubPeer draft beside it.
            pp = {**draft, "kind": "pubpeer", "to": [], "subject": "", "citation": {}, "footer": {},
                  "contacts_note": "", "from_email": path.name,
                  "body": pubpeer_from_email(main, cite.get("plain", ""), "" if (image or copy) else repo_url,
                                             bool(image), bool(copy), readme_model)}
            _write_json(paper_dir / DRAFTS_DIRNAME / f"pubpeer-{stamp}.json", pp)
        job.step("draft", "done", f"{path.name} (via {via})")
        job.finish("done", result=path.name)
        return {"ok": True, "path": str(path), "draft": draft}
    except Exception as e:  # noqa: BLE001 -- the job file must say why it stopped
        msg = f"{type(e).__name__}: {e}"[:500]
        for s in job.state["steps"]:
            if s["status"] == "running":
                s["status"], s["detail"] = "error", msg
        job.finish("error", error=msg)
        return {"ok": False, "error": msg}


HAND_MODEL = "hand"


def blank(paper_dir: str | Path, kind: str = "pubpeer", authors: list[str] | None = None,
          who: str = "") -> dict:
    """An empty PubPeer comment draft for the reviewer to write by hand: no
    model is called. It carries what a drafted one does apart from the text
    (the paper's title, DOI and journal, the author addresses for PubPeer's
    "notify authors" field), so saving, copying and "Posted" work the same.
    Returns `{ok, path, draft}` or `{ok: False, error}`."""
    paper_dir = Path(paper_dir)
    if kind != "pubpeer":
        return {"ok": False, "error": "only a PubPeer comment can be written without drafting"}
    if not paper_dir.is_dir():
        return {"ok": False, "error": f"no paper folder {paper_dir}"}
    facts = paper_facts(paper_dir)
    cc = list(dict.fromkeys(a.strip().lower() for a in (authors or facts["xml_emails"]) if "@" in a))
    draft = {
        "kind": kind, "created_at": _iso(_now()), "who": who, "model": HAND_MODEL, "via": "",
        "paper": {k: facts.get(k) for k in ("title", "doi", "journal", "handling_editor")},
        "to": [], "cc": [{"email": a, "selected": True, "corresponding": a in (facts.get("corresponding") or [])}
                         for a in cc],
        "subject": "", "body": "", "citation": {}, "footer": {},
        "repo_url": "", "repo_visibility": "", "contacts_note": "", "sent": None,
    }
    folder = paper_dir / DRAFTS_DIRNAME
    folder.mkdir(parents=True, exist_ok=True)
    t = _now()
    # Draft names are to the second; two quick clicks get two drafts.
    while (path := folder / f"{kind}-{t.strftime('%Y%m%d-%H%M%S')}.json").exists():
        t += timedelta(seconds=1)
    _write_json(path, draft)
    return {"ok": True, "path": str(path), "draft": draft}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("paper_dir")
    ap.add_argument("--kind", choices=KINDS, default="email")
    ap.add_argument("--authors", default="", help="comma-separated author addresses (default: the paper XML's)")
    ap.add_argument("--who", default="")
    ap.add_argument("--sign", default="", help="the name the email is signed with (default: the first name in --who)")
    ap.add_argument("--repo-url", default="")
    ap.add_argument("--repo-visibility", default="")
    ap.add_argument("--contacts-dir", default=None, help=f"folder of {CONTACTS_FILE} (default: the paper's parent)")
    ap.add_argument("--exclude", default="", help="comma-separated finding ids or slugs to leave out")
    ap.add_argument("--footer", default="", help='JSON {"plain": [...], "html": [...]}: lines under the signature')
    ap.add_argument("--model", default=DRAFT_MODEL, help="drafting model")
    ap.add_argument("--lookup-model", default=LOOKUP_MODEL)
    ap.add_argument("--image-finding", default="", help="JSON file: the image duplication to draft about")
    ap.add_argument("--api-only", action="store_true",
                    help="use only the Anthropic API: no claude CLI fallback (automatic drafts)")
    ap.add_argument("--backend", choices=("auto", "api", "cli"), default="cli",
                    help="cli (default; Dan, 2026-12-15): the claude CLI only; auto: the API, the "
                         "claude CLI when it fails; api: the API only (the reviewer's Settings choice)")
    ap.add_argument("--addresses-only", action="store_true",
                    help="email only: look up the addresses and write the citation line, no drafting")
    ap.add_argument("--blank", action="store_true",
                    help="write an empty PubPeer draft to fill in by hand (no model call), and exit")
    a = ap.parse_args(argv)
    split = lambda s: [x.strip() for x in s.split(",") if x.strip()]  # noqa: E731
    if a.blank:
        rec = blank(a.paper_dir, a.kind, split(a.authors) or None, a.who)
        print(json.dumps({k: v for k, v in rec.items() if k != "draft"}, default=str))
        return 0 if rec.get("ok") else 2
    try:
        footer = json.loads(a.footer) if a.footer else None
    except ValueError:
        footer = None
    image = None
    if a.image_finding:
        try:
            image = json.loads(Path(a.image_finding).read_text(encoding="utf-8"))
        except (OSError, ValueError) as e:
            print(json.dumps({"ok": False, "error": f"unreadable image finding: {e}"}))
            return 2
    rec = run(a.paper_dir, a.kind, split(a.authors) or None, a.who, a.repo_url, a.repo_visibility,
              a.contacts_dir, split(a.exclude), footer, sign=a.sign, draft_model=a.model,
              lookup_model=a.lookup_model, image=image if isinstance(image, dict) else None,
              addresses_only=a.addresses_only,
              api_only=a.api_only or a.backend == "api", cli_only=a.backend == "cli" and not a.api_only)
    print(json.dumps({k: v for k, v in rec.items() if k != "draft"}, default=str))
    return 0 if rec.get("ok") else 2


if __name__ == "__main__":
    sys.exit(main())
