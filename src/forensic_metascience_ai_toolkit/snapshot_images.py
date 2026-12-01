"""Finding images on the public site come from the R2 bucket, not the website repo.

A shown finding's image whose `src` is a local file (a path under the site's `public/`
folder, such as `/assets/...png`, or an absolute file path) is uploaded to the bucket under
a name taken from its content (`img/<sha256 prefix>.png`) and its `src` in the snapshot is
replaced by the public bucket address. Only images of findings the publish gate shows are
ever uploaded, and only by the snapshot step. A replaced image gets a new name, so no cache
can serve a stale one. Nothing is ever deleted from the bucket.

The bucket key lives in a file outside Dropbox (`R2_ENV`, or $METASCIENCE_R2_ENV) with
R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ENDPOINT and R2_BUCKET. Its values are never
printed or written anywhere.
"""
from __future__ import annotations

import hashlib
import os
from pathlib import Path

PUBLIC_BASE = "https://img.metascienceobservatory.org"
R2_ENV = Path.home() / ".config" / "metascience" / "r2.env"
PREFIX = "img/"
CONTENT_TYPES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                 ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml"}
CACHE_CONTROL = "public, max-age=31536000, immutable"
_KEYS = ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_ENDPOINT", "R2_BUCKET")


def is_remote(src: str) -> bool:
    return src.startswith(("https://", "http://"))


def local_source(src: str, public_dir: Path) -> Path:
    """The file behind a local `src`: under `public_dir` first, else an absolute path."""
    under_public = public_dir / src.lstrip("/")
    if under_public.is_file():
        return under_public
    p = Path(src)
    if p.is_absolute() and p.is_file():
        return p
    raise FileNotFoundError(f"image {src!r} not found under {public_dir} or on disk")


def bucket_key(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix not in CONTENT_TYPES:
        raise ValueError(f"not an image type the site serves: {path.name}")
    return f"{PREFIX}{hashlib.sha256(path.read_bytes()).hexdigest()[:24]}{suffix}"


def _images(files: dict[str, object]):
    for rel, page in files.items():
        if not rel.startswith("papers/"):
            continue
        for entry in page.get("entries", []):  # type: ignore[union-attr]
            for finding in entry.get("findings") or []:
                for image in finding.get("images") or []:
                    yield image


def publish_images(files: dict[str, object], public_dir: Path, store) -> dict[str, int]:
    """Upload the local images of `files` (the snapshot about to be written) and point
    their `src` at the bucket. Changes `files` in place. A missing file is an error, so a
    snapshot never ships a broken image."""
    counts = {"uploaded": 0, "in_bucket": 0}
    for image in _images(files):
        src = str(image.get("src") or "")
        if not src or is_remote(src):
            continue
        path = local_source(src, public_dir)
        key = bucket_key(path)
        counts["uploaded" if store.ensure(key, path) else "in_bucket"] += 1
        image["src"] = f"{PUBLIC_BASE}/{key}"
    return counts


def has_local_images(files: dict[str, object]) -> bool:
    return any(not is_remote(str(i.get("src") or "")) for i in _images(files))


def _read_env(path: Path) -> dict[str, str]:
    vals: dict[str, str] = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip().strip('"').strip("'")
    return vals


class R2Store:
    """The bucket, listed once; `ensure` uploads a key it does not hold yet."""

    def __init__(self, client, bucket: str):
        self.client, self.bucket = client, bucket
        self._have: set[str] | None = None

    @classmethod
    def from_env(cls, env_file: str | Path | None = None) -> "R2Store":
        path = Path(env_file or os.environ.get("METASCIENCE_R2_ENV") or R2_ENV)
        if not path.is_file():
            raise FileNotFoundError(f"no R2 key file at {path}; finding images cannot be published")
        vals = _read_env(path)
        missing = [k for k in _KEYS if not vals.get(k)]
        if missing:
            raise ValueError(f"{path} lacks {', '.join(missing)}")
        import boto3
        client = boto3.client("s3", endpoint_url=vals["R2_ENDPOINT"], region_name="auto",
                              aws_access_key_id=vals["R2_ACCESS_KEY_ID"],
                              aws_secret_access_key=vals["R2_SECRET_ACCESS_KEY"])
        return cls(client, vals["R2_BUCKET"])

    def _existing(self) -> set[str]:
        if self._have is None:
            have: set[str] = set()
            for page in self.client.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=PREFIX):
                have.update(o["Key"] for o in page.get("Contents", []))
            self._have = have
        return self._have

    def ensure(self, key: str, path: Path) -> bool:
        """True when `key` was uploaded now, False when the bucket already had it."""
        if key in self._existing():
            return False
        self.client.put_object(Bucket=self.bucket, Key=key, Body=path.read_bytes(),
                               ContentType=CONTENT_TYPES[path.suffix.lower()],
                               CacheControl=CACHE_CONTROL)
        self._existing().add(key)
        return True
