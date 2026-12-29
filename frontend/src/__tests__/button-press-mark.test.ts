// @vitest-environment jsdom
/**
 * A level a push button caused is told to the ESP32's worker as one, and no
 * other is: the worker lets it wait until the sketch has seen the one before
 * (backend/app/services/matrix_keypad.py, ButtonPin). A press reaches the pad
 * through the solve, so the deck says which buttons it was solved with.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { BoardKind } from '../types/board';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/parts/BasicParts';
import { connectDigitalInputsToMcu } from '../simulation/spice/connectDigitalInputsToMcu';
import { buildNetlist, type NetHold } from '../simulation/spice/NetlistBuilder';
import { useElectricalStore } from '../store/useElectricalStore';
import { getBoardSimulator, getEsp32Bridge, useSimulatorStore } from '../store/useSimulatorStore';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanups.splice(0).reverse()) undo();
  useSimulatorStore.setState({ wires: [], components: [] });
  useElectricalStore.getState().reset();
});

describe('the nets of the deck a push button is on', () => {
  type Part = [id: string, metadataId: string, properties?: Record<string, unknown>];
  /** The buttons held on the net of pad 4. */
  function heldOn(parts: Part[], wires: Array<[string, string]>) {
    const end = (at: string) => {
      const [componentId, pinName] = at.includes(':') ? at.split(':') : ['mcu', at];
      return { componentId: componentId!, pinName: pinName! };
    };
    const { buttonNets, pinNetMap } = buildNetlist({
      components: parts.map(([id, metadataId, properties = {}]) => ({ id, metadataId, properties })),
      wires: wires.map(([a, b], i) => ({ id: `w${i}`, start: end(a), end: end(b) })),
      boards: [{ id: 'mcu', vcc: 3.3, pins: {}, groundPinNames: ['GND'], vccPinNames: ['3V3'] }],
      analysis: { kind: 'op' },
    });
    return buttonNets.get(pinNetMap.get('mcu:4')!);
  }

  it.each<[string, string, Part[], Array<[string, string]>]>([
    ['to ground', 'pushbutton', [], [['4', 'k:1.l'], ['k:2.l', 'GND']]],
    ['to the supply, with a pull-down', 'pushbutton-6mm', [['r', 'resistor', { value: '10000' }]], [['4', 'k:1.l'], ['k:2.l', '3V3'], ['4', 'r:1'], ['r:2', 'GND']]],
    ['behind a resistor', 'pushbutton', [['r', 'resistor', { value: '1000' }]], [['4', 'r:1'], ['r:2', 'k:1.l'], ['k:2.l', 'GND']]],
  ])('a button %s', (_what, kind, others, wires) => {
    expect(heldOn([['k', kind, { pressed: false }], ...others], wires)).toBe('');
    expect(heldOn([['k', kind, { pressed: true }], ...others], wires)).toBe('k');
  });

  it('not the net of a slide switch, nor of a button elsewhere on the same supply', () => {
    const elsewhere: Part[] = [['k', 'pushbutton', { pressed: true }], ['s', 'slide-switch', { value: 1 }], ['r', 'resistor', { value: '10000' }]];
    expect(
      heldOn(elsewhere, [['5', 'k:1.l'], ['k:2.l', 'GND'], ['4', 's:2'], ['s:3', '3V3'], ['4', 'r:1'], ['r:2', 'GND']]),
    ).toBeUndefined();
  });
});

type Message = { type: string; data: Record<string, unknown> };

/** An ESP32 whose bridge writes down the pin levels it sends. */
function esp32() {
  const id = useSimulatorStore.getState().addBoard('esp32' as BoardKind, 0, 0);
  cleanups.push(() => useSimulatorStore.getState().removeBoard(id));
  const sent: Message[] = [];
  (getEsp32Bridge(id) as unknown as { _send: (m: Message) => void })._send = (m) => {
    if (m.type === 'esp32_gpio_in') sent.push(m);
  };
  return { id, told: () => sent.splice(0).map((m) => m.data) };
}

describe('what the worker of an ESP32 is told', () => {
  function pad() {
    const board = esp32();
    cleanups.push(connectDigitalInputsToMcu());
    return {
      told: board.told,
      solve: (volts: number, held?: string, hold?: NetHold) =>
        useElectricalStore.getState().setSolveResult({
          ...useElectricalStore.getState(),
          pinNetMap: new Map([[`${board.id}:4`, 'n1']]),
          nodeVoltages: { vcc_rail: 3.3, n1: volts },
          sourcedNets: new Set(['0', 'vcc_rail', 'n1']),
          voltageSources: [],
          netHold: hold && new Map([['n1', hold]]),
          buttonNets: held === undefined ? undefined : new Map([['n1', held]]),
        }),
    };
  }

  it('a press and its release are marked, the level at rest is not', () => {
    const { told, solve } = pad();
    solve(3.3, '');
    solve(0, 'k');
    solve(3.3, '');
    expect(told()).toEqual([
      { pin: 4, state: 1 },
      { pin: 4, state: 0, button: 1 },
      { pin: 4, state: 1, button: 0 },
    ]);
  });

  it.each([
    ['without a button', undefined],
    ['with one nobody presses', ''],
  ])('a line that moves by itself is not, on a net %s', (_what, held) => {
    const { told, solve } = pad();
    for (const volts of [3.3, 0, 3.3, 0]) solve(volts, held);
    expect(told()).toEqual([1, 0, 1, 0].map((state) => ({ pin: 4, state })));
  });

  it('only the first level after a press is, when the line goes on moving', () => {
    const { told, solve } = pad();
    solve(3.3, '');
    for (const volts of [0, 3.3, 0]) solve(volts, 'k');
    expect(told().map((data) => data.button)).toEqual([undefined, 1, undefined, undefined]);
  });

  it('a button to the supply that opens on a pad with no pull is', () => {
    const { told, solve } = pad();
    solve(3.3, 'k');
    solve(0, '', 'open');
    expect(told()).toEqual([
      { pin: 4, state: 1, button: 1 },
      { pin: 4, state: 0, button: 0 },
    ]);
  });

  it('the switch of an encoder is, and its turns are not', () => {
    const board = esp32();
    const element = document.createElement('div');
    const pins: Record<string, number> = { CLK: 18, DT: 19, SW: 4 };
    const undo = PartSimulationRegistry.get('ky-040')!.attachEvents!(
      element,
      getBoardSimulator(board.id) as never,
      (name: string) => pins[name] ?? null,
      'enc1',
    );
    cleanups.push(undo);
    board.told();
    element.dispatchEvent(new CustomEvent('button-press'));
    element.dispatchEvent(new CustomEvent('button-release'));
    element.dispatchEvent(new CustomEvent('rotate-cw'));
    expect(board.told()).toEqual([
      { pin: 4, state: 0, button: 1 },
      { pin: 4, state: 1, button: 0 },
      { pin: 18, state: 0 },
    ]);
  });
});
