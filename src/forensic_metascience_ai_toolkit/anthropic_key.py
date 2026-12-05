"""Where the Anthropic API key is found. One reader, shared by `drafts.py` and
the `anthropic` LLM backend, so the two never disagree about which key pays.

Order: ``ANTHROPIC_API_KEY`` in the environment, else the env file named by
``FMS_ANTHROPIC_ENV``, else ``~/.config/ber/anthropic.env``. The file holds a
line ``ANTHROPIC_API_KEY=...`` (``export`` and quotes allowed). The key itself
is never printed or logged: `key_location` names WHERE it came from.
"""

from __future__ import annotations

import os
from pathlib import Path

ENV_VAR = "ANTHROPIC_API_KEY"
FILE_ENV_VAR = "FMS_ANTHROPIC_ENV"
DEFAULT_ENV_FILE = Path("~/.config/ber/anthropic.env")


def env_file(environ=None) -> Path:
    environ = os.environ if environ is None else environ
    return Path(environ.get(FILE_ENV_VAR) or DEFAULT_ENV_FILE).expanduser()


def _read(environ) -> tuple[str | None, str]:
    if environ.get(ENV_VAR, "").strip():
        return environ[ENV_VAR].strip(), f"${ENV_VAR}"
    f = env_file(environ)
    try:
        for line in f.read_text(encoding="utf-8").splitlines():
            line = line.strip().removeprefix("export ").strip()
            if line.startswith(f"{ENV_VAR}="):
                key = line.split("=", 1)[1].strip().strip("'\"")
                return (key or None), str(f)
    except OSError:
        pass
    return None, (f"${ENV_VAR} is unset and {f} has no {ENV_VAR}= line")


def api_key(environ=None) -> str | None:
    """The Anthropic API key, or None."""
    return _read(os.environ if environ is None else environ)[0]


def key_location(environ=None) -> tuple[bool, str]:
    """(found, where): where the key came from, or what was searched."""
    key, where = _read(os.environ if environ is None else environ)
    return key is not None, where
