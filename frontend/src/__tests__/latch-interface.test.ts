// @vitest-environment jsdom
/**
 * The motorized latch and the DRV8833 as the editor sees them: the pins drawn
 * are the ones the catalogue counts and the circuit reads by name, and the
 * three motor fields that say one thing (V = R x I) never disagree.
 */
import { describe, expect, it } from 'vitest';
import metadata from '../../public/components-metadata.json' with { type: 'json' };
import '../components/velxio-components/LatchElements';
import {
  LATCH_MOTOR_DEFAULTS,
  changeLatchMotor,
  latchMotorLimits,
  readLatchMotor,
} from '../components/simulator/latchMotor';

const PINS: Record<string, string[]> = {
  'motor-driver-drv8833': [
    'EEP', 'OUT1', 'OUT2', 'OUT3', 'OUT4', 'ULT',
    'IN1', 'IN2', 'VCC', 'GND', 'IN4', 'IN3',
  ],
  'motorized-latch': ['M+', 'M-', 'ABERTO', 'GND', 'TRANCADO'],
};

const entryOf = (id: string) => metadata.components.find((c) => c.id === id)!;

describe.each(Object.entries(PINS))('%s', (id, names) => {
  it('draws the pins the catalogue counts', () => {
    const el = document.createElement(entryOf(id).tagName) as HTMLElement & {
      pinInfo: { name: string }[];
    };
    expect(el.pinInfo.map((p) => p.name)).toEqual(names);
    expect(entryOf(id).pinCount).toBe(names.length);
  });
});

describe('the latch motor', () => {
  const motor = LATCH_MOTOR_DEFAULTS;

  it('starts as the catalogue says', () => {
    expect(entryOf('motorized-latch').defaultValues).toEqual({
      mode: 'two-way',
      ...motor,
      initialPosition: 0,
    });
  });

  it('recomputes the stalled current from the resistance and the voltage', () => {
    expect(changeLatchMotor(motor, 'resistance', 10)).toEqual({ resistance: 10, stallCurrentMa: 600 });
    expect(changeLatchMotor(motor, 'ratedVoltage', 3)).toEqual({ ratedVoltage: 3, stallCurrentMa: 400 });
  });

  it('recomputes the resistance from the stalled current', () => {
    expect(changeLatchMotor(motor, 'stallCurrentMa', 1200)).toEqual({
      stallCurrentMa: 1200,
      resistance: 5,
    });
  });

  it('leaves the other fields on their own', () => {
    expect(changeLatchMotor(motor, 'travelMs', 700)).toEqual({ travelMs: 700 });
  });

  it('keeps the stalled current in range at either end of the resistance', () => {
    const limits = latchMotorLimits(motor);
    for (const ohms of [limits.resistance.min, limits.resistance.max]) {
      const { stallCurrentMa } = changeLatchMotor(motor, 'resistance', ohms);
      expect(stallCurrentMa).toBeGreaterThanOrEqual(limits.stallCurrentMa.min);
      expect(stallCurrentMa).toBeLessThanOrEqual(limits.stallCurrentMa.max);
    }
  });

  it('reads text, and falls back on what is not a number', () => {
    expect(readLatchMotor({ resistance: '10', travelMs: 'x' })).toEqual({ ...motor, resistance: 10 });
  });
});
