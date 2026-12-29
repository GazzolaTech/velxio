"""Membrane keypad for every guest emulated outside the browser: the circuit,
not a scan.

Used by the ESP32 worker, the STM32 worker and the Raspberry Pi GPIO bridge.
Nothing in here knows which of them is calling: a board reports what its
firmware does to a wire (output enable, output latch) and applies the levels
that come back.

A keypad is a grid of switches; a held key shorts one ROW wire to one COLUMN
wire. The model this replaces waited for the firmware to drive a ROW and then
pulled the matching COLUMN, which is the scan hand-written sketches often do
and the opposite of the Keypad library's (rows INPUT_PULLUP, each COLUMN driven
LOW in turn, rows read back). On that library no key was ever seen
(issue #327).

The rules are the browser model's (`frontend/src/simulation/line/models/
matrix-keypad.ts`); a change to one belongs in both:

1. Held keys join wires into groups (ghosting included).
2. A group is LOW when the firmware drives any of its wires low, else HIGH
   when it drives one high, else undriven.
3. Every wire of a driven group that the firmware has released (an input) is
   set to the group's level. Every other wire goes back to its idle level.

What the firmware drives is tracked from two events every one of those hosts
delivers: the output latch (a write) and the output enable (a pinMode). A wire
is driven while its enable is set, at the latch level. That pair is exact for
both scan idioms: a sketch that toggles only pinMode() with the latch left LOW
is seen through the enable, and the Keypad library's write LOW / write HIGH /
pinMode(INPUT) through both. The latch starts at 0, the reset value on every
host here.

None of these hosts has a notion of a host-released pad: they set the level the
firmware reads on an input, and an output ignores it. So "released" here means
the idle level, which is what the pad's pull gives (a pull-down reads 0,
anything else 1: every keypad circuit idles on pull-ups).

Held states can go through a queue (HeldStates, which a push button on a pin
of its own shares: ButtonPin). A loaded host pauses the guest, or delivers two
canvas events back to back, and a press or a release then lasts less in the
guest than its debounce needs: the key is never seen.
So a state gives way to the next one only once the guest has LOOKED at it for
OBSERVE_US, counted between the GPIO reads it makes while it scans, with each
interval capped, so that a pause does not count. A guest that does not read its
pins (a sketch on interrupts, a deep sleep) is given a ceiling in host time
instead.

Pure: no QEMU, no threads, no clock of its own. The worker applies the
(gpio, level) pairs the methods return, and serialises the calls.
"""
from __future__ import annotations

from collections import deque
from typing import Callable, Iterable

# Guest time a state must have been looked at, and the most one interval
# between two looks counts for. Their ratio asks for three looks: one pause is
# never enough. By the period of the scan, a state lasts 80 ms at 10 ms (eight
# intervals; five with a pause among them, and the scans after the pause still
# span a 30 ms debounce), 100 ms at 50 ms and 200 ms at 100 ms (two intervals): a key and
# its release take no longer than the default 400 ms from one key to the next.
OBSERVE_US = 80_000
READ_GAP_MAX_US = 40_000
# Reads closer than this are one look: the wires of a single scan.
READ_GAP_MIN_US = 5_000
# When a state gives way unseen. A guest known to poll is paused, so wait for
# it: this many steps of the caller's timer. Steps and not elapsed time, or a
# freeze of this whole process would use the wait up with the guest frozen too.
STEP_S = 0.05
UNSEEN_STEPS = 10
# One that does not poll gets host time since the state came in, below the
# default gap between two keys (150 ms) so that it is never made to lag.
UNSEEN_MAX_S = 0.1
# States that may wait. One more pushes the oldest in, unseen: none is dropped,
# and a sketch slower than the keys lags by this many states at most.
QUEUE_MAX = 8
# ReadPace: reads no further apart than this are one stretch of polling, ...
POLL_GAP_MAX_US = 200_000
# ... this much of it makes a guest that polls, ...
POLLS_US = 150_000
# ... it is remembered up to here, four long gaps' worth, ...
POLLED_MAX_US = 4_000_000
# ... and is over once the last read is this old, in host time.
POLL_STALE_S = 2.0
# A guest is new, neither polling nor not, until this many silences this long:
# one can be the end of a setup() that read a pin, two are bursts.
SILENCE_US = 500_000
NEW_SILENCES = 2


def wire_list(value) -> list[int]:
    """One entry per row or column, -1 where nothing is wired."""
    out: list[int] = []
    for v in value or []:
        try:
            n = int(v)
        except (TypeError, ValueError):
            n = -1
        out.append(n if n >= 0 else -1)
    return out


def held_keys(value) -> set[tuple[int, int]]:
    """Held keys as (row_index, column_index); malformed entries are dropped."""
    out: set[tuple[int, int]] = set()
    for k in value or []:
        try:
            r, c = int(k[0]), int(k[1])
        except (TypeError, ValueError, IndexError):
            continue
        if r >= 0 and c >= 0:
            out.add((r, c))
    return out


class HeldStates:
    """What a person holds down, given to the guest one state at a time: the
    queue the module's header describes. A subclass says what a state is, what
    levels it puts on the pins (_settle) and when nothing is down (_at_rest)."""

    # Whether a GPIO read made now can see `held`.
    scanning = True

    def __init__(self, held) -> None:
        self.held = held
        # States waiting for `held` to be seen, oldest first.
        self._queue: deque = deque()
        self._seen_us = 0.0
        self._last_read_us: float | None = None
        self._since_s = float('-inf')  # host time `held` came into force
        self._steps = 0                # timer steps spent waiting on it
        self._was_read = False         # by a scan, ever
        # The guest was last known to poll; None: not known yet.
        self._polled: bool | None = None

    def _at_rest(self) -> bool:
        raise NotImplementedError

    def _settle(self) -> list[tuple[int, int]]:
        raise NotImplementedError

    def _gave_up(self) -> None:
        """`held` gives way unseen."""
        self._polled = False

    @property
    def last(self):
        """The state that holds once nothing waits."""
        return self._queue[-1] if self._queue else self.held

    def queue_state(self, state, now_s: float) -> list[tuple[int, int]]:
        """In force once the guest has seen the states before it: now, when it
        already has. `now_s` is host time."""
        if state == self.last:
            return []
        self._queue.append(state)
        if len(self._queue) > QUEUE_MAX:
            return self._enter(self._queue.popleft(), now_s)
        return self._advance(now_s)

    def drop_waiting(self) -> None:
        self._queue.clear()

    # ── what lets the next state in ────────────────────────────────────────

    @property
    def unseen(self) -> bool:
        """The guest has not looked at `held` for long enough: on_read counts."""
        return self._seen_us < OBSERVE_US

    @property
    def _worth_waiting(self) -> bool:
        """The long wait, not UNSEEN_MAX_S. A guest not known yet, typed at as
        it starts, gets it as well (one that does not poll uses it up, once),
        unless its lines are set up and it reads nothing: it is on interrupts."""
        if self._polled is None:
            return self._was_read or not self.scanning
        return self._polled

    def on_read(self, guest_us: float, now_s: float) -> list[tuple[int, int]]:
        """The guest is reading its GPIO inputs, at `guest_us` on its clock."""
        if not self.scanning:
            return []
        self._was_read = True
        if self._last_read_us is not None:
            gap = guest_us - self._last_read_us
            if 0 <= gap < READ_GAP_MIN_US:
                return []
            self._seen_us += min(max(gap, 0), READ_GAP_MAX_US)
        self._last_read_us = guest_us
        if self.unseen:
            return []
        if self._at_rest():
            # Reading with nothing down: it polls. One that reads only while a
            # key is down was woken by it, and sleeps through the release.
            self._polled = True
        if not self._queue:
            return []
        changes = self._enter(self._queue.popleft(), now_s)
        self._last_read_us = guest_us  # this very read returns the new state
        return changes

    def due_in(self, now_s: float) -> float | None:
        """Host seconds until the next tick() is due; None: no state waits."""
        if not self._queue:
            return None
        if self._worth_waiting:
            return STEP_S
        return max(0.0, self._since_s + UNSEEN_MAX_S - now_s)

    def tick(self, now_s: float) -> list[tuple[int, int]]:
        """One step of the timer due_in() asked for."""
        self._steps += 1
        return self._advance(now_s)

    def _advance(self, now_s: float) -> list[tuple[int, int]]:
        """Let the next state in if `held` was seen, or was given its wait."""
        if not self._queue:
            return []
        # What was there from the start keeps no one waiting, and proves nothing.
        if self.unseen and self._since_s > float('-inf'):
            if (self._steps < UNSEEN_STEPS if self._worth_waiting
                    else now_s - self._since_s < UNSEEN_MAX_S):
                return []
            self._gave_up()
        return self._enter(self._queue.popleft(), now_s)

    def _enter(self, held, now_s: float) -> list[tuple[int, int]]:
        self.held = held
        self._seen_us = 0.0
        self._last_read_us = None
        self._since_s = now_s
        self._steps = 0
        return self._settle()


class ReadPace:
    """Whether the guest polls its GPIO inputs, by how close its reads come.

    QEMU does not say which pin was read, so a sketch with its button on an
    interrupt and a DHT22 read every 2 s looks like one that reads the button.
    What differs is the time spent reading: a burst leaves some milliseconds, a
    loop all of it. A long gap halves what was gathered and does not clear it:
    between frequent reads it is a pause of the host, not the end of the loop.
    """

    def __init__(self) -> None:
        self.last_s = float('-inf')  # host time of the last look
        self._last_us = 0.0
        self._polled_us = 0.0
        self._silent = True          # no read since a state gave way unseen
        self._new = NEW_SILENCES     # silences left before it is not; 0: known

    def look(self, guest_us: float, now_s: float, at_rest: bool) -> None:
        """A read, some milliseconds after the last one told. One made with a
        button down proves nothing: the press may have woken the sketch."""
        gap = guest_us - self._last_us
        if at_rest and self.was_read:
            if gap > POLL_GAP_MAX_US:
                self._polled_us /= 2
                if gap > SILENCE_US and self._new:
                    self._new -= 1
            else:
                self._polled_us = min(self._polled_us + max(gap, 0), POLLED_MAX_US)
        self._last_us = guest_us
        self.last_s = now_s
        self._silent = False

    @property
    def was_read(self) -> bool:
        return self.last_s > float('-inf')

    def gave_up(self) -> None:
        self._silent = True
        if self.was_read:  # else it may be in its setup() still
            self._new = 0

    def polls(self, now_s: float) -> bool | None:
        """None: not known yet."""
        if (not self._silent and self._polled_us >= POLLS_US
                and now_s - self.last_s < POLL_STALE_S):
            return True
        return None if self._new else False


class ButtonPin(HeldStates):
    """One input pin as the buttons on it put it: a state is the pin's level.
    Any GPIO read counts as a look at it, and `pace`, which all the pins share,
    says as a level comes in whether the guest is one to wait for.
    """

    def __init__(self, gpio: int, level: int, pace: ReadPace) -> None:
        super().__init__(level)
        self.gpio = gpio
        self.rest = level
        self._pace = pace
        self._seen_us = OBSERVE_US  # nothing to wait for before the first press

    @property
    def down(self) -> bool:
        return self.held != self.rest

    def press(self, level: int, down: bool, now_s: float) -> list[tuple[int, int]]:
        """A person put the pin at `level`; `down`: with a button held."""
        self.rest = 1 - level if down else level
        return self.queue_state(level, now_s)

    def override(self, level: int) -> bool:
        """Something else puts the pin at `level`, now. False: that is where
        the states that wait end already, and they go on."""
        if level == self.last:
            return not self._queue
        self._queue.clear()
        self.held = self.rest = level
        self._seen_us = OBSERVE_US
        return True

    def _at_rest(self) -> bool:
        return False  # a few reads at rest do not make it poll: `pace` tells

    def _gave_up(self) -> None:
        self._pace.gave_up()

    def _enter(self, held, now_s: float) -> list[tuple[int, int]]:
        # Settled here and not later: a pause from now on changes nothing.
        # (Not known yet, on_read still tells the first read from none at all.)
        self._polled = self._pace.polls(now_s)
        self._was_read = self._pace.was_read
        return super()._enter(held, now_s)

    def _settle(self) -> list[tuple[int, int]]:
        return [(self.gpio, self.held)]


class MatrixKeypad(HeldStates):
    def __init__(self, rows: Iterable, cols: Iterable,
                 pull_of: Callable[[int], int] = lambda _gpio: 1) -> None:
        self.rows = wire_list(rows)
        self.cols = wire_list(cols)
        self.wires: list[int] = list(dict.fromkeys(
            p for p in self.rows + self.cols if p >= 0))
        super().__init__(set())
        self._pull_of = pull_of
        self._enable: dict[int, int] = {}
        self._latch: dict[int, int] = {}
        # Last level set on each wire's input; None = never set.
        self._applied: dict[int, int | None] = {p: None for p in self.wires}
        # A key can show on some input: a wire is driven to the level another
        # does not idle at. A read at any other time sees no key, held or not
        # (it is some button's, or the scan has its lines parked).
        self.scanning = False

    # ── firmware events ────────────────────────────────────────────────────

    def on_latch(self, gpio: int, level: int) -> list[tuple[int, int]]:
        if gpio not in self._applied:
            return []
        self._latch[gpio] = 1 if level else 0
        return self._settle()

    def on_enable(self, gpio: int, enabled: int) -> list[tuple[int, int]]:
        if gpio not in self._applied:
            return []
        was = self._enable.get(gpio, 0)
        self._enable[gpio] = 1 if enabled else 0
        if was and not enabled:
            # The firmware just let go of this wire. Forget what WE last set on
            # it: while it was an output, the host's stored input value was not
            # what the guest read, and on some of them it was overwritten by
            # the guest's own output latch (the F1 STM32 map returns the raw
            # IDR, which stm32_gpio_update_outputs writes while the pin drives).
            # Without this, a wire released back to a level the model already
            # believes it set would never be re-asserted, and the guest would
            # read whatever it last drove instead of the matrix.
            self._applied[gpio] = None
        return self._settle()

    # ── canvas events ──────────────────────────────────────────────────────

    def set_held(self, keys) -> list[tuple[int, int]]:
        """In force now, whatever was waiting."""
        self._queue.clear()
        return self._enter(held_keys(keys), float('-inf'))

    def queue_held(self, keys, now_s: float) -> list[tuple[int, int]]:
        """In force once the guest has seen the states before it."""
        return self.queue_state(held_keys(keys), now_s)

    def _at_rest(self) -> bool:
        return not self.held

    def idle_levels(self) -> list[tuple[int, int]]:
        """Every wire at its idle level, for install and a guest reset."""
        self._enable.clear()
        self._latch.clear()
        out = []
        for p in self.wires:
            lvl = self._idle(p)
            self._applied[p] = lvl
            out.append((p, lvl))
        return out

    # ── the circuit ────────────────────────────────────────────────────────

    def drive_of(self, gpio: int) -> int | None:
        """0 or 1 while the firmware drives the wire, None while it is an input."""
        if not self._enable.get(gpio, 0):
            return None
        return self._latch.get(gpio, 0)

    def solve(self) -> dict[int, int | None]:
        """Wire -> level it must read (0/1), or None when it is left alone."""
        parent = {p: p for p in self.wires}

        def find(p: int) -> int:
            root = p
            while parent[root] != root:
                root = parent[root]
            parent[p] = root
            return root

        for r, c in self.held:
            a = self.rows[r] if r < len(self.rows) else -1
            b = self.cols[c] if c < len(self.cols) else -1
            if a < 0 or b < 0:
                continue
            parent[find(a)] = find(b)

        group: dict[int, int] = {}
        for p in self.wires:
            d = self.drive_of(p)
            if d is None:
                continue
            root = find(p)
            if d == 0 or root not in group:
                group[root] = d

        return {p: (group.get(find(p)) if self.drive_of(p) is None else None)
                for p in self.wires}

    def _idle(self, gpio: int) -> int:
        return 0 if self._pull_of(gpio) == 2 else 1

    def _settle(self) -> list[tuple[int, int]]:
        driven = {self.drive_of(p) for p in self.wires}
        self.scanning = any(self.drive_of(p) is None and 1 - self._idle(p) in driven
                            for p in self.wires)
        changes = []
        for p, target in self.solve().items():
            if target is None:
                if self.drive_of(p) is not None:
                    # The firmware drives it: its input level is not read, and
                    # the next release must start from a known idle level.
                    continue
                target = self._idle(p)
            if self._applied[p] != target:
                self._applied[p] = target
                changes.append((p, target))
        return changes
