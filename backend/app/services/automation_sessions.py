"""Sessions that let an AI agent operate the simulation open in a browser tab.

The tab opens a WebSocket only after the user turns the feature on. That socket
IS the session: with no socket there is nothing to address, so a tab that was
never activated cannot be reached. Sessions live in this process's memory,
which means the backend has to run as a single worker.

Standard library only: the MCP process imports the limits from here.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import secrets
import time
import uuid
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from typing import Any, Literal

PROTOCOL_VERSION = 1

IDLE_TIMEOUT_S = 30 * 60
MAX_AGE_S = 4 * 60 * 60

# Process-wide ceilings. Connections that have not said hello are counted apart,
# so that opening sockets and staying silent cannot use up the sessions.
MAX_SESSIONS = 100
MAX_HANDSHAKES = 50

MAX_COMMAND_BYTES = 5 * 1024 * 1024
MAX_RESULT_BYTES = 1024 * 1024

DEFAULT_TIMEOUT_MS = 50_000
MAX_TIMEOUT_MS = 110_000
# The tab enforces timeout_ms itself and answers with the state it reached.
# The API waits this much longer before giving up on the tab.
TIMEOUT_GRACE_S = 5.0
# A tab that stopped reading must not hold the request that is cancelling it.
CANCEL_SEND_TIMEOUT_S = 5.0

SendText = Callable[[str], Awaitable[None]]
ExpiryReason = Literal["idle", "max_age"]


class AutomationError(Exception):
    """A failure with a code the agent can act on. Never carries the secret."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class SessionLimitError(Exception):
    """The server already holds as many tabs as it accepts."""


def _tab_closed() -> AutomationError:
    return AutomationError(
        "tab_closed",
        "The GazzolaLab tab disconnected. Ask the user to activate agent control again "
        "and share the new code.",
    )


def _hash_code(code: str) -> bytes:
    return hashlib.sha256(code.encode("utf-8", "replace")).digest()


class AutomationSession:
    """One activated tab. Runs one command at a time."""

    def __init__(
        self,
        code_hash: bytes,
        send_text: SendText,
        *,
        idle_timeout_s: float,
        max_age_s: float,
        grace_s: float,
        clock: Callable[[], float],
    ) -> None:
        self.code_hash = code_hash
        self._send_text = send_text
        self._idle_timeout_s = idle_timeout_s
        self._max_age_s = max_age_s
        self._grace_s = grace_s
        self._clock = clock
        self._created_at = clock()
        self._last_used_at = self._created_at
        self._closed = False
        self._pending_id: str | None = None
        # Resolves to the tab's reply, or to the AutomationError that ended it.
        self._pending: asyncio.Future[dict[str, Any] | AutomationError] | None = None

    @property
    def busy(self) -> bool:
        return self._pending is not None

    def seconds_left(self) -> float:
        now = self._clock()
        age_left = self._created_at + self._max_age_s - now
        # A command in progress is use, however long it takes.
        idle_since = now if self.busy else self._last_used_at
        return min(age_left, idle_since + self._idle_timeout_s - now)

    async def wait_expired(self) -> ExpiryReason:
        """Return once the session has expired, saying which limit ended it."""
        while (left := self.seconds_left()) > 0:
            await asyncio.sleep(left)
        # Past the total limit, activity would not have saved it.
        too_old = self._clock() - self._created_at >= self._max_age_s
        return "max_age" if too_old else "idle"

    async def execute(self, name: str, params: dict[str, Any], timeout_ms: int) -> dict[str, Any]:
        """Run one command in the tab and return its reply.

        The reply is `{"ok": True, "result": …}` or `{"ok": False, "error": …}`.
        Raises AutomationError when the tab gave none. If the caller is
        cancelled (its HTTP client left), the tab is told to stop.
        """
        if self._closed:
            raise _tab_closed()
        if self._pending is not None:
            raise AutomationError("busy", "Another command is still running in this tab.")

        # No await between the check above and this assignment: two requests
        # arriving together cannot both pass.
        command_id = str(uuid.uuid4())
        pending = asyncio.get_running_loop().create_future()
        self._pending_id = command_id
        self._pending = pending
        self._last_used_at = self._clock()
        command = {
            "v": PROTOCOL_VERSION,
            "type": "command",
            "id": command_id,
            "name": name,
            "params": params,
            "timeout_ms": timeout_ms,
        }
        try:
            reply = await asyncio.wait_for(
                self._exchange(command, pending), timeout_ms / 1000 + self._grace_s
            )
        except asyncio.TimeoutError:
            await self._send_cancel(command_id)
            raise AutomationError("timeout", "The GazzolaLab tab did not answer in time.") from None
        except asyncio.CancelledError:
            await self._send_cancel(command_id)
            raise
        finally:
            # Only now, after the cancel went out, may the next command go.
            self._pending_id = None
            self._pending = None
            self._last_used_at = self._clock()
        if isinstance(reply, AutomationError):
            raise reply
        return reply

    async def _exchange(
        self,
        command: dict[str, Any],
        pending: asyncio.Future[dict[str, Any] | AutomationError],
    ) -> dict[str, Any] | AutomationError:
        try:
            await self._send_text(json.dumps(command))
        except Exception:
            # The socket is going away; its route closes the session.
            return _tab_closed()
        return await pending

    async def _send_cancel(self, command_id: str) -> None:
        if self._closed:
            return
        message = json.dumps({"v": PROTOCOL_VERSION, "type": "cancel", "id": command_id})
        try:
            await asyncio.wait_for(self._send_text(message), CANCEL_SEND_TIMEOUT_S)
        except Exception:
            pass

    def resolve(self, command_id: str, reply: dict[str, Any]) -> bool:
        """Deliver a reply from the tab. A late or unknown id is dropped."""
        if self._pending is None or self._pending.done() or command_id != self._pending_id:
            return False
        self._pending.set_result(reply)
        return True

    def close(self) -> None:
        self._closed = True
        if self._pending is not None and not self._pending.done():
            self._pending.set_result(_tab_closed())


class SessionStore:
    def __init__(
        self,
        *,
        idle_timeout_s: float = IDLE_TIMEOUT_S,
        max_age_s: float = MAX_AGE_S,
        grace_s: float = TIMEOUT_GRACE_S,
        clock: Callable[[], float] = time.monotonic,
        max_sessions: int = MAX_SESSIONS,
        max_handshakes: int = MAX_HANDSHAKES,
    ) -> None:
        self.idle_timeout_s = idle_timeout_s
        self.max_age_s = max_age_s
        self._grace_s = grace_s
        self._clock = clock
        self._max_sessions = max_sessions
        self._max_handshakes = max_handshakes
        self._handshakes = 0
        self._sessions: list[AutomationSession] = []

    def __len__(self) -> int:
        return len(self._sessions)

    @contextmanager
    def handshake(self) -> Iterator[None]:
        """Hold a place for a connection that has not become a session yet."""
        if self._handshakes >= self._max_handshakes:
            raise SessionLimitError
        self._handshakes += 1
        try:
            yield
        finally:
            self._handshakes -= 1

    def open(self, send_text: SendText) -> tuple[AutomationSession, str]:
        """Create a session and its code. Only the code's hash is kept.

        Raises SessionLimitError when the server is full.
        """
        if len(self._sessions) >= self._max_sessions:
            raise SessionLimitError
        code = f"vlx_{secrets.token_urlsafe(24)}"
        session = AutomationSession(
            _hash_code(code),
            send_text,
            idle_timeout_s=self.idle_timeout_s,
            max_age_s=self.max_age_s,
            grace_s=self._grace_s,
            clock=self._clock,
        )
        self._sessions.append(session)
        return session, code

    def find(self, code: str) -> AutomationSession | None:
        wanted = _hash_code(code)
        found = None
        for session in self._sessions:
            if hmac.compare_digest(session.code_hash, wanted):
                found = session
        # The route closes an expired session on its own timer; do not depend
        # on that timer having fired already.
        if found is not None and found.seconds_left() <= 0:
            return None
        return found

    def close(self, session: AutomationSession) -> None:
        session.close()
        if session in self._sessions:
            self._sessions.remove(session)
