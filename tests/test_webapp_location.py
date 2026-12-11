"""The toolkit finds the review webapp's checkout, or says there is none.

The webapp lives in the toolkit's `webapp/` (the 2026-12-05 split into its
own repository was abandoned); a checkout without it is still a normal install.
"""

from forensic_metascience_ai_toolkit import test_stack, webapp_constants, webapp_index
from forensic_metascience_ai_toolkit.webapp_location import ENV, WEBAPP_REPO, webapp_root


def test_the_folder_inside_the_repo_wins_then_the_sibling(tmp_path, monkeypatch):
    monkeypatch.delenv(ENV, raising=False)
    repo = tmp_path / "toolkit"
    repo.mkdir()
    assert webapp_root(repo) is None
    sibling = tmp_path / WEBAPP_REPO
    sibling.mkdir()
    assert webapp_root(repo) == sibling
    (repo / "webapp").mkdir()
    assert webapp_root(repo) == repo / "webapp"


def test_a_configured_folder_is_used_and_a_missing_one_is_not_guessed_around(tmp_path, monkeypatch):
    repo = tmp_path / "toolkit"
    (repo / "webapp").mkdir(parents=True)
    named = tmp_path / "elsewhere"
    monkeypatch.setenv(ENV, str(named))
    assert webapp_root(repo) is None  # named, absent: not the in-repo folder
    named.mkdir()
    assert webapp_root(repo) == named


def test_without_a_webapp_the_stack_runs_the_python_lanes_only(tmp_path, monkeypatch):
    monkeypatch.delenv(ENV, raising=False)
    repo = tmp_path / "toolkit"
    repo.mkdir()
    names = [name for name, _, _ in test_stack.stack_jobs(repo, ["-q"], "node")]
    assert names == ["python", "lint-inert"]


def test_with_a_sibling_webapp_the_stack_runs_its_checks_there(tmp_path, monkeypatch):
    monkeypatch.delenv(ENV, raising=False)
    repo = tmp_path / "toolkit"
    repo.mkdir()
    web = tmp_path / WEBAPP_REPO
    (web / "test").mkdir(parents=True)
    jobs = {name: cwd for name, _, cwd in test_stack.stack_jobs(repo, [], "node")}
    assert jobs["typescript"] == web and jobs["web-unit"] == web and jobs["python"] == repo


def test_without_a_webapp_the_constants_writer_writes_only_the_json(tmp_path, monkeypatch):
    monkeypatch.delenv(ENV, raising=False)
    repo = tmp_path / "toolkit"
    (repo / "docs").mkdir(parents=True)
    assert webapp_constants.target_path(repo) is None
    assert webapp_constants.write(repo) == [repo / "docs" / "severity_ladder.json"]


def test_the_index_goes_to_the_webapp_or_else_beside_the_local_cache(tmp_path, monkeypatch):
    monkeypatch.delenv("METASCIENCE_INDEX", raising=False)
    web = tmp_path / "web"
    web.mkdir()
    monkeypatch.setenv(ENV, str(web))
    assert webapp_index.default_index_path() == web / "data" / "index.json"
    monkeypatch.setenv(ENV, str(tmp_path / "gone"))
    monkeypatch.setenv("METASCIENCE_WORKBENCH_DB", str(tmp_path / "cache" / "workbench.sqlite3"))
    assert webapp_index.default_index_path() == tmp_path / "cache" / "index.json"
