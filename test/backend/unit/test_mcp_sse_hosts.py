"""Which Host headers the MCP SSE server answers.

FastMCP turns DNS rebinding protection on for loopback only, so a server bound
to the network answered 421 to everybody. The names clients use are now given
with --allowed-host, and the protection stays on.
"""

import argparse

import pytest
from starlette.testclient import TestClient

pytest.importorskip("mcp.server.transport_security")
import mcp_sse_server  # noqa: E402


@pytest.fixture
def status(monkeypatch):
    """HTTP status for a request with a given Host (and Origin)."""
    settings = mcp_sse_server.mcp.settings
    # Registers the original value, to be put back afterwards.
    monkeypatch.setattr(settings, "transport_security", settings.transport_security)

    def ask(bind, allowed, host, origin=None):
        assert mcp_sse_server.restrict_hosts(bind, allowed)
        headers = {"host": host, **({"origin": origin} if origin else {})}
        client = TestClient(mcp_sse_server.mcp.sse_app())
        # No session_id: a request that passes the host check gets a 400.
        return client.post("/messages/", json={}, headers=headers).status_code

    return ask


@pytest.mark.parametrize(
    ("bind", "allowed", "host", "expected"),
    [
        ("127.0.0.1", [], "localhost:8002", 400),
        ("127.0.0.1", [], "evil.example:8002", 421),
        ("0.0.0.0", [], "192.168.1.20:8002", 421),
        ("0.0.0.0", ["192.168.1.20"], "192.168.1.20:8002", 400),
        ("0.0.0.0", ["192.168.1.20"], "localhost:8002", 400),
        ("0.0.0.0", ["192.168.1.20"], "evil.example:8002", 421),
        ("0.0.0.0", ["mcp.example"], "mcp.example", 400),
        ("0.0.0.0", ["a.example", "b.example"], "b.example:8002", 400),
        ("0.0.0.0", ["a.example:8002"], "a.example:8002", 400),
        ("0.0.0.0", ["a.example:8002"], "a.example:9000", 421),
        # Binding to one address already names it.
        ("192.168.1.20", [], "192.168.1.20:8002", 400),
    ],
)
def test_only_known_hosts_are_answered(status, bind, allowed, host, expected):
    assert status(bind, allowed, host) == expected


def test_a_foreign_page_is_refused_even_on_a_known_host(status):
    host = "192.168.1.20:8002"
    assert status("0.0.0.0", ["192.168.1.20"], host, "https://evil.example") == 403
    assert status("0.0.0.0", ["192.168.1.20"], host, f"http://{host}") == 400


def test_host_names_are_normalised():
    assert mcp_sse_server.host_name(" MyPC.local ") == "mypc.local"
    assert mcp_sse_server.host_name("fd00::1") == "[fd00::1]"
    assert mcp_sse_server.host_name("mypc:8002") == "mypc:8002"


@pytest.mark.parametrize("value", ["", "*", "*.example", "http://mypc", "a b"])
def test_what_is_not_a_host_is_refused(value):
    with pytest.raises(argparse.ArgumentTypeError):
        mcp_sse_server.host_name(value)
