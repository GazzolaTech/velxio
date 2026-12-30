// @vitest-environment jsdom
/**
 * The DRV8833's outputs for the parts that follow a pin (MotorDriverParts):
 * the chip's table on its synthetic pads, with the inputs open LOW.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PartSimulationRegistry } from '../simulation/parts/PartSimulationRegistry';
import '../simulation/parts/MotorDriverParts';
import { PinManager } from '../simulation/PinManager';
import { syntheticChipPin } from '../simulation/customChips/syntheticPins';
import { useSimulatorStore } from '../store/useSimulatorStore';

const UNO = 'arduino-uno';
let stop: (() => void) | undefined;
afterEach(() => stop?.());

function attach(links: Array<[string, string]>): PinManager {
  useSimulatorStore.setState({
    boards: [{ id: UNO, boardKind: UNO }],
    components: [{ id: 'u1', metadataId: 'motor-driver-drv8833', properties: {} }],
    wires: links.map(([pad, pin], i) => ({
      id: `w${i}`,
      start: { componentId: UNO, pinName: pad },
      end: { componentId: 'u1', pinName: pin },
    })),
  } as never);
  const pm = new PinManager();
  stop = PartSimulationRegistry.get('motor-driver-drv8833')!.attachEvents!(
    {} as never,
    { pinManager: pm } as never,
    () => null,
    'u1',
  );
  return pm;
}

const outputs = (pm: PinManager) =>
  ['OUT1', 'OUT2'].map((out) => pm.getPinState(syntheticChipPin('u1', out)));

describe('DRV8833 part logic', () => {
  it('drives an output HIGH in forward and reverse only', () => {
    const pm = attach([['9', 'EEP'], ['7', 'IN1'], ['8', 'IN2']]);
    const set = (eep: boolean, in1: boolean, in2: boolean) => {
      pm.triggerPinChange(9, eep, 'mcu');
      pm.triggerPinChange(7, in1, 'mcu');
      pm.triggerPinChange(8, in2, 'mcu');
      return outputs(pm);
    };
    expect(set(true, true, false)).toEqual([true, false]);
    expect(set(true, false, true)).toEqual([false, true]);
    expect(set(true, true, true)).toEqual([false, false]);
    expect(set(true, false, false)).toEqual([false, false]);
    expect(set(false, true, false)).toEqual([false, false]);
  });

  it('sleeps with EEP open', () => {
    const pm = attach([['7', 'IN1']]);
    pm.triggerPinChange(7, true, 'mcu');
    expect(outputs(pm)).toEqual([false, false]);
  });
});
