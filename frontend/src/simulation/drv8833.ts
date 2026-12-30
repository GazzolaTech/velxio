/**
 * drv8833 — the figures of the DRV8833 dual H-bridge module (TI SLVSAR1E), and
 * what its pins say it is doing. The SPICE mapper, the part logic and the
 * agent's reading of the simulation share them.
 *
 *   EEP IN1 IN2  OUT1 OUT2
 *    0   x   x    Z    Z    asleep
 *    1   0   0    Z    Z    coast
 *    1   1   0    H    L    forward
 *    1   0   1    L    H    reverse
 *    1   1   1    L    L    brake
 *
 * IN3 / IN4 drive OUT3 / OUT4 the same way.
 */
export const DRV8833_ID = 'motor-driver-drv8833';

/** Midpoints of the guaranteed levels: xIN 0.7 / 2.0 V, nSLEEP 0.5 / 2.5 V. */
export const DRV8833_IN_VT = 1.35;
export const DRV8833_SLEEP_VT = 1.5;
/** Under this supply the outputs are off (UVLO). */
export const DRV8833_UVLO_V = 2.6;
/** What a switch passes per volt of supply above it, up to its limit. */
export const DRV8833_UVLO_A_PER_V = 10;
/** Typical on-resistance of each switch at 5 V and 25 C. */
export const DRV8833_HIGH_OHMS = 0.2;
export const DRV8833_LOW_OHMS = 0.16;
/** The part of it that the S card of the mapper stands for. */
export const DRV8833_SW_OHMS = 0.01;
/** The most a switch passes, and the current nFAULT tells of (3.3 A typical). */
export const DRV8833_LIMIT_A = 3.6;
export const DRV8833_FAULT_A = 3.3;

/** The most a switch passes with `vm` volts of supply. */
export function drv8833LimitAt(vm: number): number {
  return Math.min(Math.max(DRV8833_UVLO_A_PER_V * (vm - DRV8833_UVLO_V), 0), DRV8833_LIMIT_A);
}

export interface Drv8833Bridge {
  name: 'a' | 'b';
  inputs: readonly [string, string];
  outputs: readonly [string, string];
}

export const DRV8833_BRIDGES: readonly Drv8833Bridge[] = [
  { name: 'a', inputs: ['IN1', 'IN2'], outputs: ['OUT1', 'OUT2'] },
  { name: 'b', inputs: ['IN3', 'IN4'], outputs: ['OUT3', 'OUT4'] },
];

export type Drv8833Mode = 'coast' | 'forward' | 'reverse' | 'brake';

export interface Drv8833State {
  awake: boolean;
  bridgeA: Drv8833Mode;
  bridgeB: Drv8833Mode;
  fault: boolean;
}

interface Solved {
  pinNetMap: ReadonlyMap<string, string>;
  nodeVoltages: Record<string, number>;
  window?: { states: ReadonlyArray<{ weight: number; nodeVoltages: Record<string, number> }> };
}

/** A state shorter than this share of the window is an edge, not a PWM level. */
const MIN_SHARE = 0.02;

/** The driver as the last solve left it. On a PWM input a bridge is in the mode it is driven to. */
export function readDrv8833(componentId: string, solved: Solved): Drv8833State {
  const states = solved.window?.states.length
    ? solved.window.states
    : [{ weight: 1, nodeVoltages: solved.nodeVoltages }];
  let awake = false;
  let fault = false;
  const shares = DRV8833_BRIDGES.map(() => new Map<Drv8833Mode, number>());
  for (const { weight, nodeVoltages } of states) {
    if (weight < MIN_SHARE) continue;
    const at = (pin: string): number | null => {
      const net = solved.pinNetMap.get(`${componentId}:${pin}`);
      if (net === undefined) return null;
      return net === '0' ? 0 : (nodeVoltages[net] ?? 0);
    };
    const gnd = at('GND') ?? 0;
    const level = (pin: string): number => (at(pin) ?? gnd) - gnd;
    const vm = level('VCC');
    const on = level('EEP') > DRV8833_SLEEP_VT && vm > DRV8833_UVLO_V;
    if (on) awake = true;
    DRV8833_BRIDGES.forEach(({ inputs, outputs }, b) => {
      const [x, y] = inputs.map((pin) => level(pin) > DRV8833_IN_VT) as [boolean, boolean];
      const mode: Drv8833Mode = !on || (!x && !y) ? 'coast' : x && y ? 'brake' : x ? 'forward' : 'reverse';
      shares[b]!.set(mode, (shares[b]!.get(mode) ?? 0) + weight);
      if (mode === 'coast') return;
      outputs.forEach((pin, k) => {
        if (at(pin) === null) return;
        const high = mode === (k === 0 ? 'forward' : 'reverse');
        const drop = high ? vm - level(pin) : level(pin);
        const wanted = Math.abs(drop) / (high ? DRV8833_HIGH_OHMS : DRV8833_LOW_OHMS);
        if (Math.min(wanted, drv8833LimitAt(vm)) > DRV8833_FAULT_A) fault = true;
      });
    });
  }
  const [bridgeA, bridgeB] = shares.map((byMode): Drv8833Mode => {
    // Coasting is what a chopped input does between its pulses.
    let best: Drv8833Mode = 'coast';
    let most = 0;
    for (const [mode, share] of byMode) {
      if (mode !== 'coast' && share > most) {
        best = mode;
        most = share;
      }
    }
    return best;
  }) as [Drv8833Mode, Drv8833Mode];
  return { awake, bridgeA, bridgeB, fault };
}
