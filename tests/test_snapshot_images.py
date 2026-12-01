import hashlib

import pytest

from forensic_metascience_ai_toolkit import snapshot_images as SI

PNG = b"\x89PNG\r\n\x1a\nfake"


class FakeStore:
    def __init__(self, have=()):
        self.have, self.puts = set(have), []

    def ensure(self, key, path):
        if key in self.have:
            return False
        self.have.add(key)
        self.puts.append((key, path.read_bytes()))
        return True


def snapshot(*srcs):
    return {"projects.json": {"projects": []},
            "papers/p.json": {"entries": [{"findings": [
                {"title": "t", "images": [{"src": s, "width": 1, "height": 1} for s in srcs]},
                {"title": "text only"}]}]}}


@pytest.fixture
def public(tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "assets" / "a.png").write_bytes(PNG)
    return tmp_path


def test_local_image_is_uploaded_by_content_and_src_points_at_the_bucket(public):
    files, store = snapshot("/assets/a.png"), FakeStore()
    assert SI.publish_images(files, public, store) == {"uploaded": 1, "in_bucket": 0}
    key = f"img/{hashlib.sha256(PNG).hexdigest()[:24]}.png"
    assert store.puts == [(key, PNG)]
    assert files["papers/p.json"]["entries"][0]["findings"][0]["images"][0]["src"] == f"{SI.PUBLIC_BASE}/{key}"


def test_an_image_already_in_the_bucket_is_not_sent_again(public):
    key = f"img/{hashlib.sha256(PNG).hexdigest()[:24]}.png"
    store = FakeStore(have={key})
    assert SI.publish_images(snapshot("/assets/a.png"), public, store) == {"uploaded": 0, "in_bucket": 1}
    assert store.puts == []


def test_remote_images_are_left_alone_and_need_no_bucket(public):
    files = snapshot("https://img.metascienceobservatory.org/img/x.png")
    assert not SI.has_local_images(files)
    assert SI.publish_images(files, public, FakeStore()) == {"uploaded": 0, "in_bucket": 0}


def test_a_missing_image_stops_the_snapshot(public):
    with pytest.raises(FileNotFoundError):
        SI.publish_images(snapshot("/assets/missing.png"), public, FakeStore())


def test_an_absolute_file_path_outside_public_is_accepted(public, tmp_path_factory):
    other = tmp_path_factory.mktemp("store") / "b.png"
    other.write_bytes(PNG + b"2")
    store = FakeStore()
    SI.publish_images(snapshot(str(other)), public, store)
    assert len(store.puts) == 1


def test_a_key_file_without_all_four_values_is_refused(tmp_path):
    env = tmp_path / "r2.env"
    env.write_text("R2_ACCESS_KEY_ID=x\nR2_BUCKET=b\n")
    with pytest.raises(ValueError, match="R2_SECRET_ACCESS_KEY"):
        SI.R2Store.from_env(env)
