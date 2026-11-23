"""XML article view: a missing PDF is a named gap plus a DOI link."""
from forensic_metascience_ai_toolkit.extraction.xml_html import article_view, doi_url


def _xml(tmp_path, body, doi="10.1234/demo"):
    paper = tmp_path / "10.1234--demo"
    paper.mkdir()
    (paper / "10.1234--demo.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<article><front><article-meta>'
        f'<article-id pub-id-type="doi">{doi}</article-id>'
        '<title-group><article-title>XML Only Paper</article-title></title-group>'
        '</article-meta></front>'
        f'<body>{body}</body></article>',
        encoding="utf-8",
    )
    return paper


def test_xml_only_renders_html_and_offers_a_doi_link(tmp_path):
    paper = _xml(tmp_path, "<sec><title>Results</title>"
                 "<p>The mean was 48.90.</p></sec>")
    view = article_view(paper)
    assert view["mode"] == "xml"
    assert view["has_pdf"] is False
    assert "XML Only Paper" in view["html"]
    assert "The mean was 48.90." in view["html"]
    assert view["doi_url"] == "https://doi.org/10.1234/demo"
    assert view["warning"] and "PDF not available" in view["warning"]
    assert "using XML" in view["warning"]


def test_a_pdf_wins_over_xml(tmp_path):
    paper = _xml(tmp_path, "<sec><title>R</title><p>x</p></sec>")
    (paper / "10.1234--demo.pdf").write_bytes(b"%PDF-1.4")
    view = article_view(paper)
    assert view["mode"] == "pdf"
    assert view["has_pdf"] is True
    assert view["warning"] is None
    # XML HTML is still built so a highlight that only exists in XML can
    # switch the pane.
    assert view["has_xml"] is True
    assert view["html"] and "x" in view["html"]


def test_nothing_at_all_still_offers_the_doi(tmp_path):
    paper = tmp_path / "10.9999--empty"
    paper.mkdir()
    (paper / "placeholder.txt").write_text("x")
    view = article_view(paper)
    assert view["mode"] == "none"
    assert view["doi_url"] == "https://doi.org/10.9999/empty"
    assert "Try downloading" in view["warning"]


def test_doi_url_normalises():
    assert doi_url("10.1/x") == "https://doi.org/10.1/x"
    assert doi_url("https://doi.org/10.1/x") == "https://doi.org/10.1/x"
    assert doi_url(None) is None
    assert doi_url("not-a-doi") is None


def test_figures_keep_extended_data_identity_and_complete_captions(tmp_path):
    import json
    from forensic_metascience_ai_toolkit.extraction.xml_html import article_media
    caption = 'Full caption ' * 160
    paper = _xml(tmp_path, '<sec><title>Results</title><p>Read the figures.</p>'
                 '<fig id="F1"><label>Figure 1</label><caption><p>Main caption</p></caption>'
                 '<graphic href="main.png"/></fig>'
                 f'<fig id="F5"><label>Extended Data Figure 1</label><caption><p>{caption}</p></caption>'
                 '<graphic href="extended.png"/></fig></sec>')
    folder = paper/'pmc_figures'; folder.mkdir()
    rows = []
    for fid, name in [('F1', 'main.png'), ('F5', 'extended.png')]:
        (folder/name).write_bytes(b'image')
        rows.append(dict(id=fid, href=name, file=name, figure_label='Figure 1', caption='truncated'))
    (folder/'manifest.json').write_text(json.dumps(dict(figures=rows)))
    view = article_media(article_view(paper), 'p&x', paper.name)
    assert view['html'].count('<img ') == 2
    assert view['html'].count('id="xml-figure-') == 2
    assert 'Extended Data Figure 1' in view['html']
    assert caption.strip() in view['html']
    assert 'truncated' not in view['html']
    assert 'project=p%26x' in view['html']
    assert [f['graphics'][0]['relpath'] for f in view['figures']] == ['pmc_figures/main.png', 'pmc_figures/extended.png']


def test_multiple_graphics_and_unsafe_or_missing_artwork(tmp_path):
    from forensic_metascience_ai_toolkit.extraction.xml_html import article_media
    paper = _xml(tmp_path, '<fig id="f"><label>Figure 1</label><caption><p>&lt;script&gt;caption</p></caption>'
                 '<graphic href="one.png"/><graphic href="two.png"/>'
                 '<graphic href="../escape.png"/><graphic href="https://example.com/x.png"/></fig>')
    (paper/'one.png').write_bytes(b'image'); (paper/'two.png').write_bytes(b'image')
    (tmp_path/'escape.png').write_bytes(b'image')
    view = article_media(article_view(paper), 'p', paper.name)
    assert view['html'].count('<img ') == 2
    assert view['html'].count('Image unavailable on this computer') == 2
    assert '<script>' not in view['html']
    assert '&lt;script&gt;' in view['html']
    assert 'example.com' not in view['html']


def test_elsevier_locator_is_resolved_without_a_graphic_tag(tmp_path):
    import json
    from forensic_metascience_ai_toolkit.extraction.xml_figures import xml_figures
    xml = tmp_path/'article.xml'
    xml.write_text('<full-text-retrieval-response xmlns:ce="urn:ce"><ce:figure id="f1">'
                   '<ce:label>Fig. 1</ce:label><ce:caption><ce:simple-para>Entire caption</ce:simple-para></ce:caption>'
                   '<ce:link locator="gr1"/></ce:figure></full-text-retrieval-response>')
    folder = tmp_path/'publisher_figures'; folder.mkdir(); (folder/'large.jpg').write_bytes(b'image')
    (folder/'manifest.json').write_text(json.dumps({'figures':[{'locator':'gr1','file':'large.jpg'}]}))
    figures = xml_figures(xml, paper_dir=tmp_path)
    assert figures[0]['caption'] == 'Entire caption'
    assert figures[0]['graphics'][0]['relpath'] == 'publisher_figures/large.jpg'


def test_archived_missing_image_is_not_replaced_by_current_file(tmp_path):
    from forensic_metascience_ai_toolkit.extraction.xml_figures import xml_figures
    paper = _xml(tmp_path, '<fig><label>Figure 1</label><graphic href="one.png"/></fig>')
    (paper/'one.png').write_bytes(b'contemporary')
    figures = xml_figures(next(paper.glob('*.xml')), paper_dir=paper, archived_assets=[
        {'name':'one.png','ref':'__runs/r/image','availability':'unavailable'}])
    assert figures[0]['graphics'][0]['relpath'] is None
    assert 'Archived image unavailable' in figures[0]['graphics'][0]['status']


def test_figure_dependencies_detect_nested_arrivals_and_manifest_changes(tmp_path):
    from forensic_metascience_ai_toolkit.extraction.xml_figures import figure_dependencies
    paper = _xml(tmp_path, '<fig><graphic href="nested/one.png"/></fig>')
    before = figure_dependencies(paper)
    (paper/'nested').mkdir(); (paper/'nested/one.png').write_bytes(b'image')
    after = figure_dependencies(paper)
    assert before != after
    (paper/'pmc_figures').mkdir(); (paper/'pmc_figures/manifest.json').write_text('{}')
    assert after != figure_dependencies(paper)


def _typed(tmp_path, article_type, back=""):
    paper = tmp_path / "10.1234--typed"
    paper.mkdir()
    (paper / "10.1234--typed.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<article article-type="{article_type}"><front><article-meta>'
        '<article-id pub-id-type="doi">10.1234/typed</article-id>'
        '<title-group><article-title>Typed Paper</article-title></title-group>'
        '</article-meta></front>'
        f'<body><sec><title>Text</title><p>Body.</p></sec></body><back>{back}</back></article>',
        encoding="utf-8",
    )
    return paper


def test_article_type_is_printed_above_the_title_and_notices_are_marked(tmp_path):
    html = article_view(_typed(tmp_path, "correction"))["html"]
    assert 'data-article-type="correction"' in html and ">Correction</p>" in html
    assert "xml-article-type-notice" in html
    assert html.index("xml-article-type") < html.index("<h1>")
    other = tmp_path / "b"
    other.mkdir()
    html = article_view(_typed(other, "research-article"))["html"]
    assert ">Research article</p>" in html and "xml-article-type-notice" not in html


def test_an_unlisted_or_hostile_article_type_is_shown_escaped_never_dropped(tmp_path):
    from forensic_metascience_ai_toolkit.extraction.xml_html import article_type_label
    assert article_type_label("some-new_type") == "Some new type"
    assert article_type_label("") == ""
    html = article_view(_typed(tmp_path, "x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"))["html"]
    assert "<script" not in html and "&lt;script&gt;" in html


def test_no_article_type_and_no_references_add_nothing(tmp_path):
    html = article_view(_xml(tmp_path, "<sec><title>R</title><p>x</p></sec>"))["html"]
    assert "xml-article-type" not in html and "xml-references" not in html


def test_reference_list_is_rendered_last_with_anchors_and_escaped(tmp_path):
    back = ('<ref-list>'
            '<ref id="B1"><element-citation><person-group><name><surname>Smith</surname>'
            '<given-names>J</given-names></name></person-group><year>2019</year>'
            '<article-title>A &lt;b&gt;bold&lt;/b&gt; claim</article-title><source>J Demo</source>'
            '<volume>4</volume><issue>2</issue><fpage>10</fpage><lpage>19</lpage>'
            '<pub-id pub-id-type="doi">10.5555/abc&quot;onmouseover=&quot;x</pub-id></element-citation></ref>'
            '<ref id="B2"><mixed-citation>Plain prose citation, 2001.</mixed-citation></ref>'
            '</ref-list>')
    html = article_view(_typed(tmp_path, "research-article", back))["html"]
    assert html.rstrip().endswith("</ol></section>")
    assert '<section class="xml-references" id="references"><h2>References</h2>' in html
    assert '<li id="ref-1" data-ref-id="B1">' in html and '<li id="ref-2" data-ref-id="B2">' in html
    assert "Smith J." in html and "(2019)" in html and "<i>J Demo</i>" in html and "4(2):" in html and "10-19" in html
    assert "<b>bold" not in html and "&lt;b&gt;bold&lt;/b&gt;" in html
    assert 'onmouseover="' not in html and 'rel="noreferrer"' in html
    assert "Plain prose citation, 2001." in html
    assert html.index('id="references"') > html.index("Body.")
