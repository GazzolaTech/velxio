/**
 * The motorized latch's motor, as its project fields describe it.
 *
 * A stalled motor is only its winding, so the rated voltage, the resistance and
 * the stalled current are one fact told three ways (V = R x I): changing one
 * recomputes another, and every limit below keeps all of them possible.
 */
export interface LatchMotor {
  ratedVoltage: number;
  resistance: number;
  stallCurrentMa: number;
  runCurrentMa: number;
  travelMs: number;
}

export const LATCH_MOTOR_DEFAULTS: LatchMotor = {
  ratedVoltage: 6,
  resistance: 7.5,
  stallCurrentMa: 800,
  runCurrentMa: 150,
  travelMs: 500,
};

const MAX_VOLTAGE = 24;
const MAX_STALL_MA = 3000;
/** The most of the stalled current a motor may take to turn: the simulation
 *  holds it to the same share (latchModel). */
const MAX_RUN_SHARE = 0.8;

const floorTo = (v: number, decimals: number) => Math.floor(v * 10 ** decimals + 1e-9) / 10 ** decimals;
const ceilTo = (v: number, decimals: number) => Math.ceil(v * 10 ** decimals - 1e-9) / 10 ** decimals;

/** The motor stored in the part's properties, which may hold text. */
export function readLatchMotor(properties: Record<string, unknown>): LatchMotor {
  const motor = { ...LATCH_MOTOR_DEFAULTS };
  for (const key of Object.keys(motor) as (keyof LatchMotor)[]) {
    const n = Number(properties[key]);
    if (Number.isFinite(n) && n > 0) motor[key] = n;
  }
  return motor;
}

export function latchMotorLimits(m: LatchMotor): Record<keyof LatchMotor, { min: number; max: number }> {
  const minStall = Math.max(100, Math.ceil(m.runCurrentMa / MAX_RUN_SHARE));
  return {
    ratedVoltage: {
      min: Math.max(1, ceilTo((minStall * m.resistance) / 1000, 1)),
      max: Math.min(MAX_VOLTAGE, floorTo((MAX_STALL_MA * m.resistance) / 1000, 1)),
    },
    resistance: {
      min: ceilTo((1000 * m.ratedVoltage) / MAX_STALL_MA, 2),
      max: floorTo((1000 * m.ratedVoltage) / minStall, 2),
    },
    stallCurrentMa: { min: minStall, max: MAX_STALL_MA },
    runCurrentMa: { min: 20, max: Math.min(1000, Math.floor(m.stallCurrentMa * MAX_RUN_SHARE)) },
    travelMs: { min: 100, max: 5000 },
  };
}

/** What to write when one field changes: that field, and the one tied to it. */
export function changeLatchMotor(
  m: LatchMotor,
  key: keyof LatchMotor,
  value: number,
): Partial<LatchMotor> {
  const next = { ...m, [key]: value };
  if (key === 'ratedVoltage' || key === 'resistance') {
    return { [key]: value, stallCurrentMa: Math.round((1000 * next.ratedVoltage) / next.resistance) };
  }
  if (key === 'stallCurrentMa') {
    return { stallCurrentMa: value, resistance: Number(((1000 * next.ratedVoltage) / value).toFixed(2)) };
  }
  return { [key]: value };
}
