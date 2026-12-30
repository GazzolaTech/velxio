/**
 * What each motorized latch is in the circuit right now, by component id. The
 * runtime writes it and the SPICE mapper reads it; it stands apart from both so
 * the mapper does not pull in the stores.
 */
export interface LatchCircuit {
  limitOpen: boolean;
  limitLocked: boolean;
  /** Nothing more to go in that direction: the motor there is its winding. */
  blockOpening: boolean;
  blockLocking: boolean;
  /** Current the turning motor draws, A. */
  loadAmps: number;
}

const circuits = new Map<string, LatchCircuit>();

export function setLatchCircuit(componentId: string, circuit: LatchCircuit | null): void {
  if (circuit) circuits.set(componentId, circuit);
  else circuits.delete(componentId);
}

/** Undefined for a latch that no part runs (a check of a project, a test). */
export function latchCircuitOf(componentId: string): LatchCircuit | undefined {
  return circuits.get(componentId);
}
