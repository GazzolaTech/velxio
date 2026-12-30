/**
 * latchModel — the mechanics of the motorized latch, as pure functions.
 *
 * Position 0 is open and 100 is locked. A positive voltage on M+ (against M-)
 * locks, a negative one opens. In pulse mode a spring locks the latch whenever
 * the motor does not overcome it, so only the opening polarity moves it away.
 *
 * Between two events the speed is constant: |back-EMF| over the back-EMF at the
 * rated voltage, over the travel time. There is no step to integrate; the
 * caller asks how long until the next event and advances to it.
 */
import { parseValueWithUnits } from '../spice/valueParser';
import type { LatchCircuit } from './latchCircuit';

export type LatchMode = 'two-way' | 'pulse';
export type LatchJam = 'none' | 'heavy' | 'stuck';
/** A limit switch that never closes, or one that stays closed. */
export type LimitFault = 'none' | 'never' | 'always';

export interface LatchParams {
  mode: LatchMode;
  ratedVolts: number;
  ohms: number;
  /** Current of the motor turning free, A. */
  runAmps: number;
  travelMs: number;
  initialPosition: number;
}

export interface LatchState {
  position: number;
  /** Mean voltage on the motor, V(M+) - V(M-). */
  volts: number;
  jam: LatchJam;
  jamAt: number;
  limitOpenFault: LimitFault;
  limitLockedFault: LimitFault;
  /** How long the motor has pushed without moving, ms. */
  blockedMs: number;
}

/** Below this the motor counts as switched off. */
export const POWERED_VOLTS = 0.1;
/**
 * Pushing for less than this is not reported as stalled: every normal travel
 * ends with the motor on its stop until the firmware answers the contact.
 */
export const STALL_AFTER_MS = 200;
/** The contacts close a little before the stops, as on the real part. */
export const OPEN_CLOSES_AT = 4;
export const LOCKED_CLOSES_AT = 96;
/** How far past a threshold a contact that opens is taken to be. */
const RELEASE = 0.01;
/** A jammed latch stops this short of the obstacle, so it can back away. */
const JAM_GAP = 0.01;
const EPS = 1e-6;
/** Share of the force a heavy latch takes out of the rated one. */
const HEAVY_SHARE = 0.5;

const within = (raw: unknown, fallback: number, min: number, max: number): number => {
  const n = parseValueWithUnits(raw, fallback);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
};

export function clampPosition(value: number): number {
  return Math.min(100, Math.max(0, value));
}

/** The project's values, each one usable: no field can put a NaN in the deck. */
export function latchParams(properties: Record<string, unknown>): LatchParams {
  const ratedVolts = within(properties.ratedVoltage, 6, 0.5, 60);
  const ohms = within(properties.resistance, 7.5, 0.1, 100_000);
  const initial = parseValueWithUnits(properties.initialPosition, 0);
  return {
    mode: properties.mode === 'pulse' ? 'pulse' : 'two-way',
    ratedVolts,
    ohms,
    // A motor that takes nearly its stalled current to turn does not turn.
    runAmps: Math.min(within(properties.runCurrentMa, 150, 1, 100_000) / 1000, (0.8 * ratedVolts) / ohms),
    travelMs: within(properties.travelMs, 500, 20, 60_000),
    initialPosition: Number.isFinite(initial) ? clampPosition(initial) : 0,
  };
}

/** The control's value: the panel and the agent send 0, 1 or 2. */
export function parseJam(value: unknown): LatchJam | null {
  if (value === 'none' || value === 0) return 'none';
  if (value === 'heavy' || value === 1) return 'heavy';
  if (value === 'stuck' || value === 2) return 'stuck';
  return null;
}

/** The same for a limit switch's fault. */
export function parseLimitFault(value: unknown): LimitFault | null {
  if (value === 'none' || value === 0) return 'none';
  if (value === 'never' || value === 1) return 'never';
  if (value === 'always' || value === 2) return 'always';
  return null;
}

export function restingState(params: LatchParams): LatchState {
  return {
    position: params.initialPosition,
    volts: 0,
    jam: 'none',
    jamAt: 50,
    limitOpenFault: 'none',
    limitLockedFault: 'none',
    blockedMs: 0,
  };
}

function loadAmps(params: LatchParams, jam: LatchJam): number {
  if (jam !== 'heavy') return params.runAmps;
  return params.runAmps + HEAVY_SHARE * (params.ratedVolts / params.ohms - params.runAmps);
}

/** Where a movement in `dir` ends; the present position when it cannot start. */
function stopIn(state: LatchState, dir: 1 | -1): number {
  if (state.jam === 'stuck') {
    const ahead = (state.jamAt - state.position) * dir;
    if (ahead > JAM_GAP + EPS) return state.jamAt - JAM_GAP * dir;
    if (ahead >= -JAM_GAP / 2) return state.position;
  }
  return dir > 0 ? 100 : 0;
}

const atStop = (state: LatchState, dir: 1 | -1): boolean =>
  (stopIn(state, dir) - state.position) * dir <= EPS;

export interface LatchMotion {
  /** % of the travel per ms, positive locking; 0 when it does not move. */
  velocity: number;
  /** The motor pushes and nothing moves. */
  forcing: boolean;
}

export function motionOf(params: LatchParams, state: LatchState): LatchMotion {
  const volts = Math.abs(state.volts);
  const backEmf = volts - loadAmps(params, state.jam) * params.ohms;
  const nominal = params.runAmps * params.ohms;
  const full = 100 / params.travelMs;
  const turns = backEmf > 0;
  let velocity = 0;
  if (turns) {
    velocity = (Math.sign(state.volts) * full * backEmf) / (params.ratedVolts - nominal);
  } else if (params.mode === 'pulse') {
    velocity = state.jam === 'heavy' ? full * HEAVY_SHARE : full;
  }
  if (velocity !== 0 && atStop(state, velocity > 0 ? 1 : -1)) velocity = 0;
  return { velocity, forcing: velocity === 0 && (turns || volts >= nominal) };
}

/** The positions a movement in `dir` has to be looked at. */
const marksIn = (dir: 1 | -1): number[] =>
  dir > 0
    ? [OPEN_CLOSES_AT + RELEASE, LOCKED_CLOSES_AT]
    : [LOCKED_CLOSES_AT - RELEASE, OPEN_CLOSES_AT];

/** Real time until something changes by itself, or null when nothing will. */
export function msToNextEvent(params: LatchParams, state: LatchState): number | null {
  const { velocity, forcing } = motionOf(params, state);
  if (velocity === 0) {
    return forcing && state.blockedMs < STALL_AFTER_MS ? STALL_AFTER_MS - state.blockedMs : null;
  }
  const dir = velocity > 0 ? 1 : -1;
  const ahead = [...marksIn(dir), stopIn(state, dir)]
    .map((mark) => (mark - state.position) * dir)
    .filter((distance) => distance > EPS);
  return ahead.length > 0 ? Math.min(...ahead) / Math.abs(velocity) : null;
}

/** The state `ms` later, at the voltage it has. */
export function advance(params: LatchParams, state: LatchState, ms: number): LatchState {
  if (!(ms > 0)) return state;
  const { velocity, forcing } = motionOf(params, state);
  if (velocity === 0) {
    if (!forcing && state.blockedMs === 0) return state;
    return { ...state, blockedMs: forcing ? state.blockedMs + ms : 0 };
  }
  const dir = velocity > 0 ? 1 : -1;
  const stop = stopIn(state, dir);
  const left = ms - (stop - state.position) / velocity;
  if (left >= -EPS) {
    const stopped = { ...state, position: stop, blockedMs: 0 };
    return motionOf(params, stopped).forcing ? { ...stopped, blockedMs: Math.max(0, left) } : stopped;
  }
  const moved = state.position + velocity * ms;
  // A timer that ends on a mark lands on it, not a rounding error beside it.
  const position = marksIn(dir).find((mark) => Math.abs(mark - moved) < EPS) ?? moved;
  return { ...state, position, blockedMs: 0 };
}

export function withVolts(state: LatchState, volts: number): LatchState {
  const reversed = Math.sign(volts) !== Math.sign(state.volts);
  return { ...state, volts, blockedMs: reversed ? 0 : state.blockedMs };
}

/** What a contact is in the circuit: where the bolt puts it, or its fault does. */
const contact = (closed: boolean, fault: LimitFault): boolean =>
  fault === 'none' ? closed : fault === 'always';

export function circuitAt(params: LatchParams, state: LatchState): LatchCircuit {
  return {
    limitOpen: contact(state.position <= OPEN_CLOSES_AT, state.limitOpenFault),
    limitLocked: contact(state.position >= LOCKED_CLOSES_AT, state.limitLockedFault),
    blockOpening: atStop(state, -1),
    blockLocking: atStop(state, 1),
    loadAmps: loadAmps(params, state.jam),
  };
}
