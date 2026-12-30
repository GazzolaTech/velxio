/**
 * LatchParts.ts — the motorized latch.
 *
 * The circuit has its motor and its contacts (componentToSpice); its mechanics
 * and its live controls are in simulation/latch. Attached, it moves.
 */
import { PartSimulationRegistry } from './PartSimulationRegistry';
import { attachLatch } from '../latch/latchRuntime';

PartSimulationRegistry.register('motorized-latch', {
  attachEvents: (_element, _simulator, _getArduinoPinHelper, componentId) => attachLatch(componentId),
});
