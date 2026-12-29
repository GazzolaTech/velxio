"""
test_esp32_worker_pull_seed.py: an input whose internal pull the guest just
turned on reads that pull at once in the ESP32 worker (app/services/
esp32_worker.py + PadModel.mcu_pulls).

The worker told the tab of the pull from a 100 ms poll and waited for the tab
to send a level. Until then the input register kept the 0 it has out of reset,
and a button on INPUT_PULLUP read as pressed for the first tens of ms of a
sketch, in one start out of three.

The worker runs on the repro suite's rig; the test writes the guest's pull
registers, which no callback reports, and then reads the pins as the guest
does. The rig's poll thread stays idle without an LEDC duty, so what is seen
here is the read's doing, but for the one case that wakes the poll.
"""
from __future__ import annotations

import pytest

pytest.importorskip('wasmtime', reason='the rig module needs wasmtime')

from .test_board_buses_repro_worker import worker  # noqa: E402,F401
from .test_board_buses_worker_pads import drive, pulls, release, set_pins  # noqa: E402

BTN, FREE, RTC_BTN = 18, 19, 4
UP, DOWN = 1 << 8, 1 << 7          # IO_MUX FUN_WPU, FUN_WPD
RTC_GPIO4, RTC_UP = 0x94, 1 << 27  # TOUCH_PAD0, RUE


def pull(w, gpio: int, bits: int) -> None:
    w.guest('iomux', gpio=gpio, value=bits)


def read(w) -> None:
    """One digitalRead()."""
    w.guest('dir', slot=-1, value=-1)


def tell(w, gpio: int, level: int, **kw) -> None:
    w.send({'cmd': 'set_pin', 'pin': gpio, 'value': level, **kw})
    w.sync()


def test_the_first_read_after_input_pullup_is_high(worker):  # noqa: F811
    w = worker()
    pull(w, BTN, UP)
    assert set_pins(w, BTN) == [], 'nothing reports the register'
    read(w)
    assert set_pins(w, BTN) == [1]
    read(w)
    assert set_pins(w, BTN) == [1], 'once: the tab has the pad from here'
    assert set_pins(w, FREE) == [], 'a pad with no pull is left alone'


def test_a_pull_in_the_rtc_registers_counts(worker):  # noqa: F811
    """GPIO4 and the other RTC pads have their pull there, not in IO_MUX."""
    w = worker()
    w.guest('rtcio', reg=RTC_GPIO4, value=RTC_UP)
    read(w)
    assert set_pins(w, RTC_BTN) == [1]


def test_a_button_the_tab_said_is_held_stays_low(worker):  # noqa: F811
    w = worker()
    tell(w, BTN, 0)
    pull(w, BTN, UP)
    read(w)
    assert set_pins(w, BTN) == [0]


def test_a_pull_turned_on_again_leaves_a_pressed_button_low(worker):  # noqa: F811
    w = worker()
    pull(w, BTN, UP)
    read(w)
    tell(w, BTN, 1)
    tell(w, BTN, 0, button=1)
    pull(w, BTN, 0)
    read(w)
    pull(w, BTN, UP)
    read(w)
    assert set_pins(w, BTN) == [1, 1, 0]


def test_a_pull_down_after_a_pull_up(worker):  # noqa: F811
    """The HIGH the tab sent was the pull's own, and goes with it."""
    w = worker()
    pull(w, BTN, UP)
    read(w)
    tell(w, BTN, 1)
    pull(w, BTN, DOWN)
    read(w)
    assert set_pins(w, BTN) == [1, 1, 0]


def test_a_pad_back_from_output_reads_its_pull(worker):  # noqa: F811
    """pinMode sets the direction before the pull, so not at the direction."""
    w = worker()
    pull(w, BTN, UP)
    read(w)
    drive(w, BTN, 0)
    read(w)
    assert set_pins(w, BTN) == [1], 'the guest drives it'
    release(w, BTN)
    assert set_pins(w, BTN) == [1]
    read(w)
    assert set_pins(w, BTN) == [1, 1]


def test_a_module_pull_beats_the_internal_one(worker):  # noqa: F811
    w = worker(bus_map={'pulls': pulls(p18='down')})
    pull(w, BTN, UP)
    read(w)
    assert set_pins(w, BTN) == [0]


@pytest.mark.parametrize('sensor, pin', [
    ({'sensor_type': 'dht22', 'pin': BTN}, BTN),
    ({'sensor_type': 'hc-sr04', 'pin': BTN, 'echo_pin': FREE}, FREE),
    ({'sensor_type': 'matrix-keypad', 'pin': 13, 'rows': [13, 12], 'cols': [BTN, FREE],
      'pressed': []}, BTN),
])
def test_a_pad_a_part_of_the_worker_owns_is_left_to_it(worker, sensor, pin):  # noqa: F811
    w = worker(sensors=[sensor])
    before = set_pins(w, pin)
    pull(w, pin, DOWN)
    read(w)
    assert set_pins(w, pin) == before


def test_the_poll_does_it_for_a_guest_that_reads_no_pin(worker, monkeypatch):  # noqa: F811
    """And the tab still hears of the pull, after the pad has its level."""
    monkeypatch.setenv('BB_FAKE_BQL', '1')
    w = worker()
    pull(w, BTN, UP)
    w.guest('ledc', channel=0, duty=0)  # the poll waits for the LEDC table
    assert w.wait_for(lambda: w.events('gpio_pull'))
    assert [(e['pin'], e['pull']) for e in w.events('gpio_pull')] == [(BTN, 1)]
    assert set_pins(w, BTN) == [1]
