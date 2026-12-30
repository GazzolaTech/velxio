/**
 * latchRuntime — the motorized latches on the canvas while the circuit runs.
 *
 * Each latch keeps its mechanical state (latchModel) here, by component id. The
 * motor's voltage and current come from every solve that is published; the
 * instants that matter (a contact, a stop) are timers, not steps, and the deck
 * is rebuilt only when one of them changes what the motor or a contact is in
 * the circuit. Nothing here goes to the component's `properties`: each write
 * there would rebuild the deck.
 *
 * The clock is the page's. The state outlives a detach, so Stop and Run keep
 * the position; Reset, another project or removing the part do not.
 */
import { createBackgroundClock, type BackgroundClock } from '../../lib/backgroundClock';
import { useElectricalStore } from '../../store/useElectricalStore';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import {
  dispatchSensorUpdate,
  isReplayingProjectValues,
  registerSensorUpdate,
  unregisterSensorUpdate,
} from '../SensorUpdateRegistry';
import { branchKey } from '../spice/branchKey';
import { partCircuitChanged } from '../spice/electricalResolveHook';
import { setLatchCircuit, type LatchCircuit } from './latchCircuit';
import {
  POWERED_VOLTS,
  STALL_AFTER_MS,
  advance,
  circuitAt,
  clampPosition,
  latchParams,
  motionOf,
  msToNextEvent,
  parseJam,
  parseLimitFault,
  restingState,
  withVolts,
  type LatchJam,
  type LatchMode,
  type LatchParams,
  type LatchState,
  type LimitFault,
} from './latchModel';

export type { LatchJam, LatchMode, LimitFault };

export interface LatchView {
  mode: LatchMode;
  /** 0 open .. 100 locked. */
  position: number;
  moving: 'opening' | 'locking' | 'no';
  /** Pushing without moving for STALL_AFTER_MS or more. */
  stalled: boolean;
  /** Mean motor current over the last publish window, without sign. */
  currentMa: number;
  /** Highest current since the motor was last energized. */
  peakMa: number;
  /** The contacts as the circuit sees them, their faults included. */
  limitOpen: boolean;
  limitLocked: boolean;
  limitOpenFault: LimitFault;
  limitLockedFault: LimitFault;
  jam: LatchJam;
  jamAt: number;
  powered: boolean;
}

interface Latch {
  id: string;
  properties: Record<string, unknown>;
  params: LatchParams;
  state: LatchState;
  /** performance.now() that `state` stands for. */
  at: number;
  amps: number;
  peakAmps: number;
  attached: boolean;
  /** A canvas with no board that is stopped: nothing moves. */
  halted: boolean;
  /** What the last deck asked for was told. */
  inDeck: LatchCircuit;
  timer: AbortController | null;
  /** performance.now() the timer ends at. */
  dueAt: number;
  signature: string;
}

const latches = new Map<string, Latch>();
const listeners = new Map<string, Set<() => void>>();
let clock: BackgroundClock | null = null;
let unwatch: (() => void) | null = null;
/** True from a Reset until the end of its task: its replay is the one that counts. */
let resetting = false;
let syncingPanel = false;

const nowMs = (): number => performance.now();

// ── Reading the solve ──────────────────────────────────────────────────────

type Electrical = ReturnType<typeof useElectricalStore.getState>;

/** The motor's mean voltage and current over what was published, and its peak. */
function readMotor(id: string, el: Electrical): { volts: number; amps: number; peak: number } {
  const plus = el.pinNetMap.get(`${id}:M+`);
  const minus = el.pinNetMap.get(`${id}:M-`);
  const key = branchKey(`V_${id}_mot`);
  if (!plus || !minus || !(key in el.branchCurrents)) return { volts: 0, amps: 0, peak: 0 };
  const states = el.window?.states.length ? el.window.states : [{ weight: 1, ...el }];
  let volts = 0;
  let amps = 0;
  let peak = 0;
  for (const s of states) {
    if (!(s.weight > 0)) continue;
    const at = (net: string) => (net === '0' ? 0 : (s.nodeVoltages[net] ?? 0));
    const v = at(plus) - at(minus);
    const i = s.branchCurrents[key] ?? 0;
    if (!Number.isFinite(v) || !Number.isFinite(i)) continue;
    volts += s.weight * v;
    amps += s.weight * i;
    peak = Math.max(peak, Math.abs(i));
  }
  return { volts, amps: Math.abs(amps), peak };
}

// ── One latch ──────────────────────────────────────────────────────────────

function settle(latch: Latch): void {
  const now = nowMs();
  if (latch.attached && !latch.halted) {
    latch.state = advance(latch.params, latch.state, Math.max(0, now - latch.at));
  }
  latch.at = now;
}

function viewOf(latch: Latch): LatchView {
  const running = latch.attached && !latch.halted;
  const state = running
    ? advance(latch.params, latch.state, Math.max(0, nowMs() - latch.at))
    : latch.state;
  const { velocity, forcing } = motionOf(latch.params, state);
  const circuit = circuitAt(latch.params, state);
  return {
    mode: latch.params.mode,
    position: state.position,
    moving: !running || velocity === 0 ? 'no' : velocity > 0 ? 'locking' : 'opening',
    stalled: running && forcing && state.blockedMs >= STALL_AFTER_MS,
    currentMa: latch.amps * 1000,
    peakMa: latch.peakAmps * 1000,
    limitOpen: circuit.limitOpen,
    limitLocked: circuit.limitLocked,
    limitOpenFault: state.limitOpenFault,
    limitLockedFault: state.limitLockedFault,
    jam: state.jam,
    jamAt: state.jamAt,
    powered: Math.abs(state.volts) >= POWERED_VOLTS,
  };
}

function notify(id: string): void {
  for (const cb of [...(listeners.get(id) ?? [])]) cb();
}

/**
 * Whether the deck has to be told. The stop on the side the motor is not
 * pushing to changes nothing in the circuit, and goes along with the next
 * rebuild: leaving an end costs one rebuild, not two.
 */
function deckIsStale(was: LatchCircuit, is: LatchCircuit, volts: number): boolean {
  return (
    was.limitOpen !== is.limitOpen ||
    was.limitLocked !== is.limitLocked ||
    was.loadAmps !== is.loadAmps ||
    (volts <= -POWERED_VOLTS && was.blockOpening !== is.blockOpening) ||
    (volts >= POWERED_VOLTS && was.blockLocking !== is.blockLocking)
  );
}

function disarm(latch: Latch): void {
  latch.timer?.abort();
  latch.timer = null;
}

function arm(latch: Latch): void {
  const ms = latch.attached && !latch.halted ? msToNextEvent(latch.params, latch.state) : null;
  if (ms === null) {
    disarm(latch);
    return;
  }
  const dueAt = latch.at + ms;
  if (latch.timer && Math.abs(dueAt - latch.dueAt) < 1) return;
  disarm(latch);
  const timer = new AbortController();
  latch.timer = timer;
  latch.dueAt = dueAt;
  clock ??= createBackgroundClock();
  clock.sleep(Math.max(1, Math.ceil(ms)), timer.signal).then(
    () => {
      if (latch.timer !== timer) return;
      latch.timer = null;
      settle(latch);
      refresh(latch);
    },
    () => {
      /* rearmed or detached */
    },
  );
}

/** After any change of the state: the deck, the timer and who listens. */
function refresh(latch: Latch): void {
  const circuit = circuitAt(latch.params, latch.state);
  setLatchCircuit(latch.id, circuit);
  const stale = deckIsStale(latch.inDeck, circuit, latch.state.volts);
  if (stale) latch.inDeck = circuit;
  arm(latch);
  const view = viewOf(latch);
  const signature = [
    view.mode, view.moving, view.stalled, view.limitOpen, view.limitLocked,
    view.limitOpenFault, view.limitLockedFault, view.jam, view.jamAt, view.powered, Math.round(view.currentMa / 5),
    view.moving === 'no' ? view.position.toFixed(2) : '',
  ].join('|');
  if (signature !== latch.signature) {
    latch.signature = signature;
    syncPanel(latch, view);
    notify(latch.id);
  }
  if (stale) partCircuitChanged(latch.id);
}

const JAM_CODE: Record<LatchJam, number> = { none: 0, heavy: 1, stuck: 2 };
const FAULT_CODE: Record<LimitFault, number> = { none: 0, never: 1, always: 2 };

/** What the sensor panel shows when it is opened is the latch's own state. */
function syncPanel(latch: Latch, view: LatchView): void {
  if (!latch.attached) return;
  syncingPanel = true;
  try {
    dispatchSensorUpdate(latch.id, {
      position: Math.round(view.position),
      jam: JAM_CODE[view.jam],
      jamAt: view.jamAt,
      limitOpenFault: FAULT_CODE[view.limitOpenFault],
      limitLockedFault: FAULT_CODE[view.limitLockedFault],
    });
  } finally {
    syncingPanel = false;
  }
}

/** Back to the position the project has, with nothing jammed and no fault. */
function restart(latch: Latch): void {
  latch.params = latchParams(latch.properties);
  latch.state = restingState(latch.params);
  latch.at = nowMs();
  latch.amps = 0;
  latch.peakAmps = 0;
  refresh(latch);
}

function drop(latch: Latch): void {
  disarm(latch);
  latch.attached = false;
  latches.delete(latch.id);
  setLatchCircuit(latch.id, null);
  notify(latch.id);
}

function onControl(latch: Latch, values: Record<string, unknown>): void {
  if (syncingPanel) return;
  if (isReplayingProjectValues()) {
    // A Run and a panel that opens replay the project's values too, and the
    // latch stays where it is for those.
    if (resetting) restart(latch);
    return;
  }
  const jam = 'jam' in values ? parseJam(values.jam) : null;
  const jamAt = 'jamAt' in values ? Number(values.jamAt) : NaN;
  const position = 'position' in values ? Number(values.position) : NaN;
  const openFault = parseLimitFault(values.limitOpenFault);
  const lockedFault = parseLimitFault(values.limitLockedFault);
  if (
    jam === null &&
    openFault === null &&
    lockedFault === null &&
    !Number.isFinite(jamAt) &&
    !Number.isFinite(position)
  )
    return;
  settle(latch);
  const next = { ...latch.state };
  if (jam !== null) next.jam = jam;
  if (openFault !== null) next.limitOpenFault = openFault;
  if (lockedFault !== null) next.limitLockedFault = lockedFault;
  if (Number.isFinite(jamAt)) next.jamAt = clampPosition(jamAt);
  // The hand does not win over a motor with voltage on it.
  if (Number.isFinite(position) && Math.abs(next.volts) < POWERED_VOLTS) {
    next.position = clampPosition(position);
  }
  latch.state = next;
  refresh(latch);
}

// ── The stores ─────────────────────────────────────────────────────────────

function onSolve(latch: Latch, el: Electrical): void {
  const { volts, amps, peak } = readMotor(latch.id, el);
  settle(latch);
  latch.halted = el.paused && useSimulatorStore.getState().boards.length === 0;
  const wasPowered = Math.abs(latch.state.volts) >= POWERED_VOLTS;
  const powered = Math.abs(volts) >= POWERED_VOLTS;
  if (powered && !wasPowered) latch.peakAmps = 0;
  if (Math.abs(volts - latch.state.volts) >= 1e-3) latch.state = withVolts(latch.state, volts);
  latch.amps = amps;
  if (powered) latch.peakAmps = Math.max(latch.peakAmps, peak);
  refresh(latch);
}

function watch(): void {
  if (unwatch) return;
  const stopElectrical = useElectricalStore.subscribe((el) => {
    for (const latch of [...latches.values()]) if (latch.attached) onSolve(latch, el);
  });
  const stopStore = useSimulatorStore.subscribe((next, prev) => {
    if (next.sensorResetNonce !== prev.sensorResetNonce) {
      // Reset replays the project's values right after this, in the same task.
      resetting = true;
      queueMicrotask(() => {
        resetting = false;
      });
    }
    const loaded = next.hydrationSeq !== prev.hydrationSeq;
    if (next.components !== prev.components || loaded) {
      const byId = new Map(next.components.map((c) => [c.id, c]));
      for (const latch of [...latches.values()]) {
        const comp = byId.get(latch.id);
        if (comp?.metadataId !== 'motorized-latch') {
          drop(latch);
          continue;
        }
        const edited = comp.properties !== latch.properties;
        latch.properties = comp.properties;
        if (loaded) restart(latch);
        else if (edited) onEdit(latch);
      }
    }
    unwatchWhenEmpty();
  });
  unwatch = () => {
    stopElectrical();
    stopStore();
  };
}

function onEdit(latch: Latch): void {
  settle(latch);
  const before = latch.params;
  latch.params = latchParams(latch.properties);
  if (
    latch.params.initialPosition !== before.initialPosition &&
    Math.abs(latch.state.volts) < POWERED_VOLTS
  ) {
    latch.state = { ...latch.state, position: latch.params.initialPosition };
  }
  refresh(latch);
}

function unwatchWhenEmpty(): void {
  if (latches.size > 0) return;
  unwatch?.();
  unwatch = null;
  clock?.dispose();
  clock = null;
}

// ── What the parts, the canvas and the agent use ───────────────────────────

/** The part's attach: from here on it moves. Returns the detach. */
export function attachLatch(componentId: string): () => void {
  const properties =
    useSimulatorStore.getState().components.find((c) => c.id === componentId)?.properties ?? {};
  let latch = latches.get(componentId);
  if (!latch) {
    const params = latchParams(properties);
    const state = restingState(params);
    latch = {
      id: componentId,
      properties,
      params,
      state,
      at: nowMs(),
      amps: 0,
      peakAmps: 0,
      attached: false,
      halted: false,
      inDeck: circuitAt(params, state),
      timer: null,
      dueAt: 0,
      signature: '',
    };
    latches.set(componentId, latch);
  }
  const mine = latch;
  watch();
  registerSensorUpdate(componentId, (values) => onControl(mine, values));
  mine.at = nowMs();
  mine.attached = true;
  mine.signature = '';
  onSolve(mine, useElectricalStore.getState());
  return () => {
    unregisterSensorUpdate(componentId);
    if (latches.get(componentId) !== mine) return;
    settle(mine);
    disarm(mine);
    mine.attached = false;
    if (![...latches.values()].some((l) => l.attached)) {
      clock?.dispose();
      clock = null;
    }
  };
}

/** The latch as it is at this instant; null when the part is not on the canvas. */
export function getLatchView(componentId: string): LatchView | null {
  const latch = latches.get(componentId);
  return latch ? viewOf(latch) : null;
}

/** Calls `cb` when the latch changes regime or state, not on every frame. */
export function subscribeLatch(componentId: string, cb: () => void): () => void {
  let set = listeners.get(componentId);
  if (!set) listeners.set(componentId, (set = new Set()));
  set.add(cb);
  return () => {
    const live = listeners.get(componentId);
    live?.delete(cb);
    if (live?.size === 0) listeners.delete(componentId);
  };
}
