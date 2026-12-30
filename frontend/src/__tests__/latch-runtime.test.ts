// @vitest-environment jsdom
/**
 * The motorized latch over time (simulation/latch/latchRuntime), with the
 * circuit's solves handed in: it moves by what is published, asks for few new
 * decks, keeps its position over Stop and Run, goes back on Reset, and leaves
 * no timer behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachLatch, getLatchView, subscribeLatch } from '../simulation/latch/latchRuntime';
import { latchCircuitOf } from '../simulation/latch/latchCircuit';
import { dispatchSensorUpdate, replayProjectSensorValues } from '../simulation/SensorUpdateRegistry';
import { setElectricalResolveHook } from '../simulation/spice/electricalResolveHook';
import { useElectricalStore } from '../store/useElectricalStore';
import { useSimulatorStore } from '../store/useSimulatorStore';

const ID = 'latch-1';
let rebuilds = 0;
let detach: () => void = () => {};

const view = () => getLatchView(ID)!;

/** A solve is published with `volts` on the motor. */
function publish(volts: number, amps = volts / 40): void {
  useElectricalStore.setState({
    pinNetMap: new Map([[`${ID}:M+`, 'n0'], [`${ID}:M-`, '0']]),
    nodeVoltages: { n0: volts },
    branchCurrents: { [`v_${ID}_mot`]: amps },
    window: undefined,
  });
}

function place(properties: Record<string, unknown> = {}): void {
  useSimulatorStore.setState({
    boards: [{ id: 'b', boardKind: 'esp32' }] as never,
    components: [{ id: ID, metadataId: 'motorized-latch', x: 0, y: 0, properties }],
    wires: [],
  });
}

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'],
  });
  rebuilds = 0;
  setElectricalResolveHook(() => {
    rebuilds++;
  });
  useElectricalStore.getState().reset();
  useElectricalStore.setState({ paused: false });
  place();
  detach = attachLatch(ID);
  rebuilds = 0;
});

afterEach(() => {
  detach();
  useSimulatorStore.setState({ components: [], boards: [] });
  setElectricalResolveHook(null);
  vi.useRealTimers();
});

describe('latch runtime', () => {
  it('travels in the time it has, with at most four decks', async () => {
    publish(6);
    expect(view().moving).toBe('locking');
    await pass(250);
    expect(view().position).toBeGreaterThan(48);
    expect(view().position).toBeLessThan(52);
    expect(view().limitOpen).toBe(false);
    await pass(260);
    expect(view()).toMatchObject({ position: 100, moving: 'no', limitLocked: true, stalled: false });
    expect(latchCircuitOf(ID)).toMatchObject({ blockLocking: true, limitLocked: true });
    await pass(250);
    expect(view().stalled).toBe(true);
    expect(rebuilds).toBeGreaterThan(0);
    expect(rebuilds).toBeLessThanOrEqual(4);
  });

  it('stands still with no voltage, and leaves no timer', async () => {
    publish(6);
    await pass(200);
    publish(0);
    const { position } = view();
    await pass(1000);
    expect(view().position).toBe(position);
    expect(view().powered).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('takes the mean of the window: a 50 % duty is slower', async () => {
    useElectricalStore.setState({
      pinNetMap: new Map([[`${ID}:M+`, 'n0'], [`${ID}:M-`, '0']]),
      nodeVoltages: { n0: 6 },
      branchCurrents: { [`v_${ID}_mot`]: 0.15 },
      window: {
        ms: 33,
        states: [6, 0].map((v) => ({
          weight: 0.5, ms: 16, levels: {}, nodeVoltages: { n0: v }, branchCurrents: { [`v_${ID}_mot`]: v / 40 },
        })),
      },
    });
    await pass(250);
    expect(view().position).toBeGreaterThan(5);
    expect(view().position).toBeLessThan(30);
    expect(view().currentMa).toBeCloseTo(75, 3);
    expect(view().peakMa).toBeCloseTo(150, 3);
  });

  it('stops at a jam put on during the travel, and says so after 200 ms', async () => {
    dispatchSensorUpdate(ID, { jam: 2, jamAt: 50 });
    publish(6);
    await pass(300);
    expect(Math.abs(view().position - 50)).toBeLessThan(2);
    expect(view().stalled).toBe(false);
    await pass(300);
    expect(view()).toMatchObject({ stalled: true, jam: 'stuck', moving: 'no' });
  });

  it('puts a fault on a limit switch, by number or by name, until a Reset', () => {
    dispatchSensorUpdate(ID, { limitOpenFault: 1 });
    expect(view()).toMatchObject({ position: 0, limitOpen: false, limitOpenFault: 'never' });
    expect(latchCircuitOf(ID)).toMatchObject({ limitOpen: false });
    expect(rebuilds).toBeGreaterThan(0);
    dispatchSensorUpdate(ID, { limitOpenFault: 'none' as never, limitLockedFault: 'always' as never });
    expect(view()).toMatchObject({ limitOpen: true, limitLocked: true, limitLockedFault: 'always' });

    detach();
    detach = attachLatch(ID);
    expect(view().limitLockedFault).toBe('always');

    useSimulatorStore.setState((s) => ({ sensorResetNonce: s.sensorResetNonce + 1 }));
    replayProjectSensorValues(ID, { position: 0, jam: 0, jamAt: 50 });
    expect(view()).toMatchObject({ limitLocked: false, limitLockedFault: 'none' });
  });

  it('follows the hand only while the motor is off', () => {
    dispatchSensorUpdate(ID, { position: 70 });
    expect(view().position).toBe(70);
    publish(6);
    dispatchSensorUpdate(ID, { position: 10 });
    expect(view().position).toBeGreaterThanOrEqual(70);
  });

  it('keeps its position over a Stop and a Run, and the values replayed there', async () => {
    dispatchSensorUpdate(ID, { position: 60, jam: 1 });
    detach();
    detach = attachLatch(ID);
    replayProjectSensorValues(ID, { position: 0, jam: 0, jamAt: 50 }, { cache: false });
    expect(view()).toMatchObject({ position: 60, jam: 'heavy' });
  });

  it('goes back to the project on a Reset', () => {
    place({ initialPosition: 100 });
    dispatchSensorUpdate(ID, { position: 60, jam: 2 });
    // As the store's resetBoard does it: the nonce, then the replay.
    useSimulatorStore.setState((s) => ({ sensorResetNonce: s.sensorResetNonce + 1 }));
    replayProjectSensorValues(ID, { position: 100, jam: 0, jamAt: 50 });
    expect(view()).toMatchObject({ position: 100, jam: 'none', jamAt: 50 });
  });

  it('starts over in another project, and is gone with its part', async () => {
    dispatchSensorUpdate(ID, { position: 60 });
    useSimulatorStore.getState().setComponents([
      { id: ID, metadataId: 'motorized-latch', x: 0, y: 0, properties: { initialPosition: 30 } },
    ]);
    expect(view().position).toBe(30);
    publish(6);
    useSimulatorStore.getState().removeComponent(ID);
    expect(getLatchView(ID)).toBeNull();
    expect(latchCircuitOf(ID)).toBeUndefined();
    rebuilds = 0;
    await pass(1000);
    expect(rebuilds).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never writes to the project, and tells its listeners of changes, not of frames', async () => {
    const before = useSimulatorStore.getState().components;
    const heard = vi.fn();
    const stop = subscribeLatch(ID, heard);
    publish(6);
    await pass(1000);
    expect(useSimulatorStore.getState().components).toBe(before);
    expect(heard.mock.calls.length).toBeGreaterThan(2);
    expect(heard.mock.calls.length).toBeLessThan(10);
    stop();
  });
});
