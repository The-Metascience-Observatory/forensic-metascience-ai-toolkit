"""The papers list can be narrowed to one model-review verdict.

A copy-paste paper folder may hold `copy_review.json` (a language-model
review of the detector's groups). The papers table offers a selector for its
verdicts; `lead_high` is the short list: worth investigating, high confidence."""
import json

from forensic_metascience_ai_toolkit.workbench.catalog import Catalog
from forensic_metascience_ai_toolkit.workbench.repository import Repository


def _paper(folder, title, verdict=None, confidence=None):
    folder.mkdir(parents=True)
    (folder / 'metadata.json').write_text(json.dumps({'title': title}), encoding='utf-8')
    if verdict:
        (folder / 'copy_review.json').write_text(json.dumps(
            {'reviewer_label': 'Sonnet review', 'review': {'paper_verdict': verdict, 'confidence': confidence}}),
            encoding='utf-8')


def test_papers_page_counts_and_filters_model_review_verdicts(tmp_path):
    root = tmp_path / 'project'
    papers = {
        'lead1': ('Lead one', 'worth_investigating', 'high'),
        'lead2': ('Lead two', 'worth_investigating', 'high'),
        'maybe': ('Maybe', 'worth_investigating', 'medium'),
        'odd': ('Odd', 'unclear', 'low'),
        'fp': ('Innocent', 'false_positive', 'high'),
        'none': ('Not reviewed', None, None),
    }
    for d, args in papers.items():
        _paper(root / d, *args)
    (root / 'bad').mkdir()
    (root / 'bad' / 'copy_review.json').write_text('not json', encoding='utf-8')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        for d in [*papers, 'bad']:
            c.map_paper('project', d, root / d)
        repo = Repository(c)
        repo.refresh('project', 'latest', None)

        def page(**kw):
            return repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0, **kw})

        everything = page()
        assert {o['value']: o['n'] for o in everything['reviews']} == {
            'lead_high': 2, 'worth_investigating': 3, 'unclear': 1, 'false_positive': 1, 'not_reviewed': 2}
        assert everything['pagination']['total'] == 7
        assert sorted(r['dir'] for r in page(review='lead_high')['papers']) == ['lead1', 'lead2']
        assert page(review='lead_high')['pagination']['total'] == 2
        assert sorted(r['dir'] for r in page(review='worth_investigating')['papers']) == ['lead1', 'lead2', 'maybe']
        # A malformed review counts as no review.
        assert sorted(r['dir'] for r in page(review='not_reviewed')['papers']) == ['bad', 'none']
        # Counts follow the search.
        assert {o['value']: o['n'] for o in page(q='lead one')['reviews']}['lead_high'] == 1
    finally:
        c.close()


def test_a_project_without_model_reviews_offers_no_selector(tmp_path):
    root = tmp_path / 'project'
    _paper(root / 'a', 'A')
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        c.register_root('project', root)
        c.map_paper('project', 'a', root / 'a')
        repo = Repository(c)
        repo.refresh('project', 'latest', None)
        got = repo.papers_page({'project': 'project', 'limit': 10, 'offset': 0})
        assert got['reviews'] == [] and [r['dir'] for r in got['papers']] == ['a']
    finally:
        c.close()
