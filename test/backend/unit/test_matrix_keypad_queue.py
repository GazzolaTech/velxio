"""
test_matrix_keypad_queue.py: no key is lost when the host pauses the guest
(app/services/matrix_keypad.py, queue_held / on_read / tick).

A loaded server pauses the ESP32's vCPU for longer than the gap between two
keys. The canvas released and pressed again meanwhile, so the firmware saw the
release for less than its debounce, or not at all, and the second key was lost.
A held state now stays until the guest has looked at it for OBSERVE_US.

The firmware here is the one the loss was measured with: a scan every 10 ms, a
30 ms debounce, and a new key taken only after a stable release. The circuit's
own rules are in backend/tests/test_matrix_keypad.py; the worker's glue is in
test_matrix_keypad_worker.py.
"""
from __future__ import annotations

from app.services.matrix_keypad import (
    OBSERVE_US, QUEUE_MAX, UNSEEN_MAX_POLLED_S, UNSEEN_MAX_S, MatrixKeypad,
)

ROWS = [13, 12, 14, 27]
COLS = [26, 25, 33, 32]
A, B, C = (0, 0), (1, 1), (2, 2)


class Firmware:
    def __init__(self, kp: MatrixKeypad) -> None:
        self.kp = kp
        self.inputs = dict(kp.idle_levels())
        self.typed: list[frozenset] = []
        self._stable: frozenset = frozenset()
        self._raw: frozenset = frozenset()
        self._raw_since = 0

    def apply(self, changes) -> None:
        self.inputs.update(changes)

    def scan(self, ms: int) -> None:
        seen = set()
        for ci, c in enumerate(COLS):
            self.apply(self.kp.on_latch(c, 0))
            self.apply(self.kp.on_enable(c, 1))
            for ri, r in enumerate(ROWS):
                self.apply(self.kp.on_read(ms * 1000, ms / 1000))
                if self.inputs[r] == 0:
                    seen.add((ri, ci))
            self.apply(self.kp.on_enable(c, 0))
        raw = frozenset(seen)
        if raw != self._raw:
            self._raw, self._raw_since = raw, ms
        elif ms - self._raw_since >= 30 and raw != self._stable:
            if not raw or not self._stable:
                if raw:
                    self.typed.append(raw)
                self._stable = raw


def run(events, pauses, until_ms: int, queued: bool = True) -> Firmware:
    """Play canvas events [(ms, keys)] against a guest that does not run
    during `pauses` [(from_ms, to_ms)]."""
    kp = MatrixKeypad(ROWS, COLS)
    fw = Firmware(kp)
    pending = list(events)
    next_scan = 0
    for ms in range(until_ms):
        while pending and pending[0][0] <= ms:
            keys = pending.pop(0)[1]
            fw.apply(kp.queue_held(keys, ms / 1000) if queued else kp.set_held(keys))
        fw.apply(kp.tick(ms / 1000))
        if ms >= next_scan and not any(a <= ms < b for a, b in pauses):
            fw.scan(ms)
            next_scan = ms + 10
    return fw


def taps(keys):
    """250 ms down, 150 ms up, from 200 ms on."""
    out = []
    for i, key in enumerate(keys):
        out += [(200 + 400 * i, [key]), (450 + 400 * i, [])]
    return out


def polled(now_s: float = 10.0) -> MatrixKeypad:
    """A keypad whose released state a polling guest has seen."""
    kp = MatrixKeypad(ROWS, COLS)
    kp.idle_levels()
    look(kp, now_s)
    assert not kp.unseen
    return kp


def look(kp: MatrixKeypad, now_s: float) -> None:
    """The guest reads for just as long as a state needs."""
    for us in range(0, OBSERVE_US + 1, 10_000):
        kp.on_read(us, now_s)


# ── the defect ───────────────────────────────────────────────────────────────

KEYS = [A, A, B, C, C, A]
# The guest stops 10 ms before each release and wakes 10 ms before the next key.
PAUSES = [(440 + 400 * i, 590 + 400 * i) for i in range(len(KEYS))]


def test_setup_the_state_applied_at_once_loses_the_keys():
    assert run(taps(KEYS), PAUSES, 3200, queued=False).typed == [{A}]


def test_a_release_during_a_pause_is_still_seen():
    assert run(taps(KEYS), PAUSES, 3200).typed == [{k} for k in KEYS]


def test_a_whole_tap_during_a_pause_is_still_seen():
    fw = run([(200, [A]), (250, []), (300, [B]), (350, [])], [(190, 400)], 1200)
    assert fw.typed == [{A}, {B}]
    assert fw.kp.held == set()


# ── no cost when the guest keeps up ──────────────────────────────────────────

def test_a_state_already_seen_gives_way_at_once():
    kp = polled()
    kp.queue_held([A], 10.0)
    assert kp.held == {A}
    look(kp, 10.0)
    kp.queue_held([], 10.0)
    assert kp.held == set()
    assert kp.due_in(10.0) is None


def test_a_pause_does_not_count_as_looking():
    kp = polled()
    kp.queue_held([A], 10.0)
    kp.queue_held([], 10.0)
    kp.on_read(0, 10.0)
    kp.on_read(400_000, 10.4)
    assert kp.held == {A}


# ── a guest that does not read ───────────────────────────────────────────────

def test_the_ceiling_lets_the_next_state_in_unseen():
    kp = polled()
    kp.queue_held([A], 10.0)
    kp.queue_held([], 10.1)
    kp.tick(10.0 + UNSEEN_MAX_POLLED_S - 0.01)
    assert kp.held == {A}
    kp.tick(10.0 + UNSEEN_MAX_POLLED_S + 0.01)
    assert kp.held == set()
    # It no longer polls: from here the short ceiling holds.
    kp.queue_held([B], 10.52)
    assert 0 < kp.due_in(10.52) <= UNSEEN_MAX_S


def test_a_sketch_on_interrupts_gets_every_state_when_it_happens():
    kp = MatrixKeypad(ROWS, COLS)
    kp.idle_levels()
    for ms, keys in taps([A, B, C]):
        kp.queue_held(keys, ms / 1000)
        assert kp.held == set(keys)


# ── what waits ───────────────────────────────────────────────────────────────

def test_a_full_queue_drops_nothing_and_ends_on_the_last_state():
    kp = polled()
    states = [[k] if i % 2 == 0 else [] for i, k in enumerate([A, A, B, B, C, C] * 4)]
    entered = []

    def note():
        if not entered or entered[-1] != kp.held:
            entered.append(kp.held)

    for keys in states:
        kp.queue_held(keys, 10.0)
        note()
    assert len(entered) == len(states) - QUEUE_MAX
    now = 10.0
    while kp.due_in(now) is not None:
        now += 1.0
        kp.tick(now)
        note()
    assert entered == [set(k) for k in states]
    assert kp.held == set()


def test_the_same_state_again_does_not_wait():
    kp = polled()
    kp.queue_held([A], 10.0)
    kp.queue_held([A], 10.0)
    assert kp.due_in(10.0) is None
    kp.queue_held([], 10.0)
    kp.queue_held([], 10.0)
    look(kp, 10.0)
    assert kp.held == set()
    assert kp.due_in(10.0) is None


def test_keys_held_together_stay_together():
    kp = polled()
    kp.queue_held([A], 10.0)
    kp.queue_held([A, B], 10.0)
    kp.queue_held([B], 10.0)
    kp.queue_held([], 10.0)
    seen = [kp.held]
    for _ in range(3):
        look(kp, 10.0)
        seen.append(kp.held)
    assert seen == [{A}, {A, B}, {B}, set()]


def test_set_held_drops_what_waits():
    kp = polled()
    kp.queue_held([A], 10.0)
    kp.queue_held([], 10.0)
    kp.queue_held([B], 10.0)
    kp.set_held([])
    assert kp.due_in(10.0) is None
    look(kp, 10.0)
    kp.tick(99.0)
    assert kp.held == set()
