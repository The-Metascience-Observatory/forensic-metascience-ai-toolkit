"""Paper folders sorted into grouping folders of a project root.

The 2026-11-17 RNG triage moved 36 of rng_europepmc_screen_pdfs's 54 paper
folders into `likely_innocent/` and `screen_artefacts/`. The catalog still
held each folder's old top-level path, so the papers table showed their
folder names instead of their titles, and the review page could not reach
their files. A recorded paper is now also found one level down, by exact
folder name, when exactly one grouping folder holds it."""
import json

import pytest

from forensic_metascience_ai_toolkit.workbench.catalog import (
    Catalog, grouped_paper_folder, grouped_paper_folders)
from forensic_metascience_ai_toolkit.workbench.repository import Repository


def _paper(folder, title):
    folder.mkdir(parents=True)
    (folder / 'metadata.json').write_text(json.dumps({'title': title}), encoding='utf-8')


def test_finds_a_paper_one_level_down_by_exact_name(tmp_path):
    _paper(tmp_path / 'screen_artefacts' / '10.1--a', 'A')
    _paper(tmp_path / 'top', 'Top')
    assert grouped_paper_folder(tmp_path, '10.1--a') == tmp_path / 'screen_artefacts' / '10.1--a'
    for bad in ('10.1', 'top', 'screen_artefacts/10.1--a', '..', '.', ''):
        assert grouped_paper_folder(tmp_path, bad) is None
    assert grouped_paper_folders(tmp_path) == {'10.1--a': tmp_path / 'screen_artefacts' / '10.1--a'}


def test_a_name_in_two_groups_is_ambiguous(tmp_path):
    _paper(tmp_path / 'g1' / 'p', 'one')
    _paper(tmp_path / 'g2' / 'p', 'two')
    assert grouped_paper_folder(tmp_path, 'p') is None
    assert grouped_paper_folders(tmp_path) == {}


def test_symlinked_group_is_not_followed(tmp_path):
    _paper(tmp_path / 'outside' / 'p', 'P')
    (tmp_path / 'root').mkdir()
    (tmp_path / 'root' / 'g').symlink_to(tmp_path / 'outside')
    assert grouped_paper_folder(tmp_path / 'root', 'p') is None
    assert grouped_paper_folders(tmp_path / 'root') == {}


def test_known_and_paper_folders_are_not_entered(tmp_path):
    _paper(tmp_path / 'known' / 'sub', 'x')       # a known paper's own subfolder
    _paper(tmp_path / 'paperish', 'y')            # holds metadata.json: a paper
    (tmp_path / 'paperish' / 'forensic_review').mkdir()
    assert grouped_paper_folders(tmp_path, skip={'known'}) == {}


def test_paper_path_and_titles_follow_a_moved_folder(tmp_path):
    root = tmp_path / 'project'
    _paper(root / 'stays', 'Stays put')
    _paper(root / 'moves', 'Was moved')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        for d in ('stays', 'moves'):
            c.map_paper('project', d, root / d)
        # The triage sort moves one folder after it was recorded.
        (root / 'screen_artefacts').mkdir()
        (root / 'moves').rename(root / 'screen_artefacts' / 'moves')
        assert c.paper_path('project', 'moves') == root / 'screen_artefacts' / 'moves'
        assert c.paper_path('project', 'stays') == root / 'stays'
        # A folder the project does not record is still refused.
        (root / 'screen_artefacts' / 'unrecorded').mkdir()
        with pytest.raises(ValueError, match='Invalid paper directory'):
            c.paper_path('project', 'unrecorded')
        repo = Repository(c)
        repo.refresh('project', 'latest', None)
        rows = repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0})['papers']
        assert {r['dir']: r.get('title') for r in rows} == {'stays': 'Stays put', 'moves': 'Was moved'}
    finally:
        c.close()


def test_papers_page_reports_and_filters_grouping_folders(tmp_path):
    """The papers table shows each paper's triage group and can list one group:
    `folder_group` per row, `groups` counts (top level first), `group` filter."""
    root = tmp_path / 'project'
    for d, title in (('lead', 'Lead'), ('inn', 'Innocent'), ('art1', 'Artefact 1'), ('art2', 'Artefact 2')):
        _paper(root / d, title)
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        for d in ('lead', 'inn', 'art1', 'art2'):
            c.map_paper('project', d, root / d)
        (root / 'likely_innocent').mkdir()
        (root / 'screen_artefacts').mkdir()
        (root / 'inn').rename(root / 'likely_innocent' / 'inn')
        for d in ('art1', 'art2'):
            (root / d).rename(root / 'screen_artefacts' / d)
        repo = Repository(c)
        repo.refresh('project', 'latest', None)

        def page(**kw):
            return repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0, **kw})

        everything = page()
        assert {r['dir']: r['folder_group'] for r in everything['papers']} == {
            'lead': None, 'inn': 'likely_innocent', 'art1': 'screen_artefacts', 'art2': 'screen_artefacts'}
        assert everything['groups'] == [{'name': None, 'n': 1}, {'name': 'likely_innocent', 'n': 1},
                                        {'name': 'screen_artefacts', 'n': 2}]
        assert [r['dir'] for r in page(group='top')['papers']] == ['lead']
        assert sorted(r['dir'] for r in page(group='screen_artefacts')['papers']) == ['art1', 'art2']
        assert page(group='screen_artefacts')['pagination']['total'] == 2
        # Counts follow the search; the group filter applies after them.
        searched = page(q='artefact 1', group='top')
        assert searched['groups'] == [{'name': None, 'n': 0}, {'name': 'screen_artefacts', 'n': 1}]
        assert searched['papers'] == []
    finally:
        c.close()


def test_a_project_without_groups_reports_none(tmp_path):
    root = tmp_path / 'project'
    _paper(root / 'a', 'A')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        c.map_paper('project', 'a', root / 'a')
        repo = Repository(c)
        repo.refresh('project', 'latest', None)
        got = repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0, 'group': 'top'})
        assert got['groups'] == [] and [r['dir'] for r in got['papers']] == ['a']
        assert got['papers'][0]['folder_group'] is None
    finally:
        c.close()


def test_papers_page_sees_a_folder_moved_after_the_list_was_cached(tmp_path):
    """The triage moves a folder after the service has listed the project, with
    no catalog change: the group follows within GROUPS_TTL, not at the next
    catalog change (2026-11-18: a screen artefact still listed as top level)."""
    root = tmp_path / 'project'
    _paper(root / 'p', 'P')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        c.map_paper('project', 'p', root / 'p')
        repo = Repository(c)
        repo.refresh('project', 'latest', None)

        def group():
            return repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0})['papers'][0]['folder_group']

        assert group() is None
        (root / 'screen_artefacts').mkdir()
        (root / 'p').rename(root / 'screen_artefacts' / 'p')
        repo.refresh('project', 'latest', None)        # same catalog version: rows stay cached
        repo._groups_read['project'] -= Repository.GROUPS_TTL + 1
        assert group() == 'screen_artefacts'
        assert [r['dir'] for r in repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0,
                                                     'group': 'top'})['papers']] == []
    finally:
        c.close()


def test_papers_page_leaves_out_a_local_only_paper_whose_folder_is_gone(tmp_path):
    """A paper known only from a local folder mapping, whose folder was merged
    into another project, is not listed as top level (2026-11-18: three
    merged PDF-screen papers made "Top level (19)" for 16 folders)."""
    import shutil
    root = tmp_path / 'project'
    _paper(root / 'kept', 'Kept')
    _paper(root / 'merged', 'Merged')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        c.map_paper('project', 'kept', root / 'kept')
        c.map_paper('project', 'merged', root / 'merged')
        repo = Repository(c)
        repo.refresh('project', 'latest', None)

        def page(**kw):
            r = repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0, **kw})
            return sorted(p['dir'] for p in r['papers'])

        assert page() == ['kept', 'merged']
        shutil.move(str(root / 'merged'), str(tmp_path / 'elsewhere'))
        repo._groups_read['project'] -= Repository.GROUPS_TTL + 1
        assert page() == ['kept'] and page(group='top') == ['kept']
        assert c.unmap_paper('project', 'merged') == {'removed': 1}
        assert c.unmap_paper('project', 'merged') == {'removed': 0}
        assert [d for _, d, _, _ in c.local_papers('project')] == ['kept']
    finally:
        c.close()


def test_papers_table_sort_values_for_viewed_pubpeer_and_review():
    from forensic_metascience_ai_toolkit.workbench import repository as R
    seen = {'viewed': {'viewed': True, 'source': 'recorded'}}
    assert R._viewed_rank(seen) == 1
    assert R._viewed_rank({'viewed': {'viewed': False}}) == 0
    assert R._viewed_rank({}) == 0, "no record is no view on file"
    assert R._viewed_rank({'viewed': {'source': 'unreadable', 'viewed': None}}) is None
    assert R._pubpeer_rank({'pubpeer': {'has_entry': True, 'n_comments': 3}}) == 3
    assert R._pubpeer_rank({'pubpeer': {'has_entry': False}}) is None
    order = [{'review': {}},
             {'review': {'reviewed': True}},
             {'review': {'paper_status': 'complete', 'verdict': 'false_positive'}},
             {'review': {'paper_status': 'complete', 'verdict': 'very_minor'}},
             {'review': {'paper_status': 'complete', 'verdict': 'correct_minor'}},
             {'review': {'paper_status': 'complete', 'verdict': 'true_issue'}},
             {'review': {'paper_status': 'complete', 'verdict_conflict': True}}]
    ranks = [R._review_rank(r) for r in order]
    assert ranks == sorted(ranks) and len(set(ranks)) == 7


def test_untriaged_top_level_papers_are_listed_as_awaiting_triage(tmp_path):
    """In a project whose papers get a triage note, a top-level paper without
    one is listed under "awaiting_triage", not as a top-level finding
    (2026-11-20: a plot-jitter artefact listed as top level until triage moved
    it); its folder is still the top level, and it moves once triaged."""
    root = tmp_path / 'project'
    for d in ('lead', 'new'):
        _paper(root / d, d)
    (root / 'lead' / 'rng_triage.md').write_text('Verdict: borderline\n')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        for d in ('lead', 'new'):
            c.map_paper('project', d, root / d)
        repo = Repository(c)
        repo.refresh('project', 'latest', None)

        def page(**kw):
            return repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0, **kw})

        got = page()
        assert {r['dir']: (r['folder_group'], r['list_group']) for r in got['papers']} == {
            'lead': (None, None), 'new': (None, 'awaiting_triage')}
        assert got['groups'] == [{'name': None, 'n': 1}, {'name': 'awaiting_triage', 'n': 1}]
        assert [r['dir'] for r in page(group='top')['papers']] == ['lead']
        assert [r['dir'] for r in page(group='awaiting_triage')['papers']] == ['new']
        # Triaged: it joins the top level within GROUPS_TTL.
        (root / 'new' / 'rng_triage.md').write_text('Verdict: finding\n')
        repo._groups_read['project'] -= Repository.GROUPS_TTL + 1
        assert sorted(r['dir'] for r in page(group='top')['papers']) == ['lead', 'new']
    finally:
        c.close()
