import pytest
"""An idle service must not spend a core: no writes and no quadratic scans."""
import threading
from pathlib import Path

from forensic_metascience_ai_toolkit.workbench.catalog import Catalog
from forensic_metascience_ai_toolkit.workbench.monitor import FileMonitor, under


def test_under_matches_equal_and_contained_paths_only():
    paths = sorted(['/a/b', '/a/b/c.png', '/a/bc/d.png', '/a/b/e/f.png', '/z.png'])
    assert under(paths, {Path('/a/b')}) == {'/a/b', '/a/b/c.png', '/a/b/e/f.png'}
    assert under(paths, {Path('/a/bc/d.png'), Path('/nothing')}) == {'/a/bc/d.png'}
    assert under(paths, set()) == set()


class _Service:
    def __init__(self, catalog):
        self.catalog, self.index, self.local_wake = catalog, None, threading.Event()
        self.reconciled = []
    def reconcile_files(self, paths=None):
        self.reconciled.append(paths)


@pytest.mark.usefixtures("image_package")
def test_idle_prepare_and_video_poll_do_not_write(tmp_path):
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        monitor = FileMonitor(_Service(c))
        monitor.prepare()
        writes = c.db.total_changes
        for _ in range(5): monitor.prepare()
        assert c.db.total_changes == writes
        assert not c.db.in_transaction
        from forensic_metascience_ai_toolkit.workbench.service import Service
        s = Service(c, background=False)
        statements = []
        c.db.set_trace_callback(statements.append)
        for _ in range(3): assert s.videos.claim() is None
        assert not any('begin' in q.lower() or 'update' in q.lower() for q in statements), statements
    finally: c.close()


def test_monitor_verifies_only_files_at_or_under_changed_paths(tmp_path):
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        (tmp_path / 'p1').mkdir(); (tmp_path / 'p2').mkdir()
        a, b = tmp_path / 'p1' / 'a.png', tmp_path / 'p2' / 'b.png'
        a.write_bytes(b'a'); b.write_bytes(b'b')
        c.register_file(a); c.register_file(b)
        monitor = FileMonitor(_Service(c)); checked = []
        c.file_for = lambda sha: checked.append(sha)
        monitor.changed({(2, str(tmp_path / 'p1'))})
        assert len(checked) == 1
        assert monitor.service.reconciled == [{tmp_path / 'p1'}]
    finally: c.close()


def test_wal_is_checkpointed_and_truncated_only_when_idle(tmp_path):
    import time
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        reader = c.reader
        for n in range(200):
            with c.lock, c.db: c.db.execute('insert or replace into state values(?,?)', [f'k{n}', 'x' * 4000])
        wal = Path(f'{c.path}-wal')
        assert wal.stat().st_size > 100_000
        busy = time.monotonic()
        assert c.checkpoint_when_idle(busy, minimum=1) is None  # a request just ran
        result = c.checkpoint_when_idle(busy - 600, minimum=1)
        assert result is not None and result[0] == 0
        assert wal.stat().st_size == 0
        assert c.checkpoint_when_idle(busy - 600, minimum=1) is None  # not again so soon
        assert reader.execute("select count(*) from state").fetchone()[0] == 200
    finally: c.close()


def _papers_catalog(tmp_path, names):
    """A project root holding one folder per paper, each a shared paper record."""
    c = Catalog(tmp_path / 'cache.sqlite3')
    root = tmp_path / 'root'; root.mkdir()
    for name in names: (root / name).mkdir()
    c.register_root('project', root)
    c.apply_changes([('corpora', '[1]', {'id': 1, 'name': 'project'}),
                     *[('papers', f'[{i}]', {'id': i, 'corpus_id': 1, 'dir': name})
                       for i, name in enumerate(names, 1)]], 1)
    return c, root


@pytest.mark.usefixtures("image_package")
def test_a_change_reconciles_only_the_papers_it_touches_and_decodes_no_record(tmp_path):
    from forensic_metascience_ai_toolkit.workbench.service import Service
    c, root = _papers_catalog(tmp_path, ['a', 'b', 'c'])
    try:
        s = Service(c, background=False)
        s.reconcile_files()
        looked, decoded = [], []
        paper_path, records = c.paper_path, c.records
        c.paper_path = lambda project, directory: looked.append(directory) or paper_path(project, directory)
        c.records = lambda entity: decoded.append(entity) or records(entity)
        sources = lambda: {d: body['sources'] for _, d, body, _ in c.local_papers()}
        # A file made inside a paper folder: that paper, no other.
        (root / 'a' / 'a.pdf').write_bytes(b'%PDF')
        s.reconcile_files({root / 'a' / 'a.pdf'})
        assert looked == ['a'] and sources()['a']['pdf'] and not sources()['b']['pdf']
        # The folder itself named as changed.
        looked.clear(); (root / 'b' / 'b.xml').write_text('<article/>')
        s.reconcile_files({root / 'b'})
        assert looked == ['b'] and sources()['b']['xml']
        # A changed parent reaches every paper folder inside it.
        looked.clear(); (root / 'c' / 'c.pdf').write_bytes(b'%PDF')
        s.reconcile_files({root})
        assert sorted(looked) == ['a', 'b', 'c'] and sources()['c']['pdf']
        # A change somewhere else is no paper's business, and nothing above
        # read the paper records' bodies (22 MB on the live cache).
        looked.clear()
        s.reconcile_files({tmp_path / 'elsewhere' / 'x', Path('/nowhere/at/all')})
        assert looked == [] and 'papers' not in decoded
    finally: c.close()


@pytest.mark.usefixtures("image_package")
def test_the_folder_index_follows_new_records_roots_and_archiving(tmp_path):
    from forensic_metascience_ai_toolkit.workbench import project_admin
    from forensic_metascience_ai_toolkit.workbench.service import Service
    c, root = _papers_catalog(tmp_path, ['a'])
    try:
        s = Service(c, background=False)
        assert list(s._paper_folders()[0]) == [str(root / 'a')]
        assert s._paper_folders()[0] is s._paper_folders()[0]  # kept while nothing changed
        (root / 'b').mkdir()
        c.apply_changes([('papers', '[2]', {'id': 2, 'corpus_id': 1, 'dir': 'b'})], 2)
        assert sorted(s._paper_folders()[0]) == [str(root / 'a'), str(root / 'b')]
        other = tmp_path / 'other'; other.mkdir()
        c.map_paper('project', 'b', other)
        assert sorted(s._paper_folders()[0]) == sorted([str(root / 'a'), str(other)])
        project_admin.mark_archived(c, 'project', True)
        assert s._paper_folders()[0] == {}
    finally: c.close()


def test_the_watch_never_holds_the_temporary_or_home_folder(tmp_path, monkeypatch):
    from forensic_metascience_ai_toolkit.workbench import monitor as module
    temporary, home, data = tmp_path / 'tmp', tmp_path / 'home' / 'me', tmp_path / 'data'
    for folder in (temporary / 'live', temporary / 'gone', home / 'Downloads' / 'project', data / 'kept', data / 'lost'):
        folder.mkdir(parents=True)
    monkeypatch.setattr(module, 'shared_folders', lambda: ({temporary}, {temporary, home, *home.parents}))
    c = Catalog(tmp_path / 'cache.sqlite3')
    try:
        for name, folder in [('live', temporary / 'live'), ('gone', temporary / 'gone'), ('me', home),
                             ('project', home / 'Downloads' / 'project'), ('kept', data / 'kept'), ('lost', data / 'lost')]:
            c.register_root(name, folder)
        (temporary / 'gone').rmdir(); (data / 'lost').rmdir()
        watched = set(FileMonitor(_Service(c)).paths())
        # A deleted test folder used to leave /tmp itself watched (2026-12-18).
        assert str(temporary) not in watched and str(temporary / 'live') in watched
        assert str(home) not in watched and str(home.parent) not in watched
        assert {str(home / 'Downloads' / 'project'), str(home / 'Downloads')} <= watched
        # Elsewhere a missing folder is still watched for through its parent.
        assert {str(data / 'kept'), str(data)} <= watched
    finally: c.close()
