"""drafts: the email / PubPeer workflow with the model and the web faked.

Nothing here reaches a model or the network: `run_cli` and `fetch` are
injected. The checks: refusals are named and written to the job file, the
contact cache is used, an address is "verified" only when its source page
shows it, a private repository is never linked, and nothing is ever sent.
"""

import json
import os
import re

import pytest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

from forensic_metascience_ai_toolkit import drafts as D

XML = """<article><front><journal-meta><journal-title>Journal of Tests</journal-title>
<issn pub-type="epub">1234-5678</issn><publisher><publisher-name>Testpub</publisher-name></publisher>
</journal-meta><article-meta><article-id pub-id-type="doi">10.1234/x</article-id>
<pub-date pub-type="epub"><day>4</day><month>7</month><year>2022</year></pub-date>
<volume>13</volume><elocation-id>3853</elocation-id>
<contrib-group><contrib contrib-type="author" corresp="yes"><name><surname>Yan</surname>
<given-names>Li</given-names></name><email>yan@uni.edu</email></contrib>
<contrib contrib-type="author"><name><surname>Zhu</surname></name></contrib></contrib-group>
<contrib-group><contrib contrib-type="editor"><name><surname>Rivera</surname>
<given-names>Ana</given-names></name><role>Editor</role></contrib></contrib-group>
<author-notes><fn><p>Contact: <email>zhu@uni.edu</email></p></fn></author-notes>
</article-meta></front><back><ref-list><ref><volume>99</volume><fpage>1</fpage></ref></ref-list></back></article>"""


def _paper(tmp_path, readme="# Repo\n\n**Summary**\n\n- Figure 5 matches set.seed(1).\n", triage=""):
    paper = tmp_path / "proj" / "10.1234--x"
    run = paper / "forensic_review"
    run.mkdir(parents=True)
    (paper / "10.1234--x.xml").write_text(XML)
    (paper / "metadata.json").write_text(json.dumps({
        "title": "A trial", "doi": "10.1234/x", "journal_normalized": "Journal of Tests",
        "authors": "Li Yan, Q Zhu"}))
    (run / "findings.v2.json").write_text(json.dumps({
        "schema_version": "2.0", "paper_id": "10.1234--x",
        "findings": [
            {"finding_id": "f_keep", "slug": "rng1", "title": "Figure 5 values are R draws",
             "outcome": "problem", "description": "30 values equal set.seed(1) draws"},
            {"finding_id": "f_fp", "slug": "rng2", "title": "a false positive",
             "outcome": "problem", "description": "ruled out by the reviewer"},
            {"finding_id": "f_gone", "slug": "x", "title": "discarded", "outcome": "problem",
             "adjudication": {"action": "discarded"}},
        ]}))
    if readme:
        repo = paper / "Journal-2023-repo"
        (repo / ".git").mkdir(parents=True)
        (repo / "README.md").write_text(readme)
    if triage:
        (paper / "rng_triage.md").write_text(triage)
    return paper


class FakeCli:
    """Answers the lookup call and the draft call; records the prompts."""

    def __init__(self, contacts=None, draft=None, fail=None):
        self.calls = []
        self.contacts = contacts if contacts is not None else [
            {"name": "Ana Rivera", "role": "handling editor", "email": "a.rivera@uni.es",
             "source_url": "https://uni.es/rivera"},
            {"name": "Editorial office", "role": "editorial office", "email": "jot@testpub.org",
             "source_url": "https://testpub.org/contact"},
            {"name": "Made up", "role": "editor-in-chief", "email": "guess@testpub.org",
             "source_url": "https://testpub.org/contact"},
        ]
        self.draft = draft or {"subject": "Question about source data for Fig. 5 in A trial",
                               "body": "Dear Editors, ...\n\nBest regards,\nDan"}
        self.fail = fail

    def __call__(self, argv, text):
        tools = argv[argv.index("--tools") + 1]
        self.calls.append({"argv": argv, "prompt": text, "tools": tools,
                           "model": argv[argv.index("--model") + 1]})
        if self.fail:
            return SimpleNamespace(returncode=3, stderr=self.fail, stdout="")
        out = {"contacts": self.contacts} if tools else self.draft
        return SimpleNamespace(returncode=0, stderr="",
                               stdout=json.dumps({"result": "", "structured_output": out}))


PAGES = {
    "https://uni.es/rivera": "<p>Ana Rivera, a.rivera [at] uni [dot] es</p>",
    "https://testpub.org/contact": '<a href="mailto:jot@testpub.org">write to us</a>',
}


def fetch(url):
    if url not in PAGES:
        raise OSError("404")
    return PAGES[url]


class TestPaperFacts:
    def test_reads_journal_editor_and_corresponding_author(self, tmp_path):
        f = D.paper_facts(_paper(tmp_path))
        assert f["issns"] == ["1234-5678"] and f["publisher"] == "Testpub"
        assert f["handling_editor"] == "Ana Rivera"
        assert f["xml_emails"] == ["yan@uni.edu", "zhu@uni.edu"]
        assert f["corresponding"] == ["yan@uni.edu"]


class TestCitation:
    def test_opening_sentence_plain_and_html(self, tmp_path):
        f = D.paper_facts(_paper(tmp_path))
        assert (f["volume"], f["pages"], f["year"]) == ("13", "3853", "2022"), "the article's, not a reference's"
        c = D.citation(f)
        assert c["plain"] == 'I am writing about "A trial", Journal of Tests 13, 3853 (2022), doi:10.1234/x.'
        assert c["html"] == ('I am writing about "<a href="https://doi.org/10.1234/x">A trial</a>", '
                             '<i>Journal of Tests</i> <b>13</b>, 3853 (2022), '
                             'doi:<a href="https://doi.org/10.1234/x">10.1234/x</a>.')

    def test_page_ranges_and_missing_parts(self):
        f = {"title": "T <b>", "journal": "J", "doi": "", "volume": "10", "pages": "1186\u20131199", "year": "2023"}
        assert D.citation(f)["plain"] == 'I am writing about "T <b>", J 10, 1186\u20131199 (2023).'
        assert "T &lt;b&gt;" in D.citation(f)["html"], "escaped"
        assert D.citation({"title": "T"})["plain"] == 'I am writing about "T".'
        assert D.citation({}) == {}

    def test_title_italics_kept_in_html_only(self, tmp_path):
        assert D.title_markup("Stress in <i>Cynanchum thesioides</i> &amp; H<sub>2</sub>O") == (
            "Stress in Cynanchum thesioides & H2O",
            "Stress in <i>Cynanchum thesioides</i> &amp; H<sub>2</sub>O")
        assert D.title_markup('A <italic>B</italic><xref ref-type="fn">1</xref> <bold>c</bold> &lt;d', xml=True) == (
            "A B1 c <d", "A <i>B</i>1 c &lt;d"), "JATS italic kept; other tags dropped; text escaped"
        p = _paper(tmp_path)
        meta = json.loads((p / "metadata.json").read_text())
        (p / "metadata.json").write_text(json.dumps({**meta, "title": "WRKY in <i>C. thesioides</i>"}))
        f = D.paper_facts(p)
        c = D.citation(f)
        assert f["title"] == "WRKY in C. thesioides"
        assert c["plain"].startswith('I am writing about "WRKY in C. thesioides", ')
        assert '">WRKY in <i>C. thesioides</i></a>"' in c["html"]

    def test_the_sentence_is_put_after_the_greeting_when_missing(self):
        s = 'I am writing about "T", J 1, 2 (2020), doi:10.1/x.'
        body = "Dear Editors,\n\nDear authors,\n\nI am writing about T in J.\n\nIn Figure 5 ..."
        assert D.place_citation(body, s) == f"Dear Editors,\n\nDear authors,\n\n{s}\n\nIn Figure 5 ..."
        assert D.place_citation(f"Dear Editors,\n\n{s}\n\nRest", s) == f"Dear Editors,\n\n{s}\n\nRest"


class TestCorrespondingAuthorInGreeting:
    XML = ('<article><front><article-meta><contrib-group>'
           '<contrib contrib-type="author"><name><surname>Huang</surname><given-names>Yuping</given-names></name></contrib>'
           '<contrib contrib-type="author" corresp="yes"><name><surname>Chen</surname><given-names>Hong</given-names>'
           '</name></contrib></contrib-group>'
           '<contrib-group><contrib contrib-type="editor"><name><surname>Ed</surname><given-names>An</given-names>'
           '</name></contrib></contrib-group></article-meta></front></article>')

    def test_names_come_from_the_marked_author_not_the_contrib_group(self):
        assert D.corresponding_names(self.XML, self.XML) == ["Hong Chen"]
        xref = self.XML.replace(' corresp="yes"', "").replace("</given-names>\n", "") \
            .replace("<given-names>Yuping</given-names></name>",
                     '<given-names>Yuping</given-names></name><xref ref-type="corresp" rid="c1"/>')
        assert D.corresponding_names(xref, xref) == ["Yuping Huang"]

    def test_a_correspondence_note_gives_the_name_before_the_address(self):
        note = '<corresp id="c1">*Correspondence: Hong Chen, <email>h@x.cn</email></corresp>'
        assert D.corresponding_names("", note) == ["Hong Chen"]
        note = '<corresp><bold>Correspondence:</bold> Luc\u00eda Garc\u00eda (<email>l@x.es</email>)</corresp>'
        assert D.corresponding_names("", note) == ["Luc\u00eda Garc\u00eda"]

    def test_the_greeting_names_the_author(self):
        g = "Dear Frontiers in Medicine Editorial Office, Frontiers Research Integrity, and authors,\n\nI am"
        assert D.name_authors_in_greeting(g, ["Hong Chen"]).split("\n")[0] == \
            "Dear Frontiers in Medicine Editorial Office, Frontiers Research Integrity, and author Hong Chen,"
        assert D.name_authors_in_greeting("Dear PeerJ editors and authors,", ["A B", "C D"]) == \
            "Dear PeerJ editors and authors A B and C D,"
        assert D.name_authors_in_greeting(g, []) == g
        named = "Dear PeerJ editors and author Hong Chen,\n\nText"
        assert D.name_authors_in_greeting(named, ["Hong Chen"]) == named

    def test_the_prompt_lists_the_corresponding_authors(self):
        facts = {"title": "T", "corresponding_names": ["Hong Chen"]}
        prompt = D.draft_prompt("email", facts, [], [], "Dan", None, "triage", "", "")
        assert "CORRESPONDING AUTHORS (name them in the greeting): Hong Chen" in prompt


class TestSubjectAndFooter:
    def test_subject_always_starts_question_about(self):
        f = {"title": "A trial"}
        assert D.subject_line("question about source data for Figs. 5-7 in A trial", f) == \
            'Question about source data for Figs. 5-7 in "A trial"'
        assert D.subject_line("Figure 5 concerns", f) == 'Question about source data in "A trial"'

    def test_subject_quotes_the_title_once(self):
        f = {"title": "Flexible piezo-arrays for visual prostheses"}
        want = 'Question about source data for Fig. 3e in "Flexible piezo-arrays for visual prostheses"'
        for got in ["Question about source data for Fig. 3e in Flexible piezo-arrays for visual prostheses",
                    'Question about source data for Fig. 3e in "Flexible piezo-arrays for visual prostheses"',
                    "Question about source data for Fig. 3e in \u201cflexible piezo-arrays for visual prostheses\u201d"]:
            assert D.subject_line(got, f).lower() == want.lower()
        assert D.subject_line("Question about Fig. 2", f) == "Question about Fig. 2"

    def test_the_rng_suffix_is_added_once(self):
        s = 'Question about source data for Fig. 3e in "A trial"'
        want = s + " - it appears to be generated by a random number generator (?)"
        assert D.rng_subject(s) == want
        assert D.rng_subject(want) == want

    def test_the_fixed_closing(self):
        c = D.email_closing("https://github.com/o/r", "Dan Elton", ["Founder and Director, The Metascience Observatory"],
                            model="Claude Opus 5.5")
        assert c == (D.METHOD_NOTE + "\n\n"
                     "[Code to reproduce these findings can be found in this Github repository](https://github.com/o/r). "
                     "Note that the README.md in that repository, which contains more granular information, was written by an AI model, Claude Opus 5.5.\n\n"
                     + D.CLOSING_PLAN + "\n\nBest regards,\n-- Dan\nFounder and Director, The Metascience Observatory")
        assert ".zip" not in c
        assert D.ATTACH_CLOSING in D.email_closing("", "", [])
        assert D.METHOD_NOTE + "\n\n" + D.ATTACH_CLOSING in D.email_closing("", "", [])
        assert D.METHOD_NOTE not in D.email_closing("", "", [], image=True)
        assert D.METHOD_NOTE not in D.email_closing("", "", [], copy=True)
        assert "available on request" not in D.email_closing("", "", [])
        assert D.email_closing("", "", []).endswith("Best regards,\n-- [Your name]")

    def test_the_name_in_emails_setting_signs_in_full(self):
        assert D.email_closing("", "Dan Elton", [], sign=" Dan  Elton ").endswith("Best regards,\n-- Dan Elton")
        assert D.email_closing("", "Dan Elton", [], sign="").endswith("Best regards,\n-- Dan")

    def test_supplementary_file_names_reach_the_prompt(self, tmp_path):
        (tmp_path / "supplementary").mkdir()
        for n in ("41467_2022_31772_MOESM4_ESM.xlsx", ".hidden"):
            (tmp_path / "supplementary" / n).write_text("x")
        names = D._supplementary_files(tmp_path)
        assert names == ["41467_2022_31772_MOESM4_ESM.xlsx"]
        prompt = D.draft_prompt("email", {"title": "T"}, [], [], "Dan", None, "", "", "", None, names)
        assert "SUPPLEMENTARY FILES (exact file names): 41467_2022_31772_MOESM4_ESM.xlsx" in prompt
        assert "file name in parentheses" in " ".join(D._SYSTEM["email"].split())
        assert D._supplementary_files(tmp_path / "none") == []

    def test_a_closing_the_model_wrote_is_dropped(self):
        assert D.strip_closing("Dear Editors,\n\nText.\n\nBest regards,\nDan") == "Dear Editors,\n\nText."
        assert D.strip_closing("Dear Editors,\n\nThanks for the data.\n\nText.") == "Dear Editors,\n\nThanks for the data.\n\nText."


class TestAddressCheck:
    def test_spellings_entities_and_cloudflare_are_read(self):
        key = 0x42
        enc = bytes([key]) + bytes(ord(c) ^ key for c in "ed@j.org")
        page = (f'x &#97;&#64;b.org <span data-cfemail="{enc.hex()}"></span> '
                "c (at) d (dot) com")
        assert {"a@b.org", "ed@j.org", "c@d.com"} <= D.page_addresses(page)

    def test_only_an_address_on_its_page_is_verified(self):
        rows = D.check_contacts(FakeCli().contacts, fetch)
        by = {r["email"]: r for r in rows}
        assert by["a.rivera@uni.es"]["verified"] and by["jot@testpub.org"]["verified"]
        assert not by["guess@testpub.org"]["verified"]
        assert "NOT found" in by["guess@testpub.org"]["check"]

    def test_an_unreadable_page_is_unverified_not_an_error(self):
        rows = D.check_contacts([{"name": "x", "role": "other", "email": "x@y.org",
                                  "source_url": "https://nowhere.example"}], fetch)
        assert rows[0]["verified"] is False and "could not be read" in rows[0]["check"]

    def test_a_page_with_no_addresses_is_unchecked_not_absent(self):
        rows = D.check_contacts([{"name": "x", "role": "other", "email": "x@y.org",
                                  "source_url": "https://captcha.example"}],
                                lambda url: "<html>recaptcha challenge</html>")
        assert rows[0]["verified"] is False and "could not be checked" in rows[0]["check"]

    def test_a_malformed_address_is_dropped(self):
        assert D.check_contacts([{"email": "not an address", "source_url": "https://a"}], fetch) == []


class TestEmail:
    def test_the_whole_workflow(self, tmp_path):
        paper = _paper(tmp_path)
        cli = FakeCli()
        rec = D.run(paper, "email", who="Dan", run_cli=cli, fetch=fetch, exclude=["f_fp"],
                    footer={"plain": ["Founder, The Observatory"], "html": ['Founder, <a href="https://o.org">The Observatory</a>']})
        assert rec["ok"], rec
        d = rec["draft"]
        assert [c["email"] for c in d["to"]][0] == "a.rivera@uni.es", "the handling editor comes first"
        assert {c["email"]: c["selected"] for c in d["to"]} == {
            "a.rivera@uni.es": True, "jot@testpub.org": True, "guess@testpub.org": False}
        assert [c["email"] for c in d["cc"]] == ["yan@uni.edu", "zhu@uni.edu"]
        assert d["cc"][0]["corresponding"] and d["subject"] and d["sent"] is None
        lookup, draft = cli.calls
        assert lookup["tools"] == "WebSearch,WebFetch" and lookup["model"] == "sonnet"
        assert draft["tools"] == "" and draft["model"] == "opus"
        assert "Figure 5 values are R draws" in draft["prompt"]
        assert "a false positive" not in draft["prompt"], "excluded findings stay out"
        assert "discarded" not in draft["prompt"]
        assert "set.seed(1)" in draft["prompt"], "the README is in the context"
        assert "REVIEWER" not in draft["prompt"], "the sign-off is fixed text, not the model's"
        job = json.loads(D.job_file(paper, "email").read_text())
        assert job["state"] == "done" and [s["status"] for s in job["steps"]] == ["done"] * 3
        saved = json.loads(Path(rec["path"]).read_text())
        assert saved["body"].startswith('Dear Editors, ...\n\nI am writing about "A trial", Journal of Tests 13, 3853 (2022)')
        assert saved["citation"]["html"].startswith('I am writing about "<a href="https://doi.org/10.1234/x">')
        assert saved["body"].endswith(D.CLOSING_PLAN + "\n\nBest regards,\n-- Dan\nFounder, The Observatory")
        assert saved["body"].count("Best regards") == 1, "the model's own closing is replaced"
        assert saved["footer"]["html"] == ['Founder, <a href="https://o.org">The Observatory</a>']
        assert saved["subject"] == 'Question about source data for Fig. 5 in "A trial"'
        assert "OPENING SENTENCE (verbatim" in draft["prompt"]

    def test_journal_contacts_are_cached_per_journal(self, tmp_path):
        paper = _paper(tmp_path)
        D.run(paper, "email", run_cli=FakeCli(), fetch=fetch)
        cache = json.loads((paper.parent / D.CONTACTS_FILE).read_text())
        entry = cache["issn:1234-5678"]
        assert [c["email"] for c in entry["contacts"]] == ["jot@testpub.org", "guess@testpub.org"], \
            "the handling editor is the article's, not the journal's"
        cli = FakeCli(contacts=[])
        rec = D.run(paper, "email", run_cli=cli, fetch=fetch)
        assert "the cache" in rec["draft"]["contacts_note"]
        # The cache spares the journal search: only the handling editor is asked for.
        assert "editor-in-chief" not in cli.calls[0]["prompt"]
        assert "Ana Rivera" in cli.calls[0]["prompt"]

    def test_an_old_cache_entry_is_looked_up_again(self, tmp_path):
        f = tmp_path / D.CONTACTS_FILE
        old = (datetime.now(timezone.utc) - timedelta(days=400)).strftime("%Y-%m-%dT%H:%M:%SZ")
        f.write_text(json.dumps({"issn:1": {"looked_up_at": old, "contacts": []}}))
        assert D.cached_contacts(f, "issn:1") is None

    def test_with_a_repo_the_code_is_linked_not_attached(self, tmp_path):
        cli = FakeCli()
        D.run(_paper(tmp_path), "email", repo_url="https://github.com/o/r",
              repo_visibility="PRIVATE", run_cli=cli, fetch=fetch)
        body = json.loads(
            Path(sorted((tmp_path / "proj" / "10.1234--x" / "drafts").glob("email-*.json"))[-1]).read_text())["body"]
        assert D.repo_closing("https://github.com/o/r") in body and ".zip" not in body
        cli = FakeCli()
        D.run(_paper(tmp_path / "b"), "email", run_cli=cli, fetch=fetch)
        body = json.loads(Path(sorted((tmp_path / "b" / "proj" / "10.1234--x" / "drafts").glob("email-*.json"))[-1]).read_text())["body"]
        assert D.ATTACH_CLOSING in body and "available on request" not in body, "no repository: still attached"
        assert body.endswith("-- [Your name]"), "no reviewer name: a placeholder, not a made-up one"

    def test_an_email_draft_also_saves_a_pubpeer_comment(self, tmp_path):
        cli = FakeCli()
        D.run(_paper(tmp_path), "email", repo_url="https://github.com/o/r", run_cli=cli, fetch=fetch)
        folder = tmp_path / "proj" / "10.1234--x" / "drafts"
        email = json.loads(sorted(folder.glob("email-*.json"))[-1].read_text())
        pp = json.loads(sorted(folder.glob("pubpeer-*.json"))[-1].read_text())
        assert pp["kind"] == "pubpeer" and pp["from_email"].startswith("email-") and pp["to"] == []
        assert pp["cc"] == email["cc"], "the author addresses, for PubPeer's notify-authors field"
        assert "Best regards" not in pp["body"] and not pp["body"].startswith("Dear")
        assert pp["body"].endswith(D.pubpeer_repo_closing("https://github.com/o/r"))

    def test_short_replay_scripts_are_in_the_context_long_ones_are_not(self, tmp_path):
        paper = _paper(tmp_path)
        repo = paper / "Journal-2023-repo"
        (repo / "replay.R").write_text("set.seed(1); z <- rnorm(270)\nround(23.26 + 5.38 * z[121:150], 2)\n")
        (repo / "replay.py").write_text("x = 1\n" * 4000)  # 24 KB, over the 20 KB cap
        (repo / "analysis.R").write_text("not a replay script")
        cli = FakeCli()
        D.run(paper, "pubpeer", run_cli=cli)
        prompt = cli.calls[-1]["prompt"]
        assert "REPRODUCTION SCRIPT replay.R" in prompt and "rnorm(270)" in prompt
        assert "replay.py" not in prompt and "analysis.R" not in prompt
        assert "IN FULL\n  when it is about 150 lines or fewer" in cli.calls[-1]["argv"][cli.calls[-1]["argv"].index("--append-system-prompt") + 1]

    def test_a_failed_lookup_still_drafts(self, tmp_path):
        def cli(argv, text):
            if argv[argv.index("--tools") + 1]:
                return SimpleNamespace(returncode=1, stderr="no network", stdout="")
            return FakeCli()(argv, text)
        rec = D.run(_paper(tmp_path), "email", run_cli=cli, fetch=fetch)
        assert rec["ok"] and rec["draft"]["to"] == []
        assert "lookup failed" in rec["draft"]["contacts_note"]


    def test_an_rng_screen_email_says_so_in_its_subject(self, tmp_path):
        # A paper from an RNG screen has a triage note; one without does not get the suffix.
        rec = D.run(_paper(tmp_path, triage="# Triage: T\n\nMatches rng(0).\n"), "email", run_cli=FakeCli(), fetch=fetch)
        assert rec["ok"] and rec["draft"]["subject"].startswith("Question about")
        assert rec["draft"]["subject"].endswith(" " + D.RNG_SUBJECT_SUFFIX)
        rec = D.run(_paper(tmp_path / "b"), "email", run_cli=FakeCli(), fetch=fetch)
        assert rec["ok"] and D.RNG_SUBJECT_SUFFIX not in rec["draft"]["subject"]


class TestPubPeer:
    def test_no_contact_lookup_and_no_subject(self, tmp_path):
        paper = _paper(tmp_path)
        cli = FakeCli()
        rec = D.run(paper, "pubpeer", run_cli=cli, fetch=fetch)
        assert rec["ok"] and len(cli.calls) == 1 and cli.calls[0]["tools"] == ""
        assert rec["draft"]["subject"] == "" and rec["draft"]["to"] == []
        assert [c["email"] for c in rec["draft"]["cc"]] == ["yan@uni.edu", "zhu@uni.edu"]
        job = json.loads(D.job_file(paper, "pubpeer").read_text())
        assert [s["name"] for s in job["steps"]] == ["authors", "draft"]
        assert Path(rec["path"]).name.startswith("pubpeer-")


class TestRefusals:
    def test_model_failure_is_named_and_in_the_job_file(self, tmp_path):
        paper = _paper(tmp_path)
        rec = D.run(paper, "pubpeer", run_cli=FakeCli(fail="boom"), fetch=fetch)
        assert rec["ok"] is False and "exited 3" in rec["error"]
        job = json.loads(D.job_file(paper, "pubpeer").read_text())
        assert job["state"] == "error" and job["steps"][-1]["status"] == "error"

    def test_bad_model_json_is_a_refusal(self, tmp_path):
        def cli(argv, text):
            return SimpleNamespace(returncode=0, stderr="", stdout=json.dumps({"result": "sorry"}))
        rec = D.run(_paper(tmp_path), "pubpeer", run_cli=cli)
        assert rec["ok"] is False and "JSON" in rec["error"]

    def test_nothing_to_draft_from(self, tmp_path):
        (tmp_path / "p").mkdir()
        rec = D.run(tmp_path / "p", "pubpeer", run_cli=FakeCli())
        assert rec["ok"] is False and "nothing to draft from" in rec["error"]
        assert json.loads(D.job_file(tmp_path / "p", "pubpeer").read_text())["state"] == "error"

    def test_a_declined_draft_is_a_notice_not_a_draft(self, tmp_path):
        # The notes rule the concern out: no draft file, the reason in the job file.
        paper = _paper(tmp_path, triage="# Triage: T\n\nDecision: not reproducible\n")
        cli = FakeCli(draft={"subject": "", "body": "", "declined": "The triage note rules the match out."})
        rec = D.run(paper, "email", run_cli=cli, fetch=fetch)
        assert rec == {"ok": True, "declined": "The triage note rules the match out."}
        assert not list((paper / D.DRAFTS_DIRNAME).glob("email-*.json"))
        assert not list((paper / D.DRAFTS_DIRNAME).glob("pubpeer-*.json"))
        job = json.loads(D.job_file(paper, "email").read_text())
        assert job["state"] == "declined" and job["reason"] == "The triage note rules the match out."
        assert job["steps"][-1]["status"] == "warning"
        argv = cli.calls[-1]["argv"]
        assert "`declined`" in argv[argv.index("--append-system-prompt") + 1]

    def test_a_refusal_written_into_the_body_is_caught(self, tmp_path):
        body = "I am writing about A trial.\n\nNo email was drafted. The triage note concludes not reproducible."
        assert D.declined_reason({"subject": "", "body": body}) == \
            "No email was drafted. The triage note concludes not reproducible."
        assert D.declined_reason({"subject": "", "body": "I am writing about A.\n\nI have not drafted a message "
                                  "to the editors, because the notes rule it out."}).startswith("I have not drafted")
        assert D.declined_reason({"subject": "Q", "body": "Dear Editors, no email was sent yet."}) == ""
        assert D.declined_reason({"subject": "Q", "body": "Dear Editors,", "declined": "  "}) == ""

    def test_a_running_job_refuses_a_second(self, tmp_path):
        paper = _paper(tmp_path)
        D.job_file(paper, "email").parent.mkdir(parents=True, exist_ok=True)
        D.job_file(paper, "email").write_text(json.dumps({"state": "running", "pid": os.getppid()}))
        rec = D.run(paper, "email", run_cli=FakeCli(), fetch=fetch)
        assert rec["ok"] is False and "already" in rec["error"]
        assert D.run(paper, "pubpeer", run_cli=FakeCli())["ok"], "the other kind is independent"

    def test_a_dead_job_does_not_block(self, tmp_path):
        paper = _paper(tmp_path)
        D.job_file(paper, "email").parent.mkdir(parents=True, exist_ok=True)
        D.job_file(paper, "email").write_text(json.dumps({"state": "running", "pid": 999_999_999}))
        assert D.run(paper, "email", run_cli=FakeCli(), fetch=fetch)["ok"]

    def test_unknown_kind(self, tmp_path):
        assert "unknown" in D.run(tmp_path, "letter")["error"]


def test_the_module_never_sends_or_posts():
    import inspect
    src = inspect.getsource(D)
    for banned in ("smtplib", "import requests", "httpx", "pubpeer.com/api", "method=\"POST\""):
        assert banned not in src, banned
    # The one network call is the GET that reads an address's source page.
    assert len(re.findall(r"urllib\.request\.urlopen", src)) == 1


IMAGE = {"item_id": "i:ab:1", "kind": "within", "detector_kind": "copy_move",
         "sentence": "Fig. 2b and Fig. 4c share a region (rotated 90 degrees).",
         "panels": [{"figure_label": "Fig. 2b", "pages": [3]}, {"figure_label": "Fig. 4c", "pages": [6]}],
         "captions": {"Fig. 2b": "Control, day 1", "Fig. 4c": "Treated, day 7"},
         "decision": "confirmed", "note": "Same cells, rotated"}


class TestImageFinding:
    def test_an_image_draft_is_about_the_duplication_with_no_code(self, tmp_path):
        paper = _paper(tmp_path)
        cli = FakeCli(draft={"subject": "Question about Fig. 2b and Fig. 4c in A trial", "body": "Dear Editors, ..."})
        rec = D.run(paper, "email", who="Dan", run_cli=cli, fetch=fetch, image=IMAGE)
        assert rec["ok"], rec
        prompt = cli.calls[-1]["prompt"]
        assert "IMAGE FINDING" in prompt and "Treated, day 7" in prompt and "Same cells, rotated" in prompt
        assert "Figure 5 values are R draws" not in prompt, "the detector's other findings stay out"
        assert "set.seed(1)" not in prompt and "REPRODUCTION SCRIPT" not in prompt
        body = rec["draft"]["body"]
        assert D.IMAGE_CLOSING in body and "code to reproduce" not in body
        assert rec["draft"]["subject"] == 'Question about Fig. 2b and Fig. 4c in "A trial"'
        assert rec["draft"]["image_item"] == "i:ab:1"

    def test_an_image_finding_is_enough_to_draft_from(self, tmp_path):
        paper = tmp_path / "10.1--img"
        paper.mkdir()
        (paper / "metadata.json").write_text(json.dumps({"title": "T", "doi": "10.1/img", "volume": "5", "pages": "1-9"}))
        rec = D.run(paper, "pubpeer", run_cli=FakeCli(draft={"subject": "", "body": "Panels match."}), image=IMAGE)
        assert rec["ok"], rec
        f = D.paper_facts(paper)
        assert (f["volume"], f["pages"], f["xml_emails"]) == ("5", "1–9", []), "no PDF: no addresses"


    def test_an_image_draft_uses_the_brief_image_prompt(self, tmp_path):
        paper = _paper(tmp_path)
        for kind in ("email", "pubpeer"):
            cli = FakeCli(draft={"subject": "", "body": "An image is apparently duplicated."})
            assert D.run(paper, kind, run_cli=cli, fetch=fetch, image=IMAGE)["ok"]
            argv = cli.calls[-1]["argv"]
            system = " ".join(argv[argv.index("--append-system-prompt") + 1].split())
            assert system == " ".join(D.system_prompt(kind, image=True).split())
            assert "at most 70 words" in system and "mirrored/flipped" in system
            assert "Show the code" not in system, "the source-data rules stay out"
            assert "REPRODUCTION REPOSITORY" not in cli.calls[-1]["prompt"]

    def test_an_image_draft_gets_the_papers_opening_for_its_group_names(self, tmp_path, monkeypatch):
        paper = _paper(tmp_path)
        monkeypatch.setattr(D, "opening_text", lambda d: "zirconia implants (test A)")
        cli = FakeCli(draft={"subject": "", "body": "x"})
        assert D.run(paper, "pubpeer", run_cli=cli, image=IMAGE)["ok"]
        assert "PAPER TEXT" in cli.calls[-1]["prompt"] and "zirconia implants (test A)" in cli.calls[-1]["prompt"]
        cli = FakeCli(draft={"subject": "", "body": "x"})
        assert D.run(paper, "pubpeer", run_cli=cli, fetch=fetch)["ok"]
        # a source-data draft carries the paper too, under its own label (what the values are used for)
        assert "PAPER TEXT (for what the matched values are used for" in cli.calls[-1]["prompt"]
        assert "for what the groups and conditions are" not in cli.calls[-1]["prompt"]

    def test_without_an_image_the_source_data_prompt_is_unchanged(self):
        for kind in ("email", "pubpeer"):
            assert D.system_prompt(kind) == D._SYSTEM[kind] + "\n" + D.DECLINE_RULE + D.ONE_LINE_RULE + D.OVERLAY_RULE
            assert D.OVERLAY_RULE not in D.system_prompt(kind, image=True)
            assert "IMAGE FINDING" not in D._SYSTEM[kind]


class FakeApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status_code, self.message = status, message
        self.body = {"type": "error", "error": {"type": "billing_error", "message": message}}


class FakeApi:
    """A stand-in for `anthropic.Anthropic`: answers `messages.create`."""

    def __init__(self, cli: FakeCli, error=None, pause=False):
        self.cli, self.error, self.pause, self.calls = cli, error, pause, []
        self.messages = self

    def create(self, **kw):
        self.calls.append(kw)
        if self.error:
            raise self.error
        web = bool(kw.get("tools"))
        if web and self.pause and len(self.calls) == 1:
            return SimpleNamespace(stop_reason="pause_turn", content=[])
        out = {"contacts": self.cli.contacts} if web else self.cli.draft
        text = ("Here you go:\n" if web else "") + json.dumps(out)
        return SimpleNamespace(stop_reason="end_turn",
                               content=[SimpleNamespace(type="text", text=text)])


class TestApiFirst:
    def test_api_drafts_and_the_cli_is_not_called(self, tmp_path):
        cli = FakeCli()
        api = FakeApi(cli, pause=True)
        rec = D.run(_paper(tmp_path), "email", who="Dan", run_cli=cli, fetch=fetch, api=api)
        assert rec["ok"] and rec["draft"]["via"] == "API"
        assert cli.calls == []
        lookup, resumed, draft = api.calls
        assert lookup["model"] == "claude-sonnet-5-5" and lookup["tools"][0]["type"] == "web_search_20260209"
        assert resumed["messages"][1]["role"] == "assistant", "a paused turn is sent back"
        assert draft["model"] == "claude-opus-5-5" and "tools" not in draft
        fmt = draft["extra_body"]["output_config"]["format"]
        assert fmt["type"] == "json_schema" and fmt["schema"]["additionalProperties"] is False

    def test_api_failure_falls_back_to_the_cli(self, tmp_path):
        cli = FakeCli()
        api = FakeApi(cli, error=FakeApiError(400, "Your credit balance is too low"))
        rec = D.run(_paper(tmp_path), "email", who="Dan", run_cli=cli, fetch=fetch, api=api)
        assert rec["ok"] and len(cli.calls) == 2
        assert rec["draft"]["via"].startswith("claude CLI (API 400: Your credit balance")

    def test_no_key_means_the_cli(self, tmp_path, monkeypatch):
        monkeypatch.setattr(D, "_api_client", lambda: None)
        cli = FakeCli()
        out, err, via = D._run_model("p", "s", "opus", "", D._DRAFT_SCHEMA, 10, 1.0, cli)
        assert err is None and via == "claude CLI (no API key)"


class TestApiKey:
    def test_env_wins_then_the_file(self, tmp_path):
        f = tmp_path / "a.env"
        f.write_text('# key\nexport ANTHROPIC_API_KEY="sk-file"\n')
        assert D.api_key({"ANTHROPIC_API_KEY": "sk-env", "FMS_ANTHROPIC_ENV": str(f)}) == "sk-env"
        assert D.api_key({"FMS_ANTHROPIC_ENV": str(f)}) == "sk-file"
        assert D.api_key({"FMS_ANTHROPIC_ENV": str(tmp_path / "none")}) is None


class TestBlank:
    def test_an_empty_pubpeer_draft_with_the_paper_and_authors_and_no_model_call(self, tmp_path, monkeypatch):
        monkeypatch.setattr(D, "_run_model", lambda *a, **k: pytest.fail("no model may be called"))
        paper = _paper(tmp_path)
        a = D.blank(paper, "pubpeer", who="Dan")
        b = D.blank(paper, "pubpeer", who="Dan")
        assert a["ok"] and b["ok"] and a["path"] != b["path"], "two quick clicks, two drafts"
        d = json.loads(Path(a["path"]).read_text())
        assert d["kind"] == "pubpeer" and d["model"] == "hand" and d["body"] == "" and d["sent"] is None
        assert d["paper"]["doi"] and [c["email"] for c in d["cc"]] == ["yan@uni.edu", "zhu@uni.edu"]
        assert re.match(r"^pubpeer-\d{8}-\d{6}\.json$", Path(a["path"]).name)

    def test_only_pubpeer(self, tmp_path):
        assert not D.blank(_paper(tmp_path), "email")["ok"]


class TestApiOnly:
    """Automatic drafts never fall back to the claude CLI (safety, 2026-11-20)."""

    def test_an_api_failure_is_the_error_and_the_cli_is_not_run(self, tmp_path):
        cli = FakeCli()
        api = FakeApi(cli, error=FakeApiError(400, "Your credit balance is too low"))
        rec = D.run(_paper(tmp_path), "email", who="Dan", run_cli=cli, fetch=fetch, api=api, api_only=True)
        assert not rec["ok"] and cli.calls == []
        assert "credit balance is too low" in rec["error"] and "API only" in rec["error"]

    def test_no_key_is_the_error_and_the_cli_is_not_run(self, monkeypatch):
        monkeypatch.setattr(D, "_api_client", lambda: None)
        cli = FakeCli()
        out, err, via = D._run_model("p", "s", "opus", "", D._DRAFT_SCHEMA, 10, 1.0, cli, None, api_only=True)
        assert out is None and "no API key" in err and cli.calls == []

    def test_without_api_only_the_cli_still_takes_over(self, monkeypatch):
        monkeypatch.setattr(D, "_api_client", lambda: None)
        out, err, via = D._run_model("p", "s", "opus", "", D._DRAFT_SCHEMA, 10, 1.0, FakeCli(), None)
        assert err is None and via == "claude CLI (no API key)"


def test_the_greeting_rule_names_the_corresponding_author_after_author():
    # Dan, 2026-12-07: "... Frontiers Research Integrity, and author Hong Chen,".
    rule = " ".join(D._SYSTEM["email"].split())
    assert '"Dear Frontiers in Medicine Editorial Office, Frontiers Research Integrity, and author Hong Chen,"' in rule
    assert '"Dear Science Advances Editorial Office and authors Wenru Su and Yehong Zhuo,"' in rule
    assert 'Only when no name is given: "..., and authors,"' in rule


# ------------------------------------------------------------ seed 42 note

def test_seed42_note_follows_the_seed_sentence():
    body = ("Dear editors,\n\nThe values match numbers generated by NumPy's legacy generator after "
            "setting the seed with np.random.seed(42). Each column is a normal draw.\n\n"
            "    np.random.seed(42)\n")
    out = D.add_seed42_note(body)
    assert ("np.random.seed(42). " + D.SEED42_NOTE + " Each column") in out
    assert out.count(D.SEED42_NOTE) == 1
    assert D.add_seed42_note(out) == out  # idempotent


def test_seed42_note_skips_abbreviations_and_digits():
    body = ("Each column equals draws after np.random.default_rng(42) for Figs. S9 and S11. "
            "In 49 of 51 columns the mean is round.")
    assert ("S11. " + D.SEED42_NOTE + " In 49") in D.add_seed42_note(body)
    body = "The cells match draws after np.random.seed(42). 1,489 cells equal the draws."
    assert ("seed(42). " + D.SEED42_NOTE + " 1,489") in D.add_seed42_note(body)


def test_seed42_note_for_r_code_but_not_an_unrelated_seed():
    r = "The dots match numbers from R's generator after set.seed(42). Each lies close."
    assert ("set.seed(42). " + D.SEED42_NOTE + " Each") in D.add_seed42_note(r)
    boot = "The only randomness mentioned is the bootstrap (seed 42), which does not concern these values."
    assert D.add_seed42_note(boot) == boot
    code_only = "The values match.\n\n    np.random.seed(42)\n"
    assert D.add_seed42_note(code_only) == code_only


def test_seed42_note_replaces_the_earlier_wording():
    body = "The values match draws after np.random.seed(42). Seed 42 is a standard seed value used in Python codes. Next."
    out = D.add_seed42_note(body)
    assert "standard seed value" not in out and out.count(D.SEED42_NOTE) == 1


# ------------------------------------------------- copy-paste findings


def _copy_paper(tmp_path):
    """A paper with an imported copy-paste run (archive + model review) and no
    findings.v2.json: the case the "Draft email" button refused before."""
    import hashlib
    import openpyxl

    proj = tmp_path / "proj"
    paper = proj / "PMC1.1"
    paper.mkdir(parents=True)
    (paper / "10.1234--x.xml").write_text(XML)
    book = openpyxl.Workbook()
    ws = book.active
    ws.title = "Sheet1"
    for title in ("Raw data for the Cold stress", "Raw data for the Salt stress"):
        ws.append([title])
        ws.append(["Gene", "0h", "12h"])
        ws.append(["ACT7", 13.5498, 13.5089 if "Cold" in title else 13.0089])
        ws.append([])
    src = tmp_path / "s2.xlsx"
    book.save(src)
    data = src.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    obj = proj / ".analysis_runs" / "objects" / sha[:2] / sha
    obj.parent.mkdir(parents=True)
    obj.write_bytes(data)
    fname = "x.zip.contents/Raw data/Table S2.xlsx"
    cell = lambda r, c, v: {"file": fname, "sheet": "Sheet1", "cell": f"{'ABC'[c]}{r}", "row": r, "col": c,
                            "value": v, "column": "0h"}
    group = {"kind": "aligned_block", "axis": "rows", "offset": 4, "n_identical": 1, "n_round_delta": 1,
             "cells_a": [cell(3, 1, 13.5498), cell(3, 2, 13.5089)],
             "cells_b": [cell(7, 1, 13.5498), cell(7, 2, 13.0089)], "id": "CP-aaa"}
    benign = {"kind": "repeated_value", "value": 1.0, "cells": [cell(3, 1, 1.0)], "id": "CP-bbb"}
    run = {"id": "cp_run1", "artifacts": {"source-0": {"sha256": sha, "size": len(data), "role": "input_file"}},
           "items": [{"id": "copy:PMC1.1:111", "source_id": "CP-aaa", "group": group,
                      "input_files": [{"name": fname, "path": "__runs/cp_run1/source-0"}]},
                     {"id": "copy:PMC1.1:222", "source_id": "CP-bbb", "group": benign,
                      "input_files": [{"name": fname, "path": "__runs/cp_run1/source-0"}]}]}
    (proj / ".analysis_runs" / "runs").mkdir(parents=True)
    (proj / ".analysis_runs" / "runs" / "cp_run1.json").write_text(json.dumps(run))
    (paper / "copy_review.json").write_text(json.dumps({"detector_run": "cp_run1", "review": {
        "paper_verdict": "worth_investigating", "summary": "Salt block copies the cold block.",
        "groups": [{"id": "CP-ccc", "verdict": "unclear", "reason": "a short repeat"},
                   {"id": "CP-aaa", "verdict": "concerning", "reason": "one digit edited"},
                   {"id": "CP-bbb", "verdict": "benign", "reason": "a ceiling value"}]}}))
    return paper


def test_copy_payload_takes_concerning_groups_with_their_table_titles(tmp_path):
    paper = _copy_paper(tmp_path)
    c = D.copy_payload(paper)
    assert [(g["id"], g["verdict"]) for g in c["groups"]] == [("CP-aaa", "concerning"), ("CP-ccc", "unclear")], \
        "concerning first, unclear as secondary, benign left out"
    assert c["files"] == ["Table S2.xlsx (in x.zip, folder Raw data)"]
    ctx = c["groups"][0]["table_context (rows above each copy and its own rows, first columns)"]
    assert any("Raw data for the Cold stress" in line for line in ctx["first copy"])
    assert any("Raw data for the Salt stress" in line for line in ctx["second copy"])
    assert "Table S2.xlsx :: Sheet1!C7 = 13.0089" in c["groups"][0]["detector"]["cells_b"][1]
    assert [g["id"] for g in D.copy_payload(paper, ["copy:PMC1.1:111"])["groups"]] == ["CP-ccc"], \
        "a ruled-out item is left out"
    assert D.copy_payload(paper, ["copy:PMC1.1:111", "CP-ccc"]) is None, "nothing left to draft from"


def test_copy_paste_paper_is_drafted_with_its_own_rules(tmp_path):
    paper = _copy_paper(tmp_path)
    cli = FakeCli()
    rec = D.run(paper, "email", who="Dan", run_cli=cli, fetch=fetch)
    assert rec["ok"], rec
    draft_call = cli.calls[-1]
    assert "COPY-PASTE FINDINGS" in draft_call["prompt"] and "Raw data for the Salt stress" in draft_call["prompt"]
    system = draft_call["argv"][draft_call["argv"].index("--append-system-prompt") + 1]
    assert "appear to be copied" in system and "REPRODUCTION SCRIPT" not in draft_call["prompt"]
    assert "[Screenshot:" in system and "significance of these duplications is unclear" in system
    assert "instrument output" not in system and "behind the results described in their paper" in system
    body = rec["draft"]["body"]
    assert "cell-by-cell" not in body and D.ATTACH_CLOSING not in body and D.CLOSING_PLAN in body
    assert rec["draft"]["copy_run"] == "cp_run1"


def test_cli_backend_never_touches_the_api(tmp_path):
    class Boom:
        def __getattr__(self, name):
            raise AssertionError("the API was used")
    cli = FakeCli()
    out, err, via = D._run_model("p", "s", "sonnet", "", D._DRAFT_SCHEMA, 10, 1.0, run_cli=cli,
                                 api=Boom(), cli_only=True)
    assert err is None and via == "claude CLI (setting)" and len(cli.calls) == 1


def test_backend_flag_reaches_run(tmp_path, monkeypatch):
    seen = {}
    monkeypatch.setattr(D, "run", lambda *a, **k: seen.update(k) or {"ok": True})
    D.main([str(tmp_path), "--backend", "cli"])
    assert seen["cli_only"] and not seen["api_only"]
    D.main([str(tmp_path), "--backend", "api"])
    assert seen["api_only"] and not seen["cli_only"]
    D.main([str(tmp_path), "--backend", "auto"])
    assert not seen["api_only"] and not seen["cli_only"]
    D.main([str(tmp_path)])                      # the Claude Code CLI by default (Dan, 2026-12-15)
    assert seen["cli_only"] and not seen["api_only"]


_JATS = """<?xml version="1.0"?>
<article><front><journal-meta><journal-title>J</journal-title></journal-meta><article-meta>
<title-group><article-title>WRKY genes under stress</article-title></title-group>
<abstract><p>qPCR of 19 genes under cold and salt.</p></abstract></article-meta></front>
<body><sec sec-type="intro"><title>Introduction</title><p>""" + "Background. " * 900 + """</p></sec>
<sec sec-type="materials|methods"><title>Methods</title><p>Cold and salt treatments were run separately in triplicate.</p></sec>
<table-wrap id="t2"><label>Table S2</label><caption><p>Ct values of reference genes per stress.</p></caption></table-wrap>
</body><back><sec sec-type="data-availability"><title>Data availability</title><p>Raw Ct data are in Table S2.</p></sec></back></article>"""


def test_copy_paste_draft_reads_methods_and_captions(tmp_path):
    paper = tmp_path / "PMC1.1"
    paper.mkdir()
    (paper / "PMC1.1.xml").write_text(_JATS)
    text, is_article = D.draft_paper_text(paper, copy=True)
    assert is_article
    assert "Cold and salt treatments were run separately" in text  # past the 8,000-char opening
    assert "**Table S2**" in text and "Raw Ct data are in Table S2" in text
    assert "Background." not in text
    opening, flag = D.draft_paper_text(paper, copy=False)  # image drafts keep the opening
    assert not flag and "Background." in opening
    prompt = D.draft_prompt("email", {}, [], [], "me", None, "", "", "", copy={"files": []},
                                 opening=text, opening_is_article=True)
    assert "every figure / table / supplementary caption" in prompt and "Table S2" in prompt


def test_copy_paste_draft_without_xml_falls_back_to_the_opening(tmp_path):
    paper = tmp_path / "PMC2.1"
    paper.mkdir()
    assert D.draft_paper_text(paper, copy=True) == ("", False)


def test_pubpeer_from_email():
    main = ("Dear Nature Communications editorial office and Ana Rivera,\n\n"
            "I am writing about \"T\", J 1, 2 (2026), doi:10.1/x.\n\n"
            "In Fig. 2, all 30 dots match R's generator.\n\n"
            "    set.seed(1)\n    z <- rnorm(30)  # Fig. 2 dots\n\n"
            "I ask the editors to assess this matter, and the authors to clarify how these values were obtained.")
    out = D.pubpeer_from_email(main, 'I am writing about "T", J 1, 2 (2026), doi:10.1/x.', "https://github.com/o/r")
    assert out.startswith("In Fig. 2, all 30 dots")
    assert "```r\nset.seed(1)\nz <- rnorm(30)  # Fig. 2 dots\n```" in out
    assert "I ask the authors to clarify" in out and "the editors" not in out, "a comment asks the authors only"
    assert out.endswith(D.pubpeer_repo_closing("https://github.com/o/r"))
    assert D.pubpeer_repo_closing("https://github.com/o/r", "Claude Sonnet 5.5") == ("[Code to reproduce these findings can be found in this Github repository](https://github.com/o/r). Note that the README.md in that repository, which contains more granular information, was written by an AI model, Claude Sonnet 5.5.")
    assert D.pubpeer_repo_closing("https://github.com/o/r").endswith("was written by an AI model.")
    assert D.pubpeer_from_email("A.", "", "").endswith("available on request.")
    assert D.pubpeer_from_email("A.", "", "", image=True) == "A."
    assert D._code_lang("rng('default');\nx = rand(3, 1);  % col") == "matlab"
    assert D._code_lang("import numpy as np\nnp.random.seed(42)") == "python"


def test_finding_from_email_is_the_finding_alone_with_fenced_code():
    main = ("Dear Editors and author A B,\n\nI am writing about \"T\", J 1, 2 (2026), doi:10.1/x.\n\n"
            "All 20 columns match MATLAB's generator after rng(0). The code looks like this:\n\n"
            "    rng(0); % seed\n    x = randn(20, 1); % column A\n\n"
            "The caption calls them measurements. No statement that they were simulated was found.\n\n"
            "I ask the editors to assess this matter, and the authors to clarify how these values were obtained.")
    md = D.finding_from_email(main, 'I am writing about "T", J 1, 2 (2026), doi:10.1/x.')
    assert md.startswith("All 20 columns match") and "Dear" not in md and "I am writing" not in md
    assert "```matlab\nrng(0); % seed\nx = randn(20, 1); % column A\n```" in md
    assert "I ask the editors" not in md and "Github" not in md
    assert md.endswith("No statement that they were simulated was found.")


def test_name_code_language_names_the_block_after_the_intro():
    email = ("In Fig. 2, 30 dots match.\n\nThe code to reproduce the columns looks like this:\n\n"
             "    set.seed(1)\n    z <- rnorm(30)\n\nThe paper says ...")
    assert "The R code to reproduce the columns looks like this:" in D.name_code_language(email)
    md = "A.\n\nThe code to reproduce the dots looks like this:\n\n```matlab\nrng(0);\nz = randn(5, 1);\n```"
    assert D.name_code_language(md).startswith("A.\n\nThe MATLAB code to reproduce the dots")
    py = "The code to reproduce them looks like this:\n\n    import numpy as np\n    np.random.seed(42)"
    assert D.name_code_language(py).startswith("The Python code to reproduce")
    plain = "The code to reproduce these findings is available on request."
    assert D.name_code_language(plain) == plain, "no code block after it"
    unknown = "The code to reproduce it looks like this:\n\n    x = 1"
    assert D.name_code_language(unknown) == unknown, "language not known"
    named = D.name_code_language(email)
    assert D.name_code_language(named) == named, "idempotent"


def test_numpy_code_that_names_matlab_calls_is_python():
    code = "import numpy as np\nnp.random.seed(5489)  # same stream as MATLAB rng('default')\nu = np.random.randn(5, 1)"
    assert D._code_lang(code) == "python"


def test_adjacent_code_blocks_are_joined_unless_languages_differ():
    fenced = "Intro:\n\n```python\nimport numpy as np\n```\n\n```python\nnp.random.seed(42)\nx = 1\n```\n\nAfter."
    assert D.join_code_blocks(fenced) == "Intro:\n\n```python\nimport numpy as np\nnp.random.seed(42)\nx = 1\n```\n\nAfter."
    email = "Intro:\n\n    import numpy as np\n\n    np.random.seed(42)\n\nAfter."
    assert D.join_code_blocks(email) == "Intro:\n\n    import numpy as np\n    np.random.seed(42)\n\nAfter."
    two = "```python\nimport numpy as np\n```\n\n```r\nset.seed(1)\n```"
    assert D.join_code_blocks(two) == two
    between = "```python\nimport numpy as np\n```\n\nThen:\n\n```python\nx = 1\n```"
    assert D.join_code_blocks(between) == between
    assert "```python\nimport numpy as np\nnp.random.seed(42)\n```" in D.pubpeer_from_email(email)


def test_the_on_request_availability_sentence_is_dropped():
    t = "The values are measurements. The Data Availability Statement says the data are available from the corresponding author upon reasonable request.\n\nNext."
    assert D.drop_on_request_availability(t) == "The values are measurements.\n\nNext."
    t = "A.\n\nThe Data Availability Statement says the data are available upon request from the first author.\n\nB."
    assert D.drop_on_request_availability(t) == "A.\n\nB."
    assert D.drop_on_request_availability('The Data Availability Statement reads "Not applicable."') == 'The Data Availability Statement reads "Not applicable."'
    assert D.drop_on_request_availability("code\n\n\nmore") == "code\n\n\nmore", "nothing else changes"


def test_springer_nature_journals_always_get_the_ethics_address():
    found = [{"name": "Ed", "role": "editor-in-chief", "email": "ed@nature.com", "source_url": "u", "verified": True}]
    to = D.with_publisher_contacts(found, {"doi": "10.1038/s41598-024-1"})
    assert [c["email"] for c in to] == ["ed@nature.com", D.SPRINGER_NATURE_ETHICS] and to[-1]["verified"]
    unverified = found + [{"name": "SN ethics", "role": "research integrity", "email": "Ethics.Reporting@springernature.com",
                           "source_url": "https://s", "verified": False}]
    to = D.with_publisher_contacts(unverified, {"doi": "10.1186/x"})
    assert [c["email"] for c in to].count(D.SPRINGER_NATURE_ETHICS) == 1 and to[-1]["verified"] and to[-1]["source_url"] == "https://s"
    assert D.with_publisher_contacts(found, {"doi": "10.3390/x", "publisher": "Springer Science and Business Media LLC"})[-1]["email"] == D.SPRINGER_NATURE_ETHICS
    assert D.with_publisher_contacts(found, {"doi": "10.3390/x", "publisher": "MDPI"}) == found


def test_the_greeting_names_the_springer_nature_team():
    g = lambda line: D.greet_springer_ethics(line + "\n\nBody.").split("\n")[0]
    assert g("Dear Nature Communications Editorial Office and author Dr. Claudio Luchinat,") == \
        "Dear Nature Communications Editorial Office, Springer Nature Research Integrity Team, and author Dr. Claudio Luchinat,"
    assert g("Dear Nature Communications Editorial Office, Gustavo Tontini, and authors Yi Zhang and Wenge Zhu,") == \
        "Dear Nature Communications Editorial Office, Springer Nature Research Integrity Team, Gustavo Tontini, and authors Yi Zhang and Wenge Zhu,"
    assert g("Dear Springer Nature Research Integrity and author Jing Shi,") == \
        "Dear Springer Nature Research Integrity Team and author Jing Shi,"
    assert g("Dear editors and authors,") == "Dear editors, Springer Nature Research Integrity Team, and authors,"
    assert g("Dear Scientific Reports Editorial Office,") == "Dear Scientific Reports Editorial Office and Springer Nature Research Integrity Team,"
    assert D.greet_springer_ethics("No greeting.") == "No greeting."
    assert g("Dear Springer Nature Research Integrity Group and author Ranfeng Wang,") == \
        "Dear Springer Nature Research Integrity Team and author Ranfeng Wang,"
    assert g("Dear Journal of Orthopaedic Surgery and Research editors and author Ravi Shankar Reddy,") == \
        "Dear Journal of Orthopaedic Surgery and Research editors, Springer Nature Research Integrity Team, and author Ravi Shankar Reddy,"


def test_repo_model_reads_commit_trailers_and_readme(tmp_path):
    import subprocess
    assert D.repo_model(None) == "" and D.repo_model(tmp_path / "none") == ""
    r = tmp_path / "repo"; r.mkdir()
    subprocess.run(["git", "init", "-q", str(r)], check=True)
    (r / "README.md").write_text("Prepared with AI assistance (Claude Opus 5.5).\n")
    assert D.repo_model(r) == "Claude Opus 5.5"
    subprocess.run(["git", "-C", str(r), "add", "."], check=True)
    subprocess.run(["git", "-C", str(r), "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m",
                    "x\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"], check=True)
    assert D.repo_model(r) == "Claude Sonnet 5.5 and Claude Opus 5.5"
