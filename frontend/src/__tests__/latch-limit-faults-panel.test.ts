// @vitest-environment jsdom
/** The faults of the latch's limit switches, on its panel and on the part. */
import { afterEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LatchControls } from '../components/simulator/LatchControls';
import { latchFaults, restingLatch } from '../components/velxio-components/latchView';
import {
  dispatchSensorUpdate,
  registerSensorUpdate,
  unregisterSensorUpdate,
} from '../simulation/SensorUpdateRegistry';
import { SENSOR_CONTROLS } from '../simulation/sensorControlConfig';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  unregisterSensorUpdate('latch');
  document.body.innerHTML = '';
});

describe('the panel of the latch', () => {
  it('takes off every fault at once', async () => {
    const got: Record<string, unknown>[] = [];
    registerSensorUpdate('latch', (values) => got.push(values));
    dispatchSensorUpdate('latch', { jam: 2, limitOpenFault: 1, limitLockedFault: 2 });
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () =>
      root!.render(
        createElement(LatchControls, {
          componentId: 'latch',
          initialPosition: 0,
          def: SENSOR_CONTROLS['motorized-latch']!,
        }),
      ),
    );
    // The jam and both limit switches are marked as faults.
    expect(host.querySelectorAll('label.sensor-warning')).toHaveLength(3);
    await act(async () => host.querySelector<HTMLElement>('.sensor-trigger-button')!.click());
    expect(got.at(-1)).toEqual({ jam: 0, limitOpenFault: 0, limitLockedFault: 0 });
    expect(host.querySelectorAll('label.sensor-warning')).toHaveLength(0);
  });
});

describe('the faults the part tells', () => {
  it('are none at rest, and one for each that is on', () => {
    const rest = restingLatch(0);
    expect(latchFaults(rest)).toEqual([]);
    expect(latchFaults({ ...rest, limitOpenFault: 'never' })).toHaveLength(1);
    expect(
      latchFaults({ ...rest, jam: 'stuck', limitOpenFault: 'always', limitLockedFault: 'never' }),
    ).toHaveLength(3);
  });
});
