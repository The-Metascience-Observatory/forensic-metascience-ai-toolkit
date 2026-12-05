"""Paper verdicts: a reviewer's conclusion on the paper as a whole, read from
its `__paper__` review events (workbench.repository.paper_state)."""

from forensic_metascience_ai_toolkit.review_io import ALL_DECISIONS
from forensic_metascience_ai_toolkit.workbench.repository import PAPER_VERDICTS, paper_state


def ev(who, at, decision="unsure", **extra):
    return {"reviewer": who, "at": at, "decision": decision, "extra": extra, "item": "__paper__"}


def test_every_verdict_is_a_decision_the_service_accepts():
    assert set(PAPER_VERDICTS) <= ALL_DECISIONS


def test_no_events_is_no_review():
    assert paper_state([]) == {}


def test_a_verdict_names_who_gave_it_and_when():
    s = paper_state([ev("Dan", "2026-11-18T14:02:00Z", "true_issue", status="complete", verdict="true_issue")])
    assert s["verdict"] == "true_issue" and s["paper_status"] == "complete"
    assert (s["reviewed_by"], s["reviewed_at"]) == ("Dan", "2026-11-18T14:02:00Z")
    assert s["verdicts"] == [{"reviewer": "Dan", "verdict": "true_issue", "at": "2026-11-18T14:02:00Z"}]
    assert s["verdict_conflict"] is False


def test_an_old_mark_reviewed_has_no_verdict():
    # Before verdicts, "Mark paper reviewed" saved decision 'unsure' with no
    # extra.verdict: reviewed, but no conclusion was given.
    s = paper_state([ev("Dan", "2026-11-01T10:00:00Z", status="complete")])
    assert s["paper_status"] == "complete" and s["verdict"] is None and s["verdicts"] == []


def test_a_changed_verdict_replaces_the_reviewers_earlier_one():
    s = paper_state([ev("Dan", "2026-11-18T15:00:00Z", "false_positive", status="complete", verdict="false_positive"),
                     ev("Dan", "2026-11-18T14:00:00Z", "true_issue", status="complete", verdict="true_issue")])
    assert s["verdict"] == "false_positive" and len(s["verdicts"]) == 1


def test_reviewers_who_disagree_give_no_agreed_verdict():
    s = paper_state([ev("Dan", "2026-11-18T14:00:00Z", "true_issue", status="complete", verdict="true_issue"),
                     ev("Greg", "2026-11-18T16:00:00Z", "unsure", status="complete", verdict="unsure")])
    assert s["verdict"] is None and s["verdict_conflict"] is True
    assert [v["reviewer"] for v in s["verdicts"]] == ["Dan", "Greg"]
    assert s["reviewed_by"] == "Greg"


def test_a_later_pubpeer_event_does_not_unmark_the_paper():
    s = paper_state([ev("Dan", "2026-11-18T14:00:00Z", "true_issue", status="complete", verdict="true_issue"),
                     ev("Greg", "2026-11-18T16:00:00Z", submitted_to_pubpeer=True)])
    assert s["paper_status"] == "complete" and s["submitted_to_pubpeer"] is True and s["verdict"] == "true_issue"


def test_a_verdict_carries_its_reviewers_note():
    e = ev("Opus 5.5", "2026-12-03T21:10:00Z", "true_issue", status="complete", verdict="true_issue")
    e["note"] = "Figure S5 trial 22 equals trial 6 of another protein."
    s = paper_state([e, ev("Dan", "2026-12-03T22:00:00Z", "unsure", status="complete", verdict="unsure")])
    notes = {v["reviewer"]: v.get("note") for v in s["verdicts"]}
    assert notes == {"Opus 5.5": "Figure S5 trial 22 equals trial 6 of another protein.", "Dan": None}
