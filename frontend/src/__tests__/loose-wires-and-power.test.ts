// @vitest-environment jsdom
/**
 * Two faults of a run (store/useSimulatorStore): a wire disconnected and the
 * project's power cut. Neither may cost the user a wire, reach a file or the
 * history, or have a board compiled again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allWires, getBoardSimulator, useSimulatorStore } from '../store/useSimulatorStore';
import type { Wire } from '../types/wire';
import { buildSavePayload, computeProjectStateHash } from '../utils/projectPayload';
import { buildVlxPayload } from '../utils/vlxFile';

const store = () => useSimulatorStore.getState();
const ids = (wires: readonly Wire[]) => wires.map((w) => w.id);

const wire = (id: string, from: string, to: string, extra: Partial<Wire> = {}): Wire => ({
  id,
  start: { componentId: from, pinName: '1', x: 0, y: 0 },
  end: { componentId: to, pinName: '2', x: 10, y: 10 },
  waypoints: [],
  color: '#ff0000',
  ...extra,
});

const part = (id: string) => ({ id, metadataId: 'resistor', x: 0, y: 0, properties: {} });

let board = '';

beforeEach(() => {
  for (const b of store().boards) store().removeBoard(b.id);
  store().setComponents(['a', 'b', 'c'].map(part));
  board = store().addBoard('arduino-uno', 0, 0);
  store().setWires([
    wire('w1', 'a', 'b'),
    wire('w2', 'b', 'c'),
    wire('w3', 'c', 'a'),
    wire('w4', board, 'a'),
    wire('seat', 'a', 'c', { bb: true }),
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const b of store().boards) store().removeBoard(b.id);
  store().setComponents([]);
  store().setWires([]);
});

describe('a loose wire', () => {
  it('leaves the circuit and keeps its place in the project', () => {
    const order = ids(store().wires);
    expect(store().setWireConnected('w2', false)).toBe(true);
    expect(store().setWireConnected('w1', false)).toBe(true);
    expect(ids(store().wires)).toEqual(['w3', 'w4', 'seat']);
    expect(ids(store().looseWires)).toEqual(['w1', 'w2']);
    expect(ids(allWires(store()))).toEqual(order);
    expect(allWires(store())).toBe(allWires(store()));

    expect(store().setWireConnected('w2', true)).toBe(true);
    expect(store().setWireConnected('w1', true)).toBe(true);
    expect(ids(store().wires)).toEqual(order);
    expect(store().looseWires).toEqual([]);
  });

  it('refuses an unknown wire and a seat', () => {
    expect(store().setWireConnected('nope', false)).toBe(false);
    expect(store().setWireConnected('seat', false)).toBe(false);
    expect(store().looseWires).toEqual([]);
  });

  it('is saved and exported as any other, and is no change to the project', () => {
    const saved = buildSavePayload().wires_json;
    const exported = buildVlxPayload().wires;
    const hash = computeProjectStateHash();
    const { historyIndex } = store();
    store().setWireConnected('w2', false);
    store().setProjectPower(false);
    expect(buildSavePayload().wires_json).toBe(saved);
    expect(buildVlxPayload().wires).toEqual(exported);
    expect(computeProjectStateHash()).toBe(hash);
    expect(store().historyIndex).toBe(historyIndex);
  });

  it('comes connected in a project that opens', () => {
    store().setWireConnected('w2', false);
    store().setProjectPower(false);
    store().setWires(JSON.parse(buildSavePayload().wires_json) as Wire[]);
    expect(ids(store().wires)).toEqual(['w1', 'w2', 'w3', 'w4', 'seat']);
    expect(store().looseWires).toEqual([]);
    expect(store().powerCut).toBe(false);
  });

  it('is edited, and survives its parts being moved', () => {
    store().setWireConnected('w2', false);
    store().updateWire('w2', { color: '#00ff00' });
    store().updateWirePositions('b');
    store().recalculateAllWirePositions();
    expect(store().looseWires).toMatchObject([{ id: 'w2', color: '#00ff00' }]);
    expect(ids(allWires(store()))).toEqual(['w1', 'w2', 'w3', 'w4', 'seat']);
  });

  it('goes with its part, and an undo brings it back connected', () => {
    store().setWireConnected('w2', false);
    store().recordRemoveComponent('b');
    expect(ids(allWires(store()))).toEqual(['w3', 'w4', 'seat']);
    expect(store().looseWires).toEqual([]);
    store().undo();
    expect(ids(store().wires).sort()).toEqual(['seat', 'w1', 'w2', 'w3', 'w4']);
    store().redo();
    expect(ids(allWires(store()))).toEqual(['w3', 'w4', 'seat']);
  });

  it('is deleted, given back by the undo, and deleted again, never twice there', () => {
    store().setWireConnected('w2', false);
    store().recordRemoveWire('w2');
    expect(ids(allWires(store()))).not.toContain('w2');
    store().undo();
    expect(ids(allWires(store())).filter((id) => id === 'w2')).toHaveLength(1);
    store().setWireConnected('w2', false);
    store().redo();
    expect(ids(allWires(store()))).not.toContain('w2');
  });

  it('undoing something else leaves it loose', () => {
    store().recordRemoveWire('w3');
    store().setWireConnected('w2', false);
    store().undo();
    expect(ids(store().looseWires)).toEqual(['w2']);
    expect(ids(allWires(store())).sort()).toEqual(['seat', 'w1', 'w2', 'w3', 'w4']);
  });

  it('split in two, is loose in the half with its end', () => {
    const long = wire('w2', 'b', 'c');
    long.end = { ...long.end, x: 200, y: 0 };
    store().setWires([wire('w1', 'a', 'b'), long, wire('w3', 'c', 'a')]);
    store().setWireConnected('w2', false);
    const node = store().splitWireWithJunction('w2', 100, 0, 8);
    expect(node).not.toBeNull();
    expect(store().looseWires).toMatchObject([
      { start: { componentId: node }, end: { componentId: 'c' } },
    ]);
    expect(store().wires.at(-1)).toMatchObject({
      start: { componentId: 'b' },
      end: { componentId: node },
    });
    expect(allWires(store())).toHaveLength(4);
    store().undo();
    expect(ids(allWires(store())).sort()).toEqual(['w1', 'w2', 'w3']);
  });

  it('goes with its board', () => {
    store().setWireConnected('w4', false);
    store().removeBoard(board);
    expect(ids(allWires(store()))).toEqual(['w1', 'w2', 'w3', 'seat']);
  });

  it('stays loose over a Stop, and is connected by a Reset', () => {
    store().setWireConnected('w2', false);
    store().stopBoard(board);
    expect(ids(store().looseWires)).toEqual(['w2']);
    store().resetBoard(board);
    expect(ids(store().wires)).toEqual(['w1', 'w2', 'w3', 'w4', 'seat']);
  });
});

describe('the power cut', () => {
  /** The board as it runs, with its engine watched. */
  function running() {
    const sim = getBoardSimulator(board)!;
    const start = vi.spyOn(sim, 'start').mockImplementation(() => {});
    const reset = vi.spyOn(sim, 'reset').mockImplementation(() => {});
    store().startBoard(board);
    start.mockClear();
    return { start, reset };
  }
  const runs = () => store().boards.find((b) => b.id === board)!.running;

  it('stops the board that runs and starts it again from the beginning', () => {
    const { start, reset } = running();
    store().setProjectPower(false);
    store().setProjectPower(false);
    expect(store().powerCut).toBe(true);
    expect(runs()).toBe(false);
    expect(reset).toHaveBeenCalledTimes(1);

    store().setProjectPower(true);
    expect(store().powerCut).toBe(false);
    expect(runs()).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('starts nothing that was not running, or was stopped meanwhile', () => {
    const { start } = running();
    store().stopBoard(board);
    store().setProjectPower(false);
    store().setProjectPower(true);
    expect(runs()).toBe(false);

    store().startBoard(board);
    store().setProjectPower(false);
    store().stopBoard(board);
    start.mockClear();
    store().setProjectPower(true);
    expect(start).not.toHaveBeenCalled();
  });

  it('Run gives it back, starting the board once', () => {
    const { start } = running();
    store().setProjectPower(false);
    store().startBoard(board);
    expect(store().powerCut).toBe(false);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('Reset gives it back', () => {
    running();
    store().setProjectPower(false);
    store().resetBoard(board);
    expect(store().powerCut).toBe(false);
    expect(store().boardsWithoutPower).toEqual([]);
  });

  it('ends with the faults, as the Reset of a guest that runs on asks', () => {
    running();
    const { sensorResetNonce } = store();
    store().setComponents([{ ...part('latch'), metadataId: 'motorized-latch' }]);
    store().setWires([wire('w1', board, 'latch')]);
    store().startBoard(board);
    store().setWireConnected('w1', false);
    store().endRunFaults();
    expect(ids(store().wires)).toEqual(['w1']);
    expect(store().looseWires).toEqual([]);
    expect(store().sensorResetNonce).toBeGreaterThan(sensorResetNonce);
    expect(runs()).toBe(true);
  });

  it('a Raspberry Pi that lost it is not booted any more', () => {
    const pi = store().addBoard('raspberry-pi-3', 0, 0);
    store().updateBoard(pi, { running: true, piBooted: true });
    store().setProjectPower(false);
    expect(store().boards.find((b) => b.id === pi)).toMatchObject({
      running: false,
      piBooted: false,
    });
  });

  it('forgets a board that is taken away', () => {
    running();
    store().setProjectPower(false);
    store().removeBoard(board);
    expect(() => store().setProjectPower(true)).not.toThrow();
    expect(store().boards).toEqual([]);
  });
});
