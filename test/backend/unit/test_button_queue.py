"""
test_button_queue.py: a press of a push button on a pin of its own is not lost
when the host pauses the ESP32's guest (app/services/matrix_keypad.py,
ButtonPin, and `button` on the worker's set_pin).

Only a level a person caused carries the mark. Every other signal on the same
command (another board's output, a chip, the solver) lands at once, as before.
"""
from __future__ import annotations

import time
from types import SimpleNamespace

import pytest

from app.services.esp32_lib_manager import EspLibManager
from app.services.matrix_keypad import OBSERVE_US, UNSEEN_STEPS, ButtonPin, ReadPace

PIN = 4


def polling(until_s: float) -> ReadPace:
    """A guest that has read its pins every 10 ms for the last second."""
    pace = ReadPace()
    for i in range(100, -1, -1):
        pace.look((until_s - i / 100) * 1e6, until_s - i / 100, True)
    return pace


# ── the state of one pin ─────────────────────────────────────────────────────

def count_presses(taps, pauses, until_ms: int, queued: bool = True,
                  pace: ReadPace | None = None, busy_ms: int = 0) -> int:
    """Taps [(down_ms, up_ms)] on an active-LOW button, read every 10 ms by a
    sketch with a 30 ms debounce that does not run during `pauses`, nor reads
    for `busy_ms` after each press it takes (a slow LCD)."""
    pace = pace or polling(-0.01)
    btn = ButtonPin(PIN, 1, pace)
    events = sorted([(d, 0) for d, _ in taps] + [(u, 1) for _, u in taps])
    level = stable = raw = 1
    raw_since = presses = next_read = 0
    timer = None
    for ms in range(until_ms):
        while events and events[0][0] <= ms:
            to = events.pop(0)[1]
            changes = btn.press(to, to == 0, ms / 1000) if queued else [(PIN, to)]
            for _, level in changes:
                pass
        if timer is not None and ms >= timer:
            timer = None
            if btn.due_in(ms / 1000) is not None:
                for _, level in btn.tick(ms / 1000):
                    pass
        if timer is None and btn.due_in(ms / 1000) is not None:
            timer = ms + 50
        if ms < next_read or any(a <= ms < b for a, b in pauses):
            continue
        next_read = ms + 10
        pace.look(ms * 1000, ms / 1000, not btn.down)
        for _, level in btn.on_read(ms * 1000, ms / 1000):
            pass
        if level != raw:
            raw, raw_since = level, ms
        elif ms - raw_since >= 30 and raw != stable:
            stable = raw
            presses += stable == 0
            if stable == 0 and busy_ms:
                next_read = ms + busy_ms
    return presses


def delays(btn: ButtonPin, came: dict[int, int]) -> list[int]:
    """How late each level {ms: level} gets in, in ms, when no read lets it."""
    entered, timer = [], None
    for ms in range(min(came), max(came) + 1000):
        now = ms / 1000
        if ms in came:
            entered += [(ms, to) for _, to in btn.press(came[ms], came[ms] == 0, now)]
        if timer is not None and ms >= timer:
            timer = None
            if btn.due_in(now) is not None:
                entered += [(ms, to) for _, to in btn.tick(now)]
        due = btn.due_in(now)
        if timer is None and due is not None:
            timer = ms + max(1, round(due * 1000))
    assert [to for _, to in entered] == list(came.values())
    return [at - ms for (at, _), ms in zip(entered, came)]


TAPS = [(200 + 400 * i, 450 + 400 * i) for i in range(5)]
# The guest stops before each release and wakes 10 ms before the next press.
PAUSES = [(440 + 400 * i, 590 + 400 * i) for i in range(5)]


def test_setup_the_level_applied_at_once_loses_presses():
    assert count_presses(TAPS, PAUSES, 2800, queued=False) == 1
    assert count_presses([(200, 250)], [(190, 500)], 1200, queued=False) == 0


def test_a_pause_loses_no_press():
    assert count_presses(TAPS, PAUSES, 2800) == 5
    assert count_presses([(200, 250)], [(190, 500)], 1200) == 1
    assert count_presses([(1200, 1450), (1600, 1850)], [(1190, 1790)], 2600) == 2


STARTING = [(0, 250), (400, 650), (800, 1050)]


def test_no_press_is_lost_when_it_comes_as_the_firmware_starts():
    """The first read comes after the press, and an LCD hides the release."""
    assert count_presses(STARTING, [(0, 190)], 1600, pace=ReadPace(), busy_ms=220) == 3


def test_a_whole_tap_before_the_first_read_is_not_seen_and_costs_no_other():
    assert count_presses(STARTING, [(0, 400)], 1600, pace=ReadPace(), busy_ms=220) == 2


def look(btn: ButtonPin) -> None:
    for us in range(0, OBSERVE_US + 1, 10_000):
        btn.on_read(us, 10.0)


def test_a_level_already_seen_gives_way_at_once():
    btn = ButtonPin(PIN, 1, polling(10.0))
    assert btn.press(0, True, 10.0) == [(PIN, 0)]
    look(btn)
    assert btn.press(1, False, 10.0) == [(PIN, 1)]


def test_an_active_high_button_waits_the_same():
    btn = ButtonPin(PIN, 0, polling(10.0))
    assert btn.press(1, True, 10.0) == [(PIN, 1)]
    assert btn.press(0, False, 10.0) == []
    look(btn)
    assert btn.held == 0


def test_a_guest_that_reads_nothing_gets_the_level_at_the_ceiling():
    btn = ButtonPin(PIN, 1, polling(10.0))
    btn.press(0, True, 10.0)
    btn.press(1, False, 10.0)
    for _ in range(UNSEEN_STEPS - 1):
        assert btn.tick(10.5) == []
    assert btn.tick(10.5) == [(PIN, 1)]
    # Known not to poll from here: presses at a person's pace do not wait.
    assert btn.press(0, True, 10.7) == [(PIN, 0)]
    assert btn.press(1, False, 10.95) == [(PIN, 1)]


def test_a_sketch_that_reads_only_while_it_is_down_waits_once():
    pace = ReadPace()
    btn = ButtonPin(PIN, 1, pace)
    for start in (1.0, 2.0, 3.0):
        btn.press(0, True, start)
        for i in range(25):
            pace.look((start + i / 100) * 1e6, start + i / 100, not btn.down)
        look(btn)
        btn.press(1, False, start + 0.25)
        changes = btn.press(0, True, start + 0.4)
        if start == 1.0:  # it may be a loop that is starting
            assert changes == []
            for _ in range(UNSEEN_STEPS):
                changes = btn.tick(start + 0.4)
        assert changes == [(PIN, 0)]
        look(btn)
        btn.press(1, False, start + 0.6)


def test_a_double_click_on_an_interrupt_does_not_wait_for_a_sensor_read_now_and_then():
    """A DHT22 read every 2 s, some 20 ms of reads, is no loop on the button."""
    pace = ReadPace()
    for burst in range(5):
        for i in range(5):
            at = 2 * burst + i * 0.005
            pace.look(at * 1e6, at, True)
    late = delays(ButtonPin(PIN, 1, pace), {8300: 0, 8380: 1, 8460: 0, 8540: 1})
    assert max(late) <= 101


def test_that_sketch_waits_once_at_most_as_it_starts():
    pace = ReadPace()
    for at in (0.0, 0.005, 0.01):
        pace.look(at * 1e6, at, True)
    late = delays(ButtonPin(PIN, 1, pace),
                  {1000: 0, 1250: 1, 1400: 0, 1650: 1, 2400: 0, 2650: 1, 2800: 0, 3050: 1})
    assert max(late) <= 510
    assert late[4:] == [0, 0, 0, 0]


def test_a_sketch_on_interrupts_alone_never_waits():
    late = delays(ButtonPin(PIN, 1, ReadPace()), {1000: 0, 1250: 1, 1400: 0, 1650: 1})
    assert late == [0, 0, 0, 0]


def test_the_pace_of_the_reads():
    pace = polling(10.0)
    assert pace.polls(10.6), 'a pause under way'
    assert not pace.polls(13.0), 'it stopped'
    pace.look(10.6e6, 10.6, True)
    assert pace.polls(10.6), 'one long gap between frequent reads'
    pace.gave_up()
    assert not pace.polls(10.61)
    pace.look(10.62e6, 10.62, True)
    assert pace.polls(10.62), 'it reads again'


def test_another_signal_goes_ahead_of_what_waits_and_the_last_level_holds():
    btn = ButtonPin(PIN, 1, polling(10.0))
    btn.press(0, True, 10.0)
    btn.press(1, False, 10.0)
    assert btn.override(1) is False, 'where it ends already: the press goes on'
    assert btn.held == 0
    assert btn.override(0) is True
    look(btn)
    assert btn.due_in(99.0) is None
    assert btn.held == 0


# ── the mark on its way to the worker ────────────────────────────────────────

def test_the_manager_passes_the_mark_and_only_when_there_is_one(monkeypatch):
    manager = EspLibManager()
    manager._instances['tab'] = SimpleNamespace(
        running=True, process=SimpleNamespace(returncode=None))
    sent = []
    monkeypatch.setattr(manager, '_write_cmd', lambda _inst, cmd: sent.append(cmd))
    manager.set_pin_state('tab', PIN, 0, 1)
    manager.set_pin_state('tab', PIN, 1)
    assert sent == [{'cmd': 'set_pin', 'pin': PIN, 'value': 0, 'button': 1},
                    {'cmd': 'set_pin', 'pin': PIN, 'value': 1}]


# ── inside the worker ────────────────────────────────────────────────────────

pytest.importorskip('wasmtime', reason='the rig module needs wasmtime')

from .test_board_buses_repro_worker import worker  # noqa: E402,F401
from .test_board_buses_worker_pads import drive, set_pins  # noqa: E402
from .test_matrix_keypad_worker import NO_CEILING, look as guest_looks  # noqa: E402


@pytest.fixture
def start(worker, monkeypatch):  # noqa: F811
    """A guest that polls its pins, or reads them every 2 s (`every_ms`). With
    `tmp_path` the wait for one that polls never runs out."""
    monkeypatch.setenv('BB_FAKE_GUEST_CLOCK', '1')
    monkeypatch.setenv('BB_FAKE_BQL', '1')

    def make(tmp_path=None, every_ms=100):
        kw = {}
        if tmp_path is not None:
            kw['script'] = tmp_path / 'worker_no_ceiling.py'
            kw['script'].write_text(NO_CEILING)
        w = worker(**kw)
        for i in range(10):
            w.guest('clock', ns=i * every_ms * 1_000_000)
            w.guest('dir', slot=-1, value=-1)
            time.sleep(0.01)  # the worker takes one look every 5 ms
        return w

    return make


def put(w, level: int, button: int | None = None) -> None:
    mark = {} if button is None else {'button': button}
    w.send({'cmd': 'set_pin', 'pin': PIN, 'value': level, **mark})


def test_the_release_waits_for_the_guest_to_see_the_press(start, tmp_path):
    w = start(tmp_path)
    put(w, 0, button=1)
    put(w, 1, button=0)
    w.sync()
    assert set_pins(w, PIN) == [0]
    guest_looks(w, 1000)
    assert set_pins(w, PIN) == [0, 1]


def test_a_signal_with_no_mark_never_waits(start, tmp_path):
    w = start(tmp_path)
    levels = [i % 2 for i in range(200)]
    for level in levels:
        put(w, level)
    w.sync()
    assert set_pins(w, PIN) == levels


def test_a_signal_with_no_mark_beats_what_waits(start, tmp_path):
    w = start(tmp_path)
    put(w, 0, button=1)
    put(w, 1, button=0)
    put(w, 1)  # the tab says again where it all ends: the press goes on
    w.sync()
    assert set_pins(w, PIN) == [0]
    put(w, 0)
    w.sync()
    guest_looks(w, 1000)
    assert set_pins(w, PIN) == [0, 0]


def test_the_release_comes_to_a_guest_that_stopped_reading(start):
    w = start()
    put(w, 0, button=1)
    put(w, 1, button=0)
    deadline = time.monotonic() + 10
    while set_pins(w, PIN) != [0, 1] and time.monotonic() < deadline:
        time.sleep(0.05)
    assert set_pins(w, PIN) == [0, 1]


def test_the_release_does_not_wait_for_a_guest_that_reads_now_and_then(start, tmp_path):
    w = start(tmp_path, every_ms=2000)
    put(w, 0, button=1)
    put(w, 1, button=0)
    deadline = time.monotonic() + 10
    while set_pins(w, PIN) != [0, 1] and time.monotonic() < deadline:
        time.sleep(0.05)
    assert set_pins(w, PIN) == [0, 1]


def test_a_pin_the_guest_takes_as_an_output_drops_what_waits(start):
    w = start()
    put(w, 0, button=1)
    put(w, 1, button=0)
    w.sync()
    drive(w, PIN, 1)
    levels = set_pins(w, PIN)
    time.sleep(0.8)
    guest_looks(w, 1000)
    assert set_pins(w, PIN) == levels
