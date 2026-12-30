/**
 * The mechanics of the motorized latch (simulation/latch/latchModel): how long
 * a travel takes, where the contacts close, what stops it, and that no field of
 * the project puts a number in the deck that is not one.
 */
import { describe, it, expect } from 'vitest';
import {
  STALL_AFTER_MS,
  advance,
  circuitAt,
  latchParams,
  motionOf,
  msToNextEvent,
  restingState,
  withVolts,
  type LatchState,
} from '../simulation/latch/latchModel';

const params = latchParams({});
const at = (patch: Partial<LatchState>): LatchState => ({ ...restingState(params), ...patch });

/** Runs event by event, as the runtime does, for `ms`. */
function run(state: LatchState, ms: number, p = params): { state: LatchState; events: number } {
  let left = ms;
  let events = 0;
  let s = state;
  for (;;) {
    const next = msToNextEvent(p, s);
    if (next === null || next > left) return { state: advance(p, s, left), events };
    s = advance(p, s, next);
    left -= next;
    if (++events > 20) throw new Error('events without end');
  }
}

describe('latch mechanics', () => {
  it('goes from open to locked in the travel time at the rated voltage, and back', () => {
    const locking = at({ volts: 6 });
    expect(advance(params, locking, 250).position).toBeCloseTo(50, 6);
    expect(advance(params, locking, 499).position).toBeLessThan(100);
    const locked = advance(params, locking, 501);
    expect(locked.position).toBe(100);
    expect(motionOf(params, locked)).toEqual({ velocity: 0, forcing: true });
    expect(advance(params, withVolts(locked, -6), 501).position).toBe(0);
  });

  it('is slower on a weak battery and does not start below its running voltage', () => {
    const half = advance(params, at({ volts: 3 }), 250).position;
    expect(half).toBeGreaterThan(10);
    expect(half).toBeLessThan(30);
    expect(advance(params, at({ volts: 1 }), 5000).position).toBe(0);
  });

  it('closes its contacts just before the stops', () => {
    const contacts = (position: number) => {
      const { limitOpen, limitLocked } = circuitAt(params, at({ position }));
      return [limitOpen, limitLocked];
    };
    expect(contacts(0)).toEqual([true, false]);
    expect(contacts(4)).toEqual([true, false]);
    expect(contacts(4.01)).toEqual([false, false]);
    expect(contacts(95.99)).toEqual([false, false]);
    expect(contacts(96)).toEqual([false, true]);
  });

  it('a faulty contact says the same wherever the latch is, and does not stop it', () => {
    const contacts = (position: number, patch: Partial<LatchState>) => {
      const { limitOpen, limitLocked } = circuitAt(params, at({ position, ...patch }));
      return [limitOpen, limitLocked];
    };
    expect(contacts(0, { limitOpenFault: 'never' })).toEqual([false, false]);
    expect(contacts(100, { limitOpenFault: 'always' })).toEqual([true, true]);
    expect(contacts(100, { limitLockedFault: 'never' })).toEqual([false, false]);
    expect(contacts(0, { limitLockedFault: 'always' })).toEqual([true, true]);
    expect(run(at({ volts: 6, limitLockedFault: 'always' }), 2000).state.position).toBe(100);
  });

  it('has four events in a travel that ends forcing: contact, contact, stop, stall', () => {
    const { state, events } = run(at({ volts: 6 }), 2000);
    expect(events).toBe(4);
    expect(state.position).toBe(100);
    expect(state.blockedMs).toBeGreaterThanOrEqual(STALL_AFTER_MS);
  });

  it('stops at the obstacle and can back away from it', () => {
    const { state } = run(at({ volts: 6, jam: 'stuck', jamAt: 50 }), 1000);
    expect(Math.abs(state.position - 50)).toBeLessThan(0.1);
    expect(state.blockedMs).toBeGreaterThanOrEqual(STALL_AFTER_MS);
    expect(run(withVolts(state, 6), 1000).state.position).toBe(state.position);
    expect(run(withVolts(state, -6), 1000).state.position).toBe(0);
    expect(run(at({ position: 100, volts: -6, jam: 'stuck' }), 1000).state.position).toBeCloseTo(50, 1);
  });

  it('is slower and takes more current when heavy', () => {
    const heavy = at({ volts: 6, jam: 'heavy' });
    expect(advance(params, heavy, 250).position).toBeCloseTo(25, 6);
    expect(circuitAt(params, heavy).loadAmps).toBeGreaterThan(params.runAmps * 2);
  });

  it('in pulse mode the motor opens and the spring locks', () => {
    const pulse = latchParams({ mode: 'pulse' });
    const open = run(at({ position: 100, volts: -6 }), 1000, pulse).state;
    expect(open.position).toBe(0);
    expect(run(withVolts(open, 0), 1000, pulse).state.position).toBe(100);
    // Two-way stays where it is left.
    expect(run(withVolts(open, 0), 1000).state.position).toBe(0);
  });

  it('makes every field a usable number', () => {
    for (const bad of [NaN, 0, -5, 'abc', null, '', Infinity]) {
      const p = latchParams({
        ratedVoltage: bad, resistance: bad, runCurrentMa: bad, travelMs: bad, initialPosition: bad,
      });
      for (const v of [p.ratedVolts, p.ohms, p.runAmps, p.travelMs]) {
        expect(Number.isFinite(v) && v > 0, `${String(bad)} gave ${v}`).toBe(true);
      }
      expect(p.initialPosition).toBe(0);
    }
    // It always has force left over at its rated voltage.
    const p = latchParams({ runCurrentMa: 5000 });
    expect(p.runAmps * p.ohms).toBeLessThan(p.ratedVolts);
  });
});
