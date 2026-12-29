"""Bridge between an AI agent (over HTTP, from the MCP server) and the Velxio
tab whose user turned agent control on (over a WebSocket).

The session code is a secret. It travels in the X-Velxio-Session header and in
the `ready` message only: never in a URL, a log line or an error.
"""

import asyncio
import json
import logging
from typing import Any

from fastapi import APIRouter, Request, Response, WebSocket
from starlette.requests import ClientDisconnect

from app.core.origins import is_allowed_origin
from app.services.automation_sessions import (
    DEFAULT_TIMEOUT_MS,
    MAX_COMMAND_BYTES,
    MAX_RESULT_BYTES,
    MAX_TIMEOUT_MS,
    PROTOCOL_VERSION,
    AutomationError,
    AutomationSession,
    SessionLimitError,
    SessionStore,
)

router = APIRouter()
logger = logging.getLogger(__name__)

store = SessionStore()

HELLO_TIMEOUT_S = 5.0

CLOSE_PROTOCOL = 4400
CLOSE_ORIGIN = 4403
CLOSE_EXPIRED = 4408
CLOSE_TOO_BIG = 1009
CLOSE_TRY_LATER = 1013

COMMANDS = ("load", "control", "read", "act")

HTTP_STATUS = {
    "session_not_found": 404,
    "busy": 409,
    "tab_closed": 410,
    "too_large": 413,
    "invalid_request": 422,
    "timeout": 504,
}


class _BadFrame(Exception):
    def __init__(self, close_code: int) -> None:
        super().__init__()
        self.close_code = close_code


def _reject_constant(_name: str) -> None:
    raise ValueError("NaN and Infinity are not JSON")


def _parse_object(raw: str | bytes | bytearray) -> dict[str, Any]:
    """Parse a JSON object; ValueError for anything else."""
    try:
        value = json.loads(raw, parse_constant=_reject_constant)
    except RecursionError:
        raise ValueError("JSON nested too deeply") from None
    if not isinstance(value, dict):
        raise ValueError("Expected a JSON object")
    return value


# ── Tab side ─────────────────────────────────────────────────────────────────


async def _receive_frame(websocket: WebSocket) -> dict[str, Any] | None:
    """Next message from the tab, or None once it has disconnected."""
    event = await websocket.receive()
    if event["type"] == "websocket.disconnect":
        return None
    text = event.get("text")
    if text is None:
        raise _BadFrame(CLOSE_PROTOCOL)
    if len(text) > MAX_RESULT_BYTES or len(text.encode("utf-8", "replace")) > MAX_RESULT_BYTES:
        raise _BadFrame(CLOSE_TOO_BIG)
    try:
        frame = _parse_object(text)
    except ValueError:
        raise _BadFrame(CLOSE_PROTOCOL) from None
    if frame.get("v") != PROTOCOL_VERSION:
        raise _BadFrame(CLOSE_PROTOCOL)
    return frame


def _reply_from(frame: dict[str, Any]) -> dict[str, Any]:
    """The HTTP body for a `result` frame, holding only the contract's fields."""
    if frame.get("ok") is True and isinstance(frame.get("result"), dict):
        return {"ok": True, "result": frame["result"]}
    error = frame.get("error")
    if frame.get("ok") is False and isinstance(error, dict) and isinstance(error.get("code"), str):
        details = error.get("details")
        return {
            "ok": False,
            "error": {
                "code": error["code"],
                "message": str(error.get("message") or error["code"]),
                "details": details if isinstance(details, dict) else {},
            },
        }
    raise _BadFrame(CLOSE_PROTOCOL)


async def _receive_results(websocket: WebSocket, session: AutomationSession) -> int | None:
    """Deliver replies until the tab leaves (None) or must be closed (a code)."""
    try:
        while (frame := await _receive_frame(websocket)) is not None:
            if frame.get("type") != "result" or not isinstance(frame.get("id"), str):
                return CLOSE_PROTOCOL
            session.resolve(frame["id"], _reply_from(frame))
    except _BadFrame as exc:
        return exc.close_code
    return None


async def _close(websocket: WebSocket, code: int, reason: str = "") -> None:
    try:
        await websocket.close(code=code, reason=reason)
    except Exception:
        # The tab left first; there is nobody to tell.
        logger.debug("automation socket was already closed")


async def _stop(*tasks: asyncio.Task) -> None:
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def _said_hello(websocket: WebSocket) -> bool:
    """Wait for the tab's hello. False when the connection is over instead."""
    try:
        hello = await asyncio.wait_for(_receive_frame(websocket), HELLO_TIMEOUT_S)
    except asyncio.TimeoutError:
        await _close(websocket, CLOSE_PROTOCOL)
        return False
    except _BadFrame as exc:
        await _close(websocket, exc.close_code)
        return False
    if hello is None:
        return False
    if hello.get("type") != "hello":
        await _close(websocket, CLOSE_PROTOCOL)
        return False
    return True


@router.websocket("/ws")
async def automation_websocket(websocket: WebSocket) -> None:
    # Accept before refusing: a handshake rejected outright reaches the page
    # as a bare 1006, without the code that says why.
    await websocket.accept()
    if not is_allowed_origin(websocket.headers.get("origin"), websocket.headers.get("host")):
        await _close(websocket, CLOSE_ORIGIN)
        return

    try:
        with store.handshake():
            if not await _said_hello(websocket):
                return
        session, code = store.open(websocket.send_text)
    except SessionLimitError:
        await _close(websocket, CLOSE_TRY_LATER)
        return
    close_code: int | None = None
    close_reason = ""
    try:
        try:
            await websocket.send_text(
                json.dumps(
                    {
                        "v": PROTOCOL_VERSION,
                        "type": "ready",
                        "code": code,
                        "idle_timeout_s": store.idle_timeout_s,
                        "max_age_s": store.max_age_s,
                    }
                )
            )
        except Exception:
            return  # left between hello and ready
        del code

        receiver = asyncio.create_task(_receive_results(websocket, session))
        expiry = asyncio.create_task(session.wait_expired())
        try:
            await asyncio.wait({receiver, expiry}, return_when=asyncio.FIRST_COMPLETED)
            if receiver.done():
                close_code = receiver.result()
            else:
                # The page tells the two limits apart by this word.
                close_code, close_reason = CLOSE_EXPIRED, expiry.result()
        finally:
            await _stop(receiver, expiry)
    finally:
        # Before the closing handshake, which can take seconds: from here on
        # the code opens nothing.
        store.close(session)
    if close_code is not None:
        await _close(websocket, close_code, close_reason)


# ── Agent side ───────────────────────────────────────────────────────────────


def _json_response(body: dict[str, Any], status_code: int = 200) -> Response:
    # "replace": serial text cut in the middle of an emoji arrives as a lone
    # surrogate, which UTF-8 cannot carry.
    content = json.dumps(body, ensure_ascii=False).encode("utf-8", "replace")
    return Response(content, status_code=status_code, media_type="application/json")


async def _read_body(request: Request) -> bytearray:
    """Read the body, giving up as soon as it is known to be too large."""
    too_large = AutomationError("too_large", "The command is larger than 5 MB.")
    declared = request.headers.get("content-length", "")
    if declared.isdecimal() and int(declared) > MAX_COMMAND_BYTES:
        raise too_large
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_COMMAND_BYTES:
            raise too_large
        body += chunk
    return body


def _parse_command(raw: bytearray) -> tuple[str, dict[str, Any], int]:
    try:
        body = _parse_object(raw)
    except ValueError:
        raise AutomationError("invalid_request", "The body must be a JSON object.") from None
    name = body.get("name")
    if not isinstance(name, str) or name not in COMMANDS:
        raise AutomationError("invalid_request", f"'name' must be one of: {', '.join(COMMANDS)}.")
    params = body.get("params", {})
    if not isinstance(params, dict):
        raise AutomationError("invalid_request", "'params' must be an object.")
    timeout_ms = body.get("timeout_ms", DEFAULT_TIMEOUT_MS)
    if (
        not isinstance(timeout_ms, int)
        or isinstance(timeout_ms, bool)
        or not 1 <= timeout_ms <= MAX_TIMEOUT_MS
    ):
        raise AutomationError(
            "invalid_request", f"'timeout_ms' must be an integer from 1 to {MAX_TIMEOUT_MS}."
        )
    return name, params, timeout_ms


async def _client_left(request: Request) -> None:
    while (await request.receive())["type"] != "http.disconnect":
        pass


@router.post("/command")
async def automation_command(request: Request) -> Response:
    try:
        # The code comes first: without a session, the body is not even read.
        session = store.find(request.headers.get("x-velxio-session", ""))
        if session is None:
            raise AutomationError(
                "session_not_found",
                "No active GazzolaLab tab has this code. Ask the user to activate agent "
                "control in the editor and share the code it shows.",
            )
        name, params, timeout_ms = _parse_command(await _read_body(request))

        running = asyncio.create_task(session.execute(name, params, timeout_ms))
        gone = asyncio.create_task(_client_left(request))
        try:
            await asyncio.wait({running, gone}, return_when=asyncio.FIRST_COMPLETED)
            if not running.done():
                return Response(status_code=499)  # nobody is left to read it
            return _json_response(running.result())
        finally:
            # Cancelling `running` is what tells the tab to stop.
            await _stop(running, gone)
    except ClientDisconnect:
        return Response(status_code=499)
    except AutomationError as exc:
        error = {"code": exc.code, "message": exc.message, "details": {}}
        return _json_response({"ok": False, "error": error}, HTTP_STATUS[exc.code])
