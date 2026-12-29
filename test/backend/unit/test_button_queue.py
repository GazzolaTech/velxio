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
from app.services.matrix_keypad import OBSERVE_US, UNSEEN_STEPS, ButtonPin

PIN = 4


# ── the state of one pin ─────────────────────────────────────────────────────

def count_presses(taps, pauses, until_ms: int, queued: bool = True) -> int:
    """Taps [(down_ms, up_ms)] on an active-LOW button, read every 10 ms by a
    sketch with a 30 ms debounce that does not run during `pauses`."""
    btn = ButtonPin(PIN, 1, polled=True)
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
        for _, level in btn.on_read(ms * 1000, ms / 1000):
            pass
        if level != raw:
            raw, raw_since = level, ms
        elif ms - raw_since >= 30 and raw != stable:
            stable = raw
            presses += stable == 0
    return presses


TAPS = [(200 + 400 * i, 450 + 400 * i) for i in range(5)]
# The guest stops before each release and wakes 10 ms before the next press.
PAUSES = [(440 + 400 * i, 590 + 400 * i) for i in range(5)]


def test_setup_the_level_applied_at_once_loses_presses():
    assert count_presses(TAPS, PAUSES, 2800, queued=False) == 1
    assert count_presses([(200, 250)], [(190, 500)], 1200, queued=False) == 0


def test_a_pause_loses_no_press():
    assert count_presses(TAPS, PAUSES, 2800) == 5
    assert count_presses([(200, 250)], [(190, 500)], 1200) == 1


def look(btn: ButtonPin) -> None:
    for us in range(0, OBSERVE_US + 1, 10_000):
        btn.on_read(us, 10.0)


def test_a_level_already_seen_gives_way_at_once():
    btn = ButtonPin(PIN, 1, polled=True)
    assert btn.press(0, True, 10.0) == [(PIN, 0)]
    look(btn)
    assert btn.press(1, False, 10.0) == [(PIN, 1)]


def test_an_active_high_button_waits_the_same():
    btn = ButtonPin(PIN, 0, polled=True)
    assert btn.press(1, True, 10.0) == [(PIN, 1)]
    assert btn.press(0, False, 10.0) == []
    look(btn)
    assert btn.held == 0


def test_a_guest_that_reads_nothing_gets_the_level_at_the_ceiling():
    btn = ButtonPin(PIN, 1, polled=True)
    btn.press(0, True, 10.0)
    btn.press(1, False, 10.0)
    for _ in range(UNSEEN_STEPS - 1):
        assert btn.tick(10.5) == []
    assert btn.tick(10.5) == [(PIN, 1)]
    # Known not to poll from here: presses at a person's pace do not wait.
    assert btn.press(0, True, 10.7) == [(PIN, 0)]
    assert btn.press(1, False, 10.95) == [(PIN, 1)]


def test_a_sketch_that_reads_only_while_it_is_down_does_not_poll():
    btn = ButtonPin(PIN, 1, polled=False)
    btn.press(0, True, 1.0)
    look(btn)
    btn.press(1, False, 1.25)
    assert btn.press(0, True, 1.4) == [(PIN, 0)]


def test_another_signal_goes_ahead_of_what_waits_and_the_last_level_holds():
    btn = ButtonPin(PIN, 1, polled=True)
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
    """A guest that has read its pins. With `tmp_path` no wait ever runs out."""
    monkeypatch.setenv('BB_FAKE_GUEST_CLOCK', '1')
    monkeypatch.setenv('BB_FAKE_BQL', '1')

    def make(tmp_path=None):
        kw = {}
        if tmp_path is not None:
            kw['script'] = tmp_path / 'worker_no_ceiling.py'
            kw['script'].write_text(NO_CEILING)
        w = worker(**kw)
        guest_looks(w, 0)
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
