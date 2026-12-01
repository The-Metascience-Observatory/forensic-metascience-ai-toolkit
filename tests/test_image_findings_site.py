"""image_findings_site: a website image finding becomes a publishable candidate."""
from forensic_metascience_ai_toolkit import image_findings_site as S

ENTRY = {
    "id": "fu-2012", "doi": "10.3390/ijms13078514",
    "citation": {"authors": "XIAOYU FU; Deming Tan", "title": "miR-338-3p", "journal": "IJMS",
                 "volume": "13", "issue": "", "pages": "8514-8539", "year": 2012},
    "pubpeerUrl": "https://pubpeer.com/publications/X", "submitted": "2026-09-06",
    "summary": "Figure 5a contains a\n duplicated region.",
    "image": {"src": "/assets/a.png", "width": 10, "height": 5, "alt": "Annotated Figure 5a"},
}


def test_one_image_entry():
    c = S.candidate(ENTRY)
    assert c["doi"] == "10.3390/ijms13078514" and c["ai_eligible"] is False
    assert c["one_line"] == "Figure 5a contains a duplicated region." and c["summary_md"] is None
    assert c["citation"]["authors"] == "Xiaoyu Fu; Deming Tan"
    assert c["citation"]["first_author"] == "Xiaoyu Fu" and c["citation"]["issue"] is None
    assert c["findings"] == [{"title": "Annotated image comparison", "location": None, "description": None,
                              "images": [{"src": "/assets/a.png", "width": 10, "height": 5,
                                          "alt": "Annotated Figure 5a"}]}]


def test_several_images_and_a_video():
    e = {**ENTRY, "images": [{"src": "/a.png", "width": 9, "height": 3, "alt": "a", "wide": True,
                              "caption": "Fig. 1"}, {"src": "/b.png", "width": 1, "height": 1, "alt": "b"}],
         "videoUrl": "https://www.youtube.com/watch?v=x", "videoEmbedUrl": "https://www.youtube.com/embed/x?rel=0",
         "videoThumbnail": "https://i.ytimg.com/vi/x/hqdefault.jpg", "videoCaption": "Figures 1 and 6"}
    del e["image"]
    f = S.candidate(e)["findings"][0]
    assert [i["src"] for i in f["images"]] == ["/a.png", "/b.png"]
    assert f["images"][0]["wide"] is True and f["images"][0]["caption"] == "Fig. 1"
    assert f["video"] == {"url": "https://www.youtube.com/watch?v=x",
                          "embed_url": "https://www.youtube.com/embed/x?rel=0",
                          "thumbnail": "https://i.ytimg.com/vi/x/hqdefault.jpg", "thumbnail_alt": None,
                          "caption": "Figures 1 and 6"}


def test_a_video_only_entry_has_no_images():
    e = {k: v for k, v in ENTRY.items() if k != "image"}
    e.update(videoUrl="https://y/watch?v=x", videoEmbedUrl="https://y/embed/x")
    f = S.candidate(e)["findings"][0]
    assert f["images"] == [] and f["video"]["url"] == "https://y/watch?v=x"
