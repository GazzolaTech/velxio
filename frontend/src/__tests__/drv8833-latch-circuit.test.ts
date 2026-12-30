/**
 * The DRV8833 (TI SLVSAR1E) and the motorized latch on the shipped ngspice:
 * the driver's table, its open inputs, its undervoltage lockout and its fault
 * pin, and the current of the latch's motor turning and stopped. Every case is
 * a netlist the real NetlistBuilder builds from a canvas.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { buildInputFromStore } from '../simulation/spice/storeAdapter';
import { buildNetlist } from '../simulation/spice/NetlistBuilder';
import { isHandSwitch } from '../simulation/spice/componentToSpice';
import { readDrv8833 } from '../simulation/drv8833';
import { setLatchCircuit } from '../simulation/latch/latchCircuit';
import { solveInput } from './helpers/solveInput';
import type { PinSourceState } from '../simulation/spice/types';

type Comp = { id: string; metadataId: string; properties: Record<string, unknown> };
type Link = [string, string];

const UNO = 'arduino-uno';
const HIGH: PinSourceState = { type: 'digital', v: 5 };
const LOW: PinSourceState = { type: 'digital', v: 0 };
const TIMEOUT = { timeout: 30_000 };

const end = (text: string) => {
  const at = text.indexOf(':');
  return { componentId: text.slice(0, at), pinName: text.slice(at + 1) };
};
const R = (id: string, value: string): Comp => ({ id, metadataId: 'resistor', properties: { value } });
const supply = (voltage: number): Comp => ({
  id: 'ps', metadataId: 'power-supply', properties: { mode: 'dc', voltage, currentLimit: 5 },
});
// A hyphen in the id, as the canvas makes them.
const DRIVER: Comp = { id: 'drv-1', metadataId: 'motor-driver-drv8833', properties: {} };
const latch = (properties: Record<string, unknown> = {}): Comp => ({
  id: 'latch-1', metadataId: 'motorized-latch', properties,
});

const POWER: Link[] = [['ps:+', 'drv-1:VCC'], ['ps:-', `${UNO}:GND`], ['drv-1:GND', `${UNO}:GND`]];
const LOGIC: Link[] = [[`${UNO}:9`, 'drv-1:EEP'], [`${UNO}:7`, 'drv-1:IN1'], [`${UNO}:8`, 'drv-1:IN2']];
const MOTOR: Link[] = [['drv-1:OUT1', 'latch-1:M+'], ['drv-1:OUT2', 'latch-1:M-']];

const inputOf = (components: Comp[], links: Link[], pins: Record<string, PinSourceState>) =>
  buildInputFromStore({
    components,
    wires: links.map(([a, b], i) => ({ id: `w${i}`, start: end(a), end: end(b) })) as never,
    boards: [{ id: UNO, boardKind: UNO, pinStates: pins }],
  });

async function solve(components: Comp[], links: Link[], pins: Record<string, PinSourceState>) {
  const s = await solveInput(inputOf(components, links, pins));
  const v = (pin: string): number => {
    const net = s.pinNetMap.get(pin);
    return net === '0' ? 0 : (s.nodeVoltages[net ?? ''] ?? NaN);
  };
  return { s, v, motor: s.branchCurrents['v_latch-1_mot'] ?? NaN };
}

afterEach(() => setLatchCircuit('latch-1', null));

describe('DRV8833 outputs', () => {
  // A pull-up on OUT1 and a pull-down on OUT2 tell high-impedance from a level.
  const parts = [DRIVER, supply(6), R('up', '10000'), R('dn', '10000')];
  const links: Link[] = [
    ...POWER, ...LOGIC,
    ['drv-1:OUT1', 'up:1'], ['up:2', `${UNO}:5V`],
    ['drv-1:OUT2', 'dn:1'], ['dn:2', `${UNO}:GND`],
  ];
  const Z1 = 5;
  const Z2 = 0;
  it.each([
    ['asleep', LOW, HIGH, LOW, Z1, Z2, 'coast'],
    ['coast', HIGH, LOW, LOW, Z1, Z2, 'coast'],
    ['forward', HIGH, HIGH, LOW, 6, 0, 'forward'],
    ['reverse', HIGH, LOW, HIGH, 0, 6, 'reverse'],
    ['brake', HIGH, HIGH, HIGH, 0, 0, 'brake'],
  ] as const)('%s', TIMEOUT, async (_name, eep, in1, in2, out1, out2, mode) => {
    const { s, v } = await solve(parts, links, { '9': eep, '7': in1, '8': in2 });
    expect(Math.abs(v('drv-1:OUT1') - out1)).toBeLessThan(0.05);
    expect(Math.abs(v('drv-1:OUT2') - out2)).toBeLessThan(0.05);
    expect(readDrv8833('drv-1', s)).toEqual({
      awake: eep === HIGH, bridgeA: mode, bridgeB: 'coast', fault: false,
    });
  });

  it('reads an open input as LOW, and sleeps with EEP open', TIMEOUT, async () => {
    const without = (pin: string) => links.filter(([, b]) => b !== `drv-1:${pin}`);
    // IN2 open: forward, where a HIGH would brake.
    const in2 = await solve(parts, without('IN2'), { '9': HIGH, '7': HIGH });
    expect(in2.v('drv-1:OUT1')).toBeGreaterThan(5.9);
    const eep = await solve(parts, without('EEP'), { '7': LOW, '8': HIGH });
    expect(eep.v('drv-1:OUT1')).toBeGreaterThan(4.9);
  });

  it('turns its outputs off under 2.6 V', TIMEOUT, async () => {
    const pins = { '9': HIGH, '7': HIGH, '8': LOW };
    const low = await solve([DRIVER, supply(2.3), latch()], [...POWER, ...LOGIC, ...MOTOR], pins);
    expect(Math.abs(low.motor)).toBeLessThan(1e-3);
    const enough = await solve([DRIVER, supply(3), latch()], [...POWER, ...LOGIC, ...MOTOR], pins);
    expect(enough.motor).toBeGreaterThan(0.1);
  });

  it('limits a short and pulls ULT low for it', TIMEOUT, async () => {
    const shorted = (ohms: string) =>
      solve(
        [DRIVER, supply(6), R('load', ohms), R('up', '10000')],
        [
          ...POWER, ...LOGIC,
          ['drv-1:OUT1', 'load:1'], ['load:2', `${UNO}:GND`],
          ['drv-1:ULT', 'up:1'], ['up:2', `${UNO}:5V`],
        ],
        { '9': HIGH, '7': HIGH, '8': LOW },
      );
    const short = await shorted('0.1');
    expect(short.v('drv-1:OUT1') / 0.1).toBeLessThan(4);
    expect(short.v('drv-1:ULT')).toBeLessThan(0.4);
    expect(readDrv8833('drv-1', short.s).fault).toBe(true);
    const load = await shorted('10');
    expect(load.v('drv-1:ULT')).toBeGreaterThan(4.5);
    expect(readDrv8833('drv-1', load.s).fault).toBe(false);
  });
});

describe('the latch motor in the circuit', () => {
  const FORWARD = { '9': HIGH, '7': HIGH, '8': LOW };
  const REVERSE = { '9': HIGH, '7': LOW, '8': HIGH };
  const canvas = [...POWER, ...LOGIC, ...MOTOR];
  const near = (value: number, wanted: number) =>
    expect(Math.abs(value - wanted) / wanted).toBeLessThan(0.05);

  it('draws its running current while it can turn, both ways', TIMEOUT, async () => {
    const open = [DRIVER, supply(6), latch()];
    near((await solve(open, canvas, FORWARD)).motor, 0.15);
    const locked = [DRIVER, supply(6), latch({ initialPosition: 100 })];
    near(-(await solve(locked, canvas, REVERSE)).motor, 0.15);
    // In the middle, neither end stops it.
    const middle = [DRIVER, supply(6), latch({ initialPosition: 50 })];
    near((await solve(middle, canvas, FORWARD)).motor, 0.15);
    near(-(await solve(middle, canvas, REVERSE)).motor, 0.15);
  });

  it('draws V / (R + Rds) against a stop', TIMEOUT, async () => {
    const stalled = 6 / (7.5 + 0.2 + 0.16);
    const locked = [DRIVER, supply(6), latch({ initialPosition: 100 })];
    near((await solve(locked, canvas, FORWARD)).motor, stalled);
    near(-(await solve([DRIVER, supply(6), latch()], canvas, REVERSE)).motor, stalled);
    setLatchCircuit('latch-1', {
      limitOpen: false, limitLocked: false, blockOpening: true, blockLocking: true, loadAmps: 0.15,
    });
    near((await solve([DRIVER, supply(6), latch()], canvas, FORWARD)).motor, stalled);
  });

  it('coasts and brakes at no current when it stands still', TIMEOUT, async () => {
    for (const pins of [{ '9': HIGH, '7': LOW, '8': LOW }, { '9': HIGH, '7': HIGH, '8': HIGH }]) {
      const { motor } = await solve([DRIVER, supply(6), latch()], canvas, pins);
      expect(Math.abs(motor)).toBeLessThan(1e-4);
    }
  });

  it('has a solution when the stopped motor drags a weak cell to the lockout', TIMEOUT, async () => {
    const cell: Comp = { id: 'ps', metadataId: 'battery-coin-cell', properties: {} };
    const links = canvas.map(([a, b]): Link => [a === 'ps:-' ? 'ps:−' : a, b]);
    const { v, motor } = await solve([DRIVER, cell, latch({ initialPosition: 100 })], links, FORWARD);
    expect(v('drv-1:VCC')).toBeGreaterThan(2.2);
    expect(v('drv-1:VCC')).toBeLessThan(2.8);
    expect(motor).toBeGreaterThan(0);
  });

  it('also runs behind an L293D and straight on a supply', TIMEOUT, async () => {
    const l293d: Comp = { id: 'u1', metadataId: 'motor-driver-l293d', properties: {} };
    const { motor } = await solve(
      [l293d, supply(9), latch()],
      [
        ['ps:+', 'u1:VCC2'], ['ps:-', `${UNO}:GND`], ['u1:GND.1', `${UNO}:GND`], ['u1:VCC1', `${UNO}:5V`],
        [`${UNO}:9`, 'u1:EN1'], [`${UNO}:7`, 'u1:IN1'], [`${UNO}:8`, 'u1:IN2'],
        ['u1:OUT1', 'latch-1:M+'], ['u1:OUT2', 'latch-1:M-'],
      ],
      FORWARD,
    );
    near(motor, 0.15);
    const direct = await solve(
      [supply(6), latch({ initialPosition: 100 })],
      [['ps:+', 'latch-1:M+'], ['ps:-', 'latch-1:M-'], ['ps:-', `${UNO}:GND`]],
      {},
    );
    near(direct.motor, 0.8);
  });

  it('pulls a contact to its GND only at that end, and is no button', TIMEOUT, async () => {
    const wired: Link[] = [
      [`${UNO}:2`, 'latch-1:ABERTO'], [`${UNO}:3`, 'latch-1:TRANCADO'], ['latch-1:GND', `${UNO}:GND`],
    ];
    const pins: Record<string, PinSourceState> = { '2': { type: 'input', pull: 1 }, '3': { type: 'input', pull: 1 } };
    const levels = async (initialPosition: number) => {
      const { v } = await solve([latch({ initialPosition })], wired, pins);
      return [v('latch-1:ABERTO') > 2.5, v('latch-1:TRANCADO') > 2.5];
    };
    expect(await levels(0)).toEqual([false, true]);
    expect(await levels(50)).toEqual([true, true]);
    expect(await levels(100)).toEqual([true, false]);

    const built = buildNetlist(inputOf([latch()], wired, pins));
    expect(built.buttonNets.size).toBe(0);
    expect(built.handContacts.size).toBe(0);
    expect(isHandSwitch('motorized-latch')).toBe(false);
  });

  it('puts no NaN in the deck, whatever its fields hold', () => {
    const bad = latch({ ratedVoltage: 'x', resistance: 0, runCurrentMa: NaN, travelMs: -1 });
    const { netlist } = buildNetlist(inputOf([DRIVER, supply(6), bad], canvas, FORWARD));
    expect(netlist).not.toMatch(/NaN|Infinity|undefined/);
  });
});
