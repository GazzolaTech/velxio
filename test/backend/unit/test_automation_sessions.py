"""Sessions behind the agent-control bridge: one secret per tab, one command at
a time, and nothing left pending however a command ends."""

import asyncio
import json

import pytest

from app.services.automation_sessions import AutomationError, SessionLimitError, SessionStore


class Tab:
    """Records what the API sends to one browser tab."""

    def __init__(self):
        self.sent: list[dict] = []
        self._arrived = asyncio.Condition()

    async def send_text(self, text: str) -> None:
        async with self._arrived:
            self.sent.append(json.loads(text))
            self._arrived.notify_all()

    async def message(self, index: int) -> dict:
        async with self._arrived:
            await asyncio.wait_for(
                self._arrived.wait_for(lambda: len(self.sent) > index), timeout=10
            )
        return self.sent[index]


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


async def ignore(_text: str) -> None:
    pass


OK = {"ok": True, "result": {"phase": "stopped"}}


def test_each_session_has_its_own_code_and_only_the_hash_is_kept():
    store = SessionStore()
    first, first_code = store.open(ignore)
    second, second_code = store.open(ignore)

    assert first_code.startswith("vlx_")
    assert first_code != second_code
    assert store.find(first_code) is first
    assert store.find(second_code) is second
    assert store.find("vlx_wrong") is None
    assert store.find("") is None
    for value in vars(first).values():
        assert first_code not in repr(value)
        assert first_code.encode() != value


def test_a_closed_session_is_gone():
    store = SessionStore()
    session, code = store.open(ignore)
    store.close(session)
    store.close(session)
    assert store.find(code) is None
    assert len(store) == 0


def test_an_idle_session_expires():
    clock = Clock()
    store = SessionStore(idle_timeout_s=1800, max_age_s=14400, clock=clock)
    _, code = store.open(ignore)
    clock.now += 1799
    assert store.find(code) is not None
    clock.now += 1
    assert store.find(code) is None


@pytest.mark.asyncio
async def test_use_postpones_the_idle_limit_but_not_the_total_one():
    clock = Clock()
    store = SessionStore(idle_timeout_s=100, max_age_s=250, clock=clock)
    tab = Tab()
    session, code = store.open(tab.send_text)

    for index in range(2):
        clock.now += 90
        running = asyncio.create_task(session.execute("read", {}, 50_000))
        command = await tab.message(index)
        session.resolve(command["id"], OK)
        await running

    assert session.seconds_left() == 70
    clock.now += 70
    assert store.find(code) is None
    assert await session.wait_expired() == "max_age"  # returns at once


@pytest.mark.asyncio
async def test_an_unused_session_expires_as_idle():
    clock = Clock()
    session, _ = SessionStore(idle_timeout_s=100, max_age_s=250, clock=clock).open(ignore)
    clock.now += 100
    assert await session.wait_expired() == "idle"


def test_the_number_of_sessions_is_limited():
    store = SessionStore(max_sessions=2)
    first, _ = store.open(ignore)
    store.open(ignore)
    with pytest.raises(SessionLimitError):
        store.open(ignore)
    assert len(store) == 2
    store.close(first)
    store.open(ignore)


def test_connections_without_hello_are_limited_and_give_their_place_back():
    store = SessionStore(max_handshakes=1)
    with store.handshake():
        with pytest.raises(SessionLimitError):
            with store.handshake():
                pass
        store.open(ignore)  # counted apart
    with store.handshake():
        pass


@pytest.mark.asyncio
async def test_a_command_in_progress_is_not_idle():
    clock = Clock()
    store = SessionStore(idle_timeout_s=100, max_age_s=1000, clock=clock)
    tab = Tab()
    session, _ = store.open(tab.send_text)
    running = asyncio.create_task(session.execute("act", {"steps": []}, 50_000))
    command = await tab.message(0)
    clock.now += 101
    assert session.seconds_left() == 100
    session.resolve(command["id"], OK)
    await running


@pytest.mark.asyncio
async def test_a_command_reaches_the_tab_and_its_reply_comes_back():
    tab = Tab()
    session, _ = SessionStore().open(tab.send_text)
    running = asyncio.create_task(session.execute("control", {"action": "run"}, 50_000))
    command = await tab.message(0)

    assert command == {
        "v": 1,
        "type": "command",
        "id": command["id"],
        "name": "control",
        "params": {"action": "run"},
        "timeout_ms": 50_000,
    }
    assert session.resolve(command["id"], OK) is True
    assert session.resolve(command["id"], {"ok": True, "result": {}}) is False
    assert await running == OK
    assert not session.busy


@pytest.mark.asyncio
async def test_two_simultaneous_commands_only_one_runs():
    tab = Tab()
    session, _ = SessionStore().open(tab.send_text)
    tasks = [asyncio.create_task(session.execute("read", {}, 50_000)) for _ in range(2)]
    command = await tab.message(0)
    session.resolve(command["id"], OK)
    first, second = await asyncio.gather(*tasks, return_exceptions=True)

    assert first == OK
    assert isinstance(second, AutomationError) and second.code == "busy"
    assert len(tab.sent) == 1


@pytest.mark.asyncio
async def test_a_reply_with_another_id_is_dropped():
    tab = Tab()
    session, _ = SessionStore().open(tab.send_text)
    assert session.resolve("nothing-pending", OK) is False
    running = asyncio.create_task(session.execute("read", {}, 50_000))
    command = await tab.message(0)
    assert session.resolve("other", {"ok": True, "result": {"wrong": True}}) is False
    session.resolve(command["id"], OK)
    assert await running == OK


@pytest.mark.asyncio
async def test_a_timeout_cancels_in_the_tab_and_frees_the_session():
    tab = Tab()
    session, _ = SessionStore(grace_s=0).open(tab.send_text)
    with pytest.raises(AutomationError) as caught:
        await session.execute("read", {}, 1)
    assert caught.value.code == "timeout"

    # The deadline may beat the send, so look only for the cancel.
    cancel = tab.sent[-1]
    assert cancel["type"] == "cancel"
    assert not session.busy
    # The late reply finds nobody.
    assert session.resolve(cancel["id"], OK) is False


@pytest.mark.asyncio
async def test_a_client_that_leaves_cancels_in_the_tab():
    tab = Tab()
    session, _ = SessionStore().open(tab.send_text)
    running = asyncio.create_task(session.execute("act", {"steps": []}, 50_000))
    command = await tab.message(0)
    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert tab.sent[1:] == [{"v": 1, "type": "cancel", "id": command["id"]}]
    assert not session.busy


@pytest.mark.asyncio
async def test_a_tab_closed_midway_ends_the_command():
    store = SessionStore()
    tab = Tab()
    session, _ = store.open(tab.send_text)
    running = asyncio.create_task(session.execute("read", {}, 50_000))
    await tab.message(0)
    store.close(session)
    with pytest.raises(AutomationError) as caught:
        await running
    assert caught.value.code == "tab_closed"

    with pytest.raises(AutomationError) as caught:
        await session.execute("read", {}, 50_000)
    assert caught.value.code == "tab_closed"


@pytest.mark.asyncio
async def test_a_socket_that_fails_to_send_is_a_closed_tab():
    async def broken(_text: str) -> None:
        raise RuntimeError("socket is closed")

    session, _ = SessionStore().open(broken)
    with pytest.raises(AutomationError) as caught:
        await session.execute("read", {}, 50_000)
    assert caught.value.code == "tab_closed"
    assert not session.busy


@pytest.mark.asyncio
async def test_two_tabs_do_not_see_each_other():
    store = SessionStore()
    one, two = Tab(), Tab()
    first, _ = store.open(one.send_text)
    second, _ = store.open(two.send_text)

    running = asyncio.create_task(first.execute("read", {}, 50_000))
    command = await one.message(0)
    assert two.sent == []
    assert second.resolve(command["id"], {"ok": True, "result": {"from": "two"}}) is False
    store.close(second)
    first.resolve(command["id"], OK)
    assert await running == OK
