"""The sim_* MCP tools, against a mocked Velxio API."""

import json
import logging

import httpx
import pytest

from app.mcp import automation
from app.mcp.automation import check_steps, sim_act, sim_control, sim_load, sim_read

CODE = "vlx_" + "aB3-_xYz" * 4
STATE = {"phase": "running", "visible": True, "boards": [], "components": [], "errors": []}
VLX = {"format": "velxio-project", "version": 1, "boards": [], "components": [], "wires": []}
PRESS = {"do": "press", "component_id": "btn1", "hold_ms": 150}


@pytest.fixture
def api(monkeypatch):
    """Install a fake API; returns the requests it received."""
    monkeypatch.delenv("VELXIO_API_URL", raising=False)
    requests: list[httpx.Request] = []

    def install(answer):
        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if isinstance(answer, Exception):
                raise answer
            return answer

        monkeypatch.setattr(automation, "_transport", httpx.MockTransport(handler))
        return requests

    return install


def ok(result=STATE) -> httpx.Response:
    return httpx.Response(200, json={"ok": True, "result": result})


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("call", "expected"),
    [
        (
            lambda: sim_load(CODE, json.dumps(VLX)),
            {"name": "load", "params": {"vlx": VLX}, "timeout_ms": 50_000},
        ),
        (
            lambda: sim_control(CODE, "run", timeout_s=20),
            {"name": "control", "params": {"action": "run"}, "timeout_ms": 20_000},
        ),
        (
            lambda: sim_read(CODE, ["lcd1"], 120),
            {
                "name": "read",
                "params": {"component_ids": ["lcd1"], "serial_since": 120},
                "timeout_ms": 50_000,
            },
        ),
        (
            lambda: sim_act(CODE, [PRESS], timeout_s=110),
            {"name": "act", "params": {"steps": [PRESS]}, "timeout_ms": 110_000},
        ),
    ],
)
async def test_each_tool_sends_its_command(api, call, expected):
    requests = api(ok())
    assert await call() == STATE

    (request,) = requests
    assert request.method == "POST"
    assert str(request.url) == "http://127.0.0.1:8001/api/automation/command"
    assert json.loads(request.content) == expected
    # The code travels in its header and nowhere else.
    assert request.headers["x-velxio-session"] == CODE
    assert CODE not in str(request.url)
    assert CODE.encode() not in request.content


@pytest.mark.asyncio
async def test_the_tools_are_registered():
    server = pytest.importorskip("app.mcp.server")
    tools = {tool.name: tool for tool in await server.mcp.list_tools()}
    assert {"sim_load", "sim_control", "sim_read", "sim_act"} <= set(tools)
    assert tools["sim_act"].inputSchema["required"] == ["session", "steps"]
    assert "description" in tools["sim_act"].inputSchema["properties"]["steps"]


@pytest.mark.asyncio
async def test_an_error_from_the_tab_keeps_its_details(api):
    details = {"failed_step": 1, "steps": [{"index": 0, "ok": True}], "state": STATE}
    error = {"code": "wait_timeout", "message": "Never saw OPEN", "details": details}
    api(httpx.Response(200, json={"ok": False, "error": error}))
    assert await sim_act(CODE, [PRESS]) == {
        "error": "Never saw OPEN",
        "code": "wait_timeout",
        "details": details,
    }


@pytest.mark.asyncio
async def test_an_error_from_the_api_keeps_its_code(api):
    error = {"code": "busy", "message": "Another command is running", "details": {}}
    api(httpx.Response(409, json={"ok": False, "error": error}))
    assert await sim_read(CODE) == {"error": "Another command is running", "code": "busy"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("response", "code"),
    [
        (httpx.Response(401, text="<html>login</html>"), "api_unreachable"),
        (httpx.Response(404, json={"detail": "Not Found"}), "api_unreachable"),
        (httpx.Response(413, text="<html>too large</html>"), "too_large"),
        (httpx.Response(502, text="<html>bad gateway</html>"), "api_unreachable"),
        (httpx.Response(200, text="<html>the SPA</html>"), "api_unreachable"),
    ],
)
async def test_an_answer_that_is_not_the_api(api, response, code):
    api(response)
    assert (await sim_read(CODE))["code"] == code


@pytest.mark.asyncio
async def test_basic_auth_in_the_url_is_used_and_never_shown(api, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    requests = api(ok())
    monkeypatch.setenv("VELXIO_API_URL", "https://ana:s3cr%40t@velxio.example/api/")
    assert await sim_read(CODE) == STATE

    (request,) = requests
    assert str(request.url) == "https://velxio.example/api/automation/command"
    expected = httpx.BasicAuth("ana", "s3cr@t")
    probe = next(expected.auth_flow(httpx.Request("POST", "https://velxio.example")))
    assert request.headers["authorization"] == probe.headers["authorization"]
    for secret in ("s3cr", CODE):
        assert secret not in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("failure", "code"),
    [
        (httpx.ConnectError("cannot reach https://ana:s3cret@velxio.example"), "api_unreachable"),
        (httpx.ConnectTimeout("https://ana:s3cret@velxio.example"), "api_unreachable"),
        (httpx.ReadTimeout("https://ana:s3cret@velxio.example"), "timeout"),
    ],
)
async def test_a_network_failure_does_not_leak_the_url(api, monkeypatch, failure, code):
    api(failure)
    monkeypatch.setenv("VELXIO_API_URL", "https://ana:s3cret@velxio.example/api")
    result = await sim_read(CODE)
    assert result["code"] == code
    for secret in ("s3cret", "ana", "velxio.example", CODE):
        assert secret not in json.dumps(result)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url", ["velxio.example/api", "ftp://ana:s3cret@host/api", "https://ana:s3c#ret@host/api"]
)
async def test_an_unusable_url_does_not_leak_either(api, monkeypatch, url):
    requests = api(ok())
    monkeypatch.setenv("VELXIO_API_URL", url)
    result = await sim_read(CODE)
    assert result["code"] == "api_unreachable"
    assert url not in result["error"] and "s3c" not in result["error"]
    assert requests == []


@pytest.mark.asyncio
@pytest.mark.parametrize("bad", ["", "abc", CODE + "\r\nX-Evil: 1", "vlx_ção" + "a" * 20])
async def test_a_malformed_code_never_leaves(api, bad):
    requests = api(ok())
    result = await sim_read(bad)
    assert result["code"] == "session_not_found"
    assert not bad or bad not in result["error"]
    assert requests == []


@pytest.mark.asyncio
async def test_bad_arguments_never_reach_the_api(api, monkeypatch):
    requests = api(ok())
    assert (await sim_load(CODE, "{nope"))["code"] == "invalid_request"
    assert (await sim_load(CODE, '{"format":"other"}'))["code"] == "invalid_request"
    assert (await sim_control(CODE, "run", timeout_s=111))["code"] == "invalid_request"
    assert (await sim_control(CODE, "run", timeout_s=float("nan")))["code"] == "invalid_request"
    assert (await sim_read(CODE, serial_since=-1))["code"] == "invalid_request"
    assert (await sim_act(CODE, []))["code"] == "invalid_request"
    monkeypatch.setattr(automation, "MAX_COMMAND_BYTES", 100)
    assert (await sim_load(CODE, json.dumps({**VLX, "name": "x" * 100})))["code"] == "too_large"
    assert requests == []


def test_every_documented_step_is_accepted():
    assert (
        check_steps(
            [
                {"do": "press", "component_id": "keypad1", "keys": "1234#", "hold_ms": 150, "gap_ms": 150},
                PRESS,
                {"do": "set", "component_id": "sw1", "control": "value", "value": 1},
                {"do": "set", "component_id": "pir1", "control": "trigger", "value": True},
                {"do": "serial", "text": "status\n", "board_id": "esp32"},
                {"do": "pause", "ms": 200},
                {
                    "do": "wait",
                    "for": {"type": "display", "component_id": "lcd1", "contains": "OPEN"},
                    "timeout_ms": 5000,
                },
                {"do": "wait", "for": {"type": "serial", "contains": "OK"}},
                {"do": "wait", "for": {"type": "serial", "contains": "OK", "board_id": "esp32"}},
                {"do": "wait", "for": {"type": "led", "component_id": "led1", "on": True}},
                {"do": "wire", "wire_id": "w10", "connected": False},
                {"do": "power", "on": True},
                {"do": "wait", "for": {"type": "latch", "component_id": "latch1", "at": "stalled"}},
            ]
        )
        is None
    )


@pytest.mark.parametrize(
    "step",
    [
        "press",
        {},
        {"do": "explode"},
        {"do": ["press"]},
        {"do": "press"},
        {"do": "press", "component_id": "b", "hold": 100},
        {"do": "press", "component_id": "b", "hold_ms": 29},
        {"do": "press", "component_id": "b", "hold_ms": 10_001},
        {"do": "press", "component_id": "b", "hold_ms": True},
        {"do": "press", "component_id": "k", "keys": "1" * 65},
        {"do": "set", "component_id": "s", "control": "value"},
        {"do": "set", "component_id": "s", "control": "value", "value": float("inf")},
        {"do": "set", "component_id": "s", "control": "value", "value": 10**400},
        {"do": "serial", "text": "x" * 4097},
        {"do": "pause"},
        {"do": "wait"},
        {"do": "wait", "for": {"type": "smell", "contains": "x"}},
        {"do": "wait", "for": {"type": "display", "contains": "x"}},
        {"do": "wait", "for": {"type": "serial", "contains": "x", "board_id": ""}},
        {"do": "wait", "for": {"type": "serial", "contains": "x", "board_id": 1}},
        {"do": "wait", "for": {"type": "led", "component_id": "l", "on": 1}},
        {"do": "wire", "connected": False},
        {"do": "wire", "wire_id": "w10"},
        {"do": "wire", "wire_id": "w10", "connected": 0},
        {"do": "power"},
        {"do": "power", "on": "off"},
        {"do": "wait", "for": {"type": "latch", "component_id": "latch1"}},
        {"do": "wait", "for": {"type": "latch", "component_id": "latch1", "at": "ajar"}},
        {"do": "wait", "for": {"type": "latch", "at": "open"}},
    ],
)
def test_a_bad_step_is_named_by_its_index(step):
    problem = check_steps([PRESS, step])
    assert problem is not None and problem.startswith("Step 1:")


def test_the_list_is_limited_to_fifty_steps():
    assert check_steps([PRESS] * 50) is None
    assert check_steps([PRESS] * 51) is not None
