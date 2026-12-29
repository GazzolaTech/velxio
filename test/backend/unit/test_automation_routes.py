"""The agent-control routes: who may open a session, and what each failure looks
like to the tab (close codes) and to the agent (HTTP status)."""

import asyncio
import json
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.routes import automation
from app.core.origins import is_allowed_origin
from app.services.automation_sessions import MAX_COMMAND_BYTES, MAX_RESULT_BYTES, SessionStore

WS = "/api/automation/ws"
COMMAND = "/api/automation/command"
PAGE = {"origin": "http://localhost:3080", "host": "localhost"}
HELLO = {"v": 1, "type": "hello"}
READ = {"name": "read", "params": {}, "timeout_ms": 50_000}


@pytest.fixture
def store(monkeypatch):
    fresh = SessionStore()
    monkeypatch.setattr(automation, "store", fresh)
    return fresh


@pytest.fixture
def app(store):
    application = FastAPI()
    application.include_router(automation.router, prefix="/api/automation")
    return application


@pytest.fixture
def client(app):
    # As a context manager, so the WebSocket and the POST share one event loop.
    with TestClient(app) as c:
        yield c


@pytest.fixture
def agent(client):
    """Posts from another thread, while the test plays the tab."""
    with ThreadPoolExecutor(max_workers=1) as pool:

        def post(code, body=READ):
            return pool.submit(
                client.post, COMMAND, json=body, headers={"X-Velxio-Session": code}
            )

        yield post


def activate(ws) -> str:
    ws.send_json(HELLO)
    return ws.receive_json()["code"]


def close_code(ws) -> int:
    with pytest.raises(WebSocketDisconnect) as caught:
        ws.receive_json()
    return caught.value.code


def wait_until(condition, timeout: float = 5.0) -> bool:
    """Whether the condition comes true in time.

    Leaving `websocket_connect` only queues the disconnect: the app handles it
    on the client's event loop, in another thread, maybe after the `with` ends.
    """
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.005)
    return True


# ── Origin ───────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("origin", "host", "allowed"),
    [
        (None, "localhost", False),
        ("", "localhost", False),
        ("null", "localhost", False),
        ("https://evil.example", "localhost", False),
        ("https://localhost.evil.example", "localhost", False),
        ("file://localhost", "localhost", False),
        ("http://[bad", "localhost", False),
        ("http://localhost:3080", None, False),
        # The bundled nginx forwards the host without its port.
        ("http://localhost:3080", "localhost", True),
        ("https://velxio.example", "velxio.example:8443", True),
        ("http://[::1]:3080", "[::1]:8001", True),
        # Listed origins, whatever the host.
        ("http://localhost:5173", "backend:8001", True),
        ("tauri://localhost", "velxio.dev", True),
    ],
)
def test_allowed_origins(origin, host, allowed):
    assert is_allowed_origin(origin, host) is allowed


@pytest.mark.parametrize("headers", [{}, {"origin": "https://evil.example"}])
def test_a_foreign_page_gets_no_session(client, store, headers):
    with client.websocket_connect(WS, headers=headers) as ws:
        assert close_code(ws) == 4403
    assert len(store) == 0


# ── Handshake ────────────────────────────────────────────────────────────────


def test_hello_is_answered_with_a_code(client, store):
    with client.websocket_connect(WS, headers=PAGE) as ws:
        ws.send_json(HELLO)
        ready = ws.receive_json()
        code = ready.pop("code")
        assert code.startswith("vlx_")
        assert ready == {"v": 1, "type": "ready", "idle_timeout_s": 1800, "max_age_s": 14400}
        assert len(store) == 1
    assert wait_until(lambda: len(store) == 0), "the session outlived its tab"


@pytest.mark.parametrize(
    "first",
    ['{"v":2,"type":"hello"}', '{"type":"hello"}', '{"v":1,"type":"result"}', "[]", "not json"],
)
def test_a_wrong_hello_closes_with_the_protocol_code(client, store, first):
    with client.websocket_connect(WS, headers=PAGE) as ws:
        ws.send_text(first)
        assert close_code(ws) == 4400
    assert len(store) == 0


def test_a_tab_that_never_says_hello_is_dropped(client, store, monkeypatch):
    monkeypatch.setattr(automation, "HELLO_TIMEOUT_S", 0.01)
    with client.websocket_connect(WS, headers=PAGE) as ws:
        assert close_code(ws) == 4400
    assert len(store) == 0


@pytest.mark.parametrize(
    ("limits", "reason"), [({"idle_timeout_s": 0}, "idle"), ({"max_age_s": 0}, "max_age")]
)
def test_an_expired_session_is_closed_with_the_reason(client, monkeypatch, limits, reason):
    expired = SessionStore(**limits)
    monkeypatch.setattr(automation, "store", expired)
    with client.websocket_connect(WS, headers=PAGE) as ws:
        activate(ws)
        with pytest.raises(WebSocketDisconnect) as caught:
            ws.receive_json()
    assert (caught.value.code, caught.value.reason) == (4408, reason)
    assert len(expired) == 0


def test_a_full_server_refuses_another_tab(client, monkeypatch):
    monkeypatch.setattr(automation, "store", SessionStore(max_sessions=1))
    with client.websocket_connect(WS, headers=PAGE) as first:
        activate(first)
        with client.websocket_connect(WS, headers=PAGE) as second:
            second.send_json(HELLO)
            assert close_code(second) == 1013


def test_silent_connections_are_limited(client, monkeypatch):
    monkeypatch.setattr(automation, "store", SessionStore(max_handshakes=0))
    with client.websocket_connect(WS, headers=PAGE) as ws:
        assert close_code(ws) == 1013


@pytest.mark.parametrize(
    ("frame", "expected"),
    [
        ("x" * (MAX_RESULT_BYTES + 1), 1009),
        ('{"v":1,"type":"result","id":"a","ok":true}', 4400),
        ('{"v":1,"type":"result","id":"a","ok":false,"error":{}}', 4400),
        ('{"v":1,"type":"result","id":"a","ok":true,"result":{"n":NaN}}', 4400),
        ('{"v":1,"type":"surprise"}', 4400),
    ],
)
def test_a_bad_frame_ends_the_session(client, store, frame, expected):
    with client.websocket_connect(WS, headers=PAGE) as ws:
        activate(ws)
        ws.send_text(frame)
        assert close_code(ws) == expected
    assert len(store) == 0


# ── Commands ─────────────────────────────────────────────────────────────────


def test_a_command_goes_through_the_tab(client, agent):
    with client.websocket_connect(WS, headers=PAGE) as ws:
        reply = agent(activate(ws))
        command = ws.receive_json()
        assert (command["name"], command["params"], command["timeout_ms"]) == ("read", {}, 50_000)
        # A reply to something else is ignored, not taken for this one.
        ws.send_json({"v": 1, "type": "result", "id": "other", "ok": True, "result": {"no": 1}})
        ws.send_text(
            '{"v":1,"type":"result","id":"%s","ok":true,"result":{"text":"caf\\u00e9 \\ud83d"}}'
            % command["id"]
        )
        response = reply.result(timeout=10)
    assert response.status_code == 200
    # Half an emoji cannot be sent as UTF-8; the rest of the text survives.
    assert response.json() == {"ok": True, "result": {"text": "café ?"}}


def test_an_error_from_the_tab_is_a_200(client, agent):
    error = {"code": "tab_hidden", "message": "Show the tab", "details": {"a": 1}}
    with client.websocket_connect(WS, headers=PAGE) as ws:
        reply = agent(activate(ws))
        command = ws.receive_json()
        ws.send_json({"v": 1, "type": "result", "id": command["id"], "ok": False, "error": error})
        response = reply.result(timeout=10)
    assert response.status_code == 200
    assert response.json() == {"ok": False, "error": error}


def test_a_second_command_is_busy_and_a_closed_tab_is_gone(client, agent):
    with client.websocket_connect(WS, headers=PAGE) as ws:
        code = activate(ws)
        reply = agent(code)
        ws.receive_json()
        second = client.post(COMMAND, json=READ, headers={"X-Velxio-Session": code})
        assert second.status_code == 409
        assert second.json()["error"]["code"] == "busy"
        ws.close()
        response = reply.result(timeout=10)
    assert response.status_code == 410
    assert response.json()["error"]["code"] == "tab_closed"

    after = client.post(COMMAND, json=READ, headers={"X-Velxio-Session": code})
    assert after.status_code == 404


def test_a_silent_tab_times_out(client, agent, monkeypatch):
    monkeypatch.setattr(automation, "store", SessionStore(grace_s=0))
    with client.websocket_connect(WS, headers=PAGE) as ws:
        response = agent(activate(ws), {**READ, "timeout_ms": 1}).result(timeout=10)
    assert response.status_code == 504
    assert response.json()["error"]["code"] == "timeout"


@pytest.mark.parametrize("headers", [{}, {"X-Velxio-Session": "vlx_not-a-real-code"}])
def test_an_unknown_code_is_refused_without_repeating_it(client, headers):
    response = client.post(COMMAND, json=READ, headers=headers)
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "session_not_found"
    assert "vlx_not-a-real-code" not in response.text


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"[]",
        b"{}",
        b'{"name":"eval"}',
        b'{"name":["read"]}',
        b'{"name":"read","params":[]}',
        b'{"name":"read","timeout_ms":0}',
        b'{"name":"read","timeout_ms":110001}',
        b'{"name":"read","timeout_ms":true}',
        b'{"name":"read","params":{"x":Infinity}}',
    ],
)
def test_a_malformed_command_is_refused(client, body):
    with client.websocket_connect(WS, headers=PAGE) as ws:
        headers = {"X-Velxio-Session": activate(ws)}
        response = client.post(COMMAND, content=body, headers=headers)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"


# ── Raw ASGI: what TestClient cannot show ────────────────────────────────────


def post_scope(code: str, *headers: tuple[bytes, bytes]) -> dict:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": COMMAND,
        "raw_path": COMMAND.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": [(b"x-velxio-session", code.encode()), *headers],
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 8001),
    }


async def ignore(_text: str) -> None:
    pass


@pytest.mark.asyncio
@pytest.mark.parametrize("declared", [True, False])
async def test_an_oversized_body_is_not_read_to_the_end(app, store, declared):
    _, code = store.open(ignore)
    chunk = b"x" * (1024 * 1024)
    reads = 0
    sent = []

    async def receive():
        nonlocal reads
        reads += 1
        assert reads <= 6, "kept reading past the limit"
        return {"type": "http.request", "body": chunk, "more_body": True}

    async def send(message):
        sent.append(message)

    length = (b"content-length", str(MAX_COMMAND_BYTES + 1).encode())
    await app(post_scope(code, *([length] if declared else [])), receive, send)

    assert sent[0]["status"] == 413
    assert json.loads(sent[1]["body"])["error"]["code"] == "too_large"
    assert reads == (0 if declared else 6)


@pytest.mark.asyncio
async def test_a_client_that_leaves_cancels_the_command(app, store):
    to_tab = []
    command_sent = asyncio.Event()

    async def tab(text: str) -> None:
        to_tab.append(json.loads(text))
        command_sent.set()

    session, code = store.open(tab)
    body = [{"type": "http.request", "body": json.dumps(READ).encode(), "more_body": False}]

    async def receive():
        if body:
            return body.pop()
        await command_sent.wait()
        return {"type": "http.disconnect"}

    async def send(_message):
        pass

    await asyncio.wait_for(app(post_scope(code), receive, send), timeout=10)

    assert [message["type"] for message in to_tab] == ["command", "cancel"]
    assert to_tab[0]["id"] == to_tab[1]["id"]
    assert not session.busy
