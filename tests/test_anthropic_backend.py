"""`--backend anthropic`: the Claude Code CLI billed to an Anthropic API key.

The contract under test is WHO PAYS, enforced rather than assumed:
  - `anthropic` launches with the key (environment, else the env file) and
    refuses before launch without one;
  - `claude` launches WITHOUT the key, so a key left in the shell cannot move
    a subscription run onto API billing;
  - a stream whose init event does not report the key as its source is
    stopped before any model turn, and the source is recorded in stage meta;
  - the subscription usage probe never runs for `anthropic`.
No test here reads the operator's real key file: every test points
FMS_ANTHROPIC_ENV at a temporary path.
"""

from __future__ import annotations

import asyncio
import json

import pytest

from forensic_metascience_ai_toolkit import agent as A
from forensic_metascience_ai_toolkit import anthropic_key, preflight, usage_guard
from forensic_metascience_ai_toolkit.llm_backend import (
    ANTHROPIC,
    CLAUDE,
    Backend,
    BackendUnavailable,
    billing_env,
    billing_from_init,
    build_invocation,
    resolve_backend,
)

KW = dict(system_prompt="s", allowed_tools=["Read"], model="sonnet", effort="low")


@pytest.fixture
def no_key(tmp_path, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setenv("FMS_ANTHROPIC_ENV", str(tmp_path / "absent.env"))
    return tmp_path


@pytest.fixture
def file_key(no_key, monkeypatch):
    f = no_key / "anthropic.env"
    f.write_text("export ANTHROPIC_API_KEY='sk-test-file'\n", encoding="utf-8")
    monkeypatch.setenv("FMS_ANTHROPIC_ENV", str(f))
    return f


class TestKeyLocation:
    def test_environment_wins(self, file_key, monkeypatch):
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-test-env")
        assert anthropic_key.api_key() == "sk-test-env"
        assert anthropic_key.key_location() == (True, "$ANTHROPIC_API_KEY")

    def test_file_when_env_unset(self, file_key):
        assert anthropic_key.api_key() == "sk-test-file"
        assert anthropic_key.key_location() == (True, str(file_key))

    def test_default_file_is_ber_config(self):
        assert str(anthropic_key.DEFAULT_ENV_FILE) == "~/.config/ber/anthropic.env"

    def test_missing_names_what_was_searched_never_a_key(self, no_key):
        found, where = anthropic_key.key_location()
        assert not found
        assert "absent.env" in where and "ANTHROPIC_API_KEY" in where


class TestBackendDefinition:
    def test_resolves(self):
        assert resolve_backend("anthropic") is ANTHROPIC
        assert ANTHROPIC.cli_family == CLAUDE.cli_family == "claude"
        assert ANTHROPIC.billing == "api_key" and CLAUDE.billing == "subscription"
        assert ANTHROPIC.supports_budget and not ANTHROPIC.supports_usage_probe

    def test_same_argv_as_claude(self, file_key):
        a = build_invocation(ANTHROPIC, **KW, budget_usd=1.0)
        c = build_invocation(CLAUDE, **KW, budget_usd=1.0)
        assert a.argv == c.argv
        assert a.backend is ANTHROPIC and c.backend is CLAUDE

    def test_anthropic_carries_key_claude_removes_it(self, file_key):
        a = build_invocation(ANTHROPIC, **KW)
        c = build_invocation(CLAUDE, **KW)
        assert a.env_overlay["ANTHROPIC_API_KEY"] == "sk-test-file"
        assert a.env_remove == ()
        assert "ANTHROPIC_API_KEY" not in c.env_overlay
        assert c.env_remove == ("ANTHROPIC_API_KEY",)

    def test_no_key_refuses_before_launch(self, no_key):
        with pytest.raises(BackendUnavailable, match="needs an Anthropic API key"):
            build_invocation(ANTHROPIC, **KW)

    def test_billing_env_for_probe(self, file_key):
        base = {"ANTHROPIC_API_KEY": "sk-shell", "FMS_ANTHROPIC_ENV": str(file_key)}
        assert "ANTHROPIC_API_KEY" not in billing_env(CLAUDE, base)
        assert billing_env(ANTHROPIC, base)["ANTHROPIC_API_KEY"] == "sk-shell"
        assert billing_env(resolve_backend("grok"), base) == base


class TestBillingFromInit:
    def test_api_key_source_passes(self):
        out = billing_from_init({"apiKeySource": "ANTHROPIC_API_KEY"}, ANTHROPIC)
        assert out == {"billing": "api_key", "api_key_source": "ANTHROPIC_API_KEY"}

    @pytest.mark.parametrize("source", ["oauth", "none", None])
    def test_anthropic_off_the_key_is_an_error(self, source):
        out = billing_from_init({"apiKeySource": source}, ANTHROPIC)
        assert out["billing"] != "api_key" and "error" in out

    def test_claude_records_without_error(self):
        assert billing_from_init({"apiKeySource": "oauth"}, CLAUDE) == {
            "billing": "subscription", "api_key_source": "oauth"}

    def test_other_families_not_assessed(self):
        assert billing_from_init({}, resolve_backend("codex")) is None


class _FakeProc:
    def __init__(self, payload: bytes):
        self.stdout = asyncio.StreamReader()
        self.stdout.feed_data(payload)
        self.stdout.feed_eof()
        self.stderr = asyncio.StreamReader()
        self.stderr.feed_eof()
        self.returncode = None
        self.killed = False

    async def wait(self):
        self.returncode = 0
        return 0

    def kill(self):
        self.killed = True


def _init(source):
    return {"type": "system", "subtype": "init", "apiKeySource": source,
            "mcp_servers": [{"name": "forensic_metascience", "status": "connected"}]}


_RESULT = {"type": "result", "result": "{}", "structured_output": {"ok": True},
           "is_error": False, "usage": {}, "total_cost_usd": 0.01}


@pytest.fixture
def stage_env(file_key, monkeypatch):
    monkeypatch.setenv("METASCIENCE_SKIP_PREFLIGHT", "1")
    monkeypatch.setattr(A, "_assert_ready", lambda *a, **k: None)

    async def _no_guard(*a, **k):
        return None

    monkeypatch.setattr(A, "usage_guard", _no_guard)
    monkeypatch.setattr(Backend, "assert_mcp_live", lambda self, sandbox: None)
    seen: list[dict] = []

    def install(events):
        payload = b"".join((json.dumps(e) + "\n").encode() for e in events)

        async def fake_exec(*a, **kw):
            seen.append(kw.get("env") or {})
            return _FakeProc(payload)

        monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
        return seen

    return install


class TestRunStage:
    def _inv(self, backend):
        return A._build_claude_cmd(system_prompt="s", allowed_tools=["Read"],
                                   model="sonnet", backend=backend)

    def test_anthropic_on_key_runs_and_records_billing(self, stage_env):
        seen = stage_env([_init("ANTHROPIC_API_KEY"), _RESULT])
        stage = asyncio.run(A._run_stage(self._inv("anthropic"), "p"))
        assert seen[0]["ANTHROPIC_API_KEY"] == "sk-test-file"
        assert stage["llm_backend"] == "anthropic"
        assert stage["usage_guard"] == "not_applicable_api_key_billing"
        meta = A._stage_meta(stage, "sonnet")
        assert meta["billing"] == "api_key"
        assert meta["api_key_source"] == "ANTHROPIC_API_KEY"

    def test_anthropic_on_subscription_login_stops(self, stage_env):
        stage_env([_init("oauth"), _RESULT])
        with pytest.raises(BackendUnavailable, match="apiKeySource='oauth'"):
            asyncio.run(A._run_stage(self._inv("anthropic"), "p"))

    def test_claude_child_has_no_key(self, stage_env, monkeypatch):
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-shell")
        seen = stage_env([_init("oauth"), _RESULT])
        stage = asyncio.run(A._run_stage(self._inv("claude"), "p"))
        assert "ANTHROPIC_API_KEY" not in seen[0]
        assert A._stage_meta(stage, "sonnet")["billing"] == "subscription"


class TestPreflightAndGuard:
    def test_missing_key_is_fatal(self, no_key):
        rows = preflight.fatal_checks(backend="anthropic", refresh=True)
        row = next(r for r in rows if r[0] == "Anthropic API key")
        assert row[1] is False and "cannot run" in row[2]

    def test_found_key_names_its_file_not_its_value(self, file_key):
        rows = preflight.fatal_checks(backend="anthropic", refresh=True)
        row = next(r for r in rows if r[0] == "Anthropic API key")
        assert row[1] is True and str(file_key) in row[2]
        assert "sk-test" not in row[2]

    def test_claude_has_no_key_row(self, no_key):
        rows = preflight.fatal_checks(backend="claude", refresh=True)
        assert not any(r[0] == "Anthropic API key" for r in rows)

    def test_usage_probe_unsupported(self):
        assert asyncio.run(usage_guard.probe_usage(backend="anthropic")) \
            is usage_guard.UNSUPPORTED

    def test_subscription_probe_env_drops_key(self, monkeypatch):
        monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-shell")
        assert "ANTHROPIC_API_KEY" not in usage_guard._probe_env()
