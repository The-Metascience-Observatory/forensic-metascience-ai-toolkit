"""Model opinions in the image queue: the explicit column, the sidecar import
and the filter with its facet counts. Machine opinions, never decisions."""
import json
import sqlite3

import pytest

from forensic_metascience_ai_toolkit.workbench.catalog import Catalog
from forensic_metascience_ai_toolkit.workbench import image_review_host
from forensic_metascience_ai_toolkit.workbench.queue_fields import (
    model_opinion_categories, model_opinion_filter, model_opinion_value)
image_review_host.configure_service()
from metascience_observatory_image_analysis.review_workbench.local_images import ImageCatalog,LocalImages  # noqa: E402
from metascience_observatory_image_analysis.review_workbench.local_image_import import (  # noqa: E402
    copy_cache,project_run,import_model_opinions,read_model_opinions,MODEL_OPINIONS_SIDECAR)
from forensic_metascience_ai_toolkit.workbench.repository import Repository  # noqa: E402


def opinion(category,model='claude-haiku-5-5',version='reuse-scan-triage-v2'):
    return dict(model=model,category=category,confidence='medium',reason=f'because {category}',prompt_version=version)


#: What the sealed items carry before any sidecar: x_1 has an old (v1) opinion.
SEALED={'x_1':[opinion('legitimate_repeat',version='reuse-scan-triage-v1')]}


def seed(c):
    records={
        'corpora':[{'id':1,'name':'project'}],
        'papers':[{'id':1,'corpus_id':1,'dir':'PMC1'},{'id':2,'corpus_id':1,'dir':'PMC2'}],
        'runs':[{'id':1,'run_uid':'r1','paper_id':1,'component':'image_forensics','status':'complete','execution_status':'completed','analysed_at':'2026-11-22','execution_uid':'e1'}],
        'executions':[{'execution_uid':'e1','corpus_id':1,'name':'Scan','status':'completed','requested_components':['image_forensics']}],
        'component_items':[{'id':i+1,'run_id':1,'owner_paper_id':1,'item_uid':f'x_{i}','record':{
            'id':f'x_{i}','sentence':f'Pair {i}','kind':'cross','detector_kind':'cross_paper_image_reuse',
            'paper':{'dir':'PMC1'},'papers':[{'dir':'PMC1'},{'dir':'PMC2'}],'panels':[],'rank':{'score':i},
            **({'model_triage':SEALED[f'x_{i}']} if f'x_{i}' in SEALED else {})}} for i in range(8)],
    }
    c.apply_changes([(entity,json.dumps([r.get('id') or r.get('execution_uid')]),r) for entity,rows in records.items() for r in rows],1)


@pytest.fixture
def store(tmp_path):
    source=Catalog(tmp_path/'shared.sqlite3');seed(source)
    for raw in source.records('component_items'):
        source.save_detail('component_items',json.dumps([raw['id']]),raw,source.record_token('component_items',json.dumps([raw['id']])))
    c=ImageCatalog(tmp_path/'images.sqlite3');copy_cache(c,source.path)
    project_run(c,'project',1)
    LocalImages(c).rebuild_latest('project')
    with c.db:c.db.execute("insert or ignore into image_projects(project,ready) values('project',1)")
    with c.db:c.db.execute("update image_projects set ready=1 where project='project'")
    yield c
    c.close();source.close()


def sidecar(root,lines):
    path=root/MODEL_OPINIONS_SIDECAR;path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(''.join((line if isinstance(line,str) else json.dumps(line))+'\n' for line in lines),encoding='utf-8')
    return path


def ids(images,**args):
    return sorted(i['id'] for i in images.feed(dict(project='project',run='latest',verdict='all',limit=100,**args))['items'])


def test_queue_value_is_the_sorted_distinct_categories_or_not_screened():
    item={'model_triage':[opinion('possible_improper_reuse'),opinion('cannot_tell','claude-sonnet-5-5'),opinion('cannot_tell','m3'),
                          {'category':'no_model_named'},{'model':'m','category':'Bad Category!'},'junk']}
    assert model_opinion_categories(item)==['cannot_tell','possible_improper_reuse']
    assert model_opinion_value(item)==',cannot_tell,possible_improper_reuse,'
    assert model_opinion_value({})==',not_screened,' and model_opinion_value({'model_triage':None})==',not_screened,'
    # An empty selection is no restriction; a JSON string is what the web sends.
    assert model_opinion_filter({}) is None and model_opinion_filter({'model_opinions':[]}) is None and model_opinion_filter({'model_opinions':'[]'}) is None
    assert model_opinion_filter({'model_opinions':'["cannot_tell","not_screened"]'})==['cannot_tell','not_screened']


def test_a_new_store_has_the_column_and_projects_sealed_opinions(store):
    assert store.has_model_opinion_column()
    rows=dict(store.reader.execute('select item,model_opinion from image_queue'))
    assert rows['x_1']==',legitimate_repeat,' and rows['x_0']==',not_screened,'
    images=LocalImages(store)
    assert ids(images,model_opinions=['legitimate_repeat'])==['x_1']
    assert len(ids(images,model_opinions=['not_screened']))==7 and len(ids(images))==8 and len(ids(images,model_opinions=[]))==8
    facets=images.feed_facets(dict(project='project',run='latest',verdict='all'))
    assert facets['model_opinion_counts']=={'legitimate_repeat':1,'not_screened':7}
    row=next(i for i in images.feed(dict(project='project',run='latest',verdict='all',limit=100))['items'] if i['id']=='x_1')
    assert row['model_opinions']==['legitimate_repeat']


def test_an_existing_store_is_not_altered_until_asked_and_reads_as_not_screened(store,tmp_path):
    """A store that already holds rows keeps its schema when a worker opens it;
    only the explicit action adds the column, without rewriting any row."""
    path=store.path
    with store.db:store.db.execute('alter table image_queue drop column model_opinion')
    reopened=ImageCatalog(path)
    try:
        assert not reopened.has_model_opinion_column(),'opening a populated store must not migrate it'
        images=LocalImages(reopened)
        assert len(ids(images,model_opinions=['not_screened']))==8 and ids(images,model_opinions=['legitimate_repeat'])==[]
        assert images.feed_facets(dict(project='project',run='latest',verdict='all'))['model_opinion_counts']=={},'no column: no counts and no extra query'
        project_run(reopened,'project',1)  # ordinary projection still works without the column
        before=reopened.reader.execute('select count(*),sum(length(summary)) from image_queue').fetchone()
        version=reopened.reader.execute('pragma schema_version').fetchone()[0]
        assert reopened.ensure_model_opinion_column() is True
        assert reopened.ensure_model_opinion_column() is False,'idempotent'
        assert reopened.has_model_opinion_column()
        assert reopened.reader.execute('select count(*),sum(length(summary)) from image_queue').fetchone()==before
        assert reopened.reader.execute('pragma schema_version').fetchone()[0]==version+1,'one schema change, no table rebuild'
        # Rows written before the column existed are NULL and read as not screened.
        assert reopened.reader.execute('select count(*) from image_queue where model_opinion is null').fetchone()[0]==8
        assert len(ids(LocalImages(reopened),model_opinions=['not_screened']))==8
        # A second connection that was open before the ALTER sees the column without reopening.
        assert store.has_model_opinion_column()
    finally:reopened.close()


def test_sidecar_replaces_opinions_of_current_items_and_touches_nothing_else(store,tmp_path):
    images=LocalImages(store)
    images.save_review(dict(project='project',run='r1',item='x_2',reviewer='Dan',decision='unsure',event_id='e-keep'))
    runs_before=store.rows_for('runs');events_before=store.reader.execute('select event_id,body from image_events').fetchall()
    path=sidecar(tmp_path,[
        {'item':'x_0','opinions':[opinion('possible_improper_reuse'),opinion('cannot_tell','claude-sonnet-5-5')]},
        {'item':'x_1','opinions':[opinion('version_or_correction')]},     # replaces the sealed v1 opinion
        {'item':'x_2','opinions':[opinion('cannot_tell')]},
        {'item':'x_3','opinions':[opinion('possible_improper_reuse')]},
        {'item':'x_4','opinions':[opinion('furniture_or_template')]},
        {'item':'x_4','opinions':[opinion('credited_reproduction')]},     # the last line for an item wins
        {'item':'no_such_item','opinions':[opinion('cannot_tell')]},
        'not json at all',
        {'item':'x_5'},
    ])
    report=import_model_opinions(store,'project',tmp_path)
    assert report['state']=='imported' and report['runs']==1 and report['items']==8
    assert report['updated']==5 and report['unchanged']==0 and report['lines']==6
    assert report['lines_without_item']==1 and report['lines_without_item_examples']==['no_such_item']
    assert report['not_screened']==3 and len(report['problems'])==2
    by_item,sha,_=read_model_opinions(path)
    assert report['sha256']==sha
    full=store.detail('component_items',json.dumps([2]))['record']
    assert [o['category'] for o in full['model_triage']]==['version_or_correction']
    assert full['model_opinion_source']=={'sidecar':MODEL_OPINIONS_SIDECAR,'sha256':sha,'prompt_versions':['reuse-scan-triage-v2']}
    assert 'model_opinion_source' not in store.detail('component_items',json.dumps([7]))['record']
    # The item page (`item_core`) now shows the sidecar's opinions.
    core=images.item(dict(project='project',run='latest',item='x_1'),compact=True)
    assert [o['category'] for o in core['model_triage']]==['version_or_correction']
    # ANY of the chosen categories; an item with two counts under both.
    assert ids(images,model_opinions=['possible_improper_reuse','cannot_tell'])==['x_0','x_2','x_3']
    assert ids(images,model_opinions=json.dumps(['credited_reproduction']))==['x_4']
    assert ids(images,model_opinions=['furniture_or_template'])==[] and ids(images,model_opinions=['legitimate_repeat'])==[]
    assert ids(images,model_opinions=['not_screened'])==['x_5','x_6','x_7']
    assert ids(images,model_opinions=['cannot'])==[],'a category matches whole, never as a substring'
    facets=images.feed_facets(dict(project='project',run='latest',verdict='all',model_opinions=['cannot_tell']))
    assert facets['model_opinion_counts']=={'cannot_tell':2,'credited_reproduction':1,'not_screened':3,'possible_improper_reuse':2,'version_or_correction':1}
    # The counts follow the OTHER filters (here: undecided only drops x_2).
    undecided=images.feed_facets(dict(project='project',run='latest',verdict='all',undecided=True))
    assert undecided['model_opinion_counts']['cannot_tell']==1
    # Navigation uses the same filter.
    nav=images.navigation(dict(project='project',run='latest',item='x_0',verdict='all',model_opinions=['possible_improper_reuse','cannot_tell']))
    assert nav['total']==3
    # Nothing but details and queue rows moved: runs, events and the decision stand.
    assert store.rows_for('runs')==runs_before
    assert store.reader.execute('select event_id,body from image_events').fetchall()==events_before
    assert images.item(dict(project='project',run='r1',item='x_2'))['decision']['decision']=='unsure'
    assert store.reader.execute('select count(*) from image_queue').fetchone()[0]==8
    # Unchanged sidecar: nothing is rewritten.
    again=import_model_opinions(store,'project',tmp_path)
    assert again['updated']==0 and again['unchanged']==5 and again['not_screened']==3


def test_no_sidecar_changes_nothing_not_even_the_schema(store,tmp_path):
    with store.db:store.db.execute('alter table image_queue drop column model_opinion')
    reopened=ImageCatalog(store.path)
    try:
        assert import_model_opinions(reopened,'project',tmp_path)['state']=='no_sidecar'
        assert not reopened.has_model_opinion_column()
        sidecar(tmp_path,[{'item':'x_6','opinions':[opinion('own_earlier_figure')]}])
        report=import_model_opinions(reopened,'project',tmp_path)
        assert report['updated']==1 and reopened.has_model_opinion_column()
        # Every current row was re-projected, so the sealed v1 opinion on x_1 is filterable too.
        assert dict(reopened.reader.execute("select item,model_opinion from image_queue where item in ('x_1','x_6','x_0')"))=={
            'x_0':',not_screened,','x_1':',legitimate_repeat,','x_6':',own_earlier_figure,'}
    finally:reopened.close()


@pytest.mark.usefixtures("image_package")
def test_shared_queue_filters_and_counts_the_same_way(tmp_path):
    c=Catalog(tmp_path/'cache.sqlite3');seed(c)
    try:
        r=Repository(c);r.refresh()
        base=dict(project='project',run='r1',verdict='all',judgments=None,limit=100)
        assert [i['id'] for i in r.feed({**base,'model_opinions':['legitimate_repeat']})['items']]==['x_1']
        assert r.feed({**base,'model_opinions':'["not_screened"]'})['pagination']['total']==7
        assert r.feed(base)['model_opinion_counts']=={'legitimate_repeat':1,'not_screened':7}
        assert r.feed({**base,'model_opinions':[]})['pagination']['total']==8
    finally:c.close()
