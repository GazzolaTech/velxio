"""
test_matrix_keypad_worker.py: the keypad's queue inside the real ESP32 worker
(app/services/esp32_worker.py), on the repro suite's rig: libqemu replaced at
the ctypes boundary, the test playing the guest. The queue's own rules are in
test_matrix_keypad_queue.py.

The rig's I/O-thread lock excludes nothing, so these cases do not prove the
lock order (see sensor_update in the worker).
"""
from __future__ import annotations

import time

import pytest

pytest.importorskip('wasmtime', reason='the rig module needs wasmtime')

from .test_board_buses_repro_worker import worker  # noqa: E402,F401
from .test_board_buses_worker_pads import drive, set_pins  # noqa: E402

ROW, COL = 13, 26
KEYPAD = {'sensor_type': 'matrix-keypad', 'pin': ROW,
          'rows': [ROW, 12, 14, 27], 'cols': [COL, 25, 33, 32], 'pressed': []}


# The worker, with a ceiling no host is slow enough to reach.
NO_CEILING = """
import app.services.matrix_keypad as matrix_keypad
matrix_keypad.UNSEEN_STEPS = 10 ** 9
from app.services.esp32_worker import main
"""


@pytest.fixture
def start(worker, monkeypatch):  # noqa: F811
    """A guest that drives column 0 low and has polled the released keypad."""
    monkeypatch.setenv('BB_FAKE_GUEST_CLOCK', '1')
    monkeypatch.setenv('BB_FAKE_BQL', '1')

    def make(**kw):
        w = worker(sensors=[KEYPAD], **kw)
        drive(w, COL, 0)
        look(w, 0)
        return w

    return make


@pytest.fixture
def guest(start):
    return start()


def look(w, from_ms: int) -> None:
    """The guest reads its pins every 20 ms, for 100 ms."""
    for ms in range(from_ms, from_ms + 101, 20):
        w.guest('clock', ns=ms * 1_000_000)
        w.guest('dir', slot=-1, value=-1)


def hold(w, *keys) -> None:
    w.send({'cmd': 'sensor_update', 'pin': ROW, 'pressed': [list(k) for k in keys]})
    w.sync()


def test_a_release_waits_for_the_guest_to_see_the_press(start, tmp_path):
    script = tmp_path / 'worker_no_ceiling.py'
    script.write_text(NO_CEILING)
    guest = start(script=script)
    hold(guest, (0, 0))
    assert set_pins(guest, ROW)[-1] == 0, 'the press is in at once'
    hold(guest)
    assert set_pins(guest, ROW)[-1] == 0, 'no read yet: the press stays'
    look(guest, 1000)
    assert set_pins(guest, ROW)[-1] == 1


def test_a_guest_that_stopped_reading_still_gets_the_release(guest):
    hold(guest, (0, 0))
    hold(guest)
    deadline = time.monotonic() + 10
    while set_pins(guest, ROW)[-1] != 1 and time.monotonic() < deadline:
        time.sleep(0.05)
    assert set_pins(guest, ROW)[-1] == 1


def test_a_keypad_removed_leaves_nothing_waiting(guest):
    hold(guest, (0, 0))
    hold(guest)
    hold(guest, (0, 0))
    guest.send({'cmd': 'sensor_detach', 'pin': ROW})
    guest.sync()
    levels = set_pins(guest, ROW)
    assert levels[-1] == 1
    time.sleep(0.8)
    look(guest, 1000)
    assert set_pins(guest, ROW) == levels
