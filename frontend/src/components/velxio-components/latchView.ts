/**
 * latchView.ts: what the motorized latch's drawing and its panel both show.
 * They read the same view, so the two can never tell different stories.
 */
import i18next from 'i18next';
import { getLatchView, subscribeLatch, type LatchView } from '../../simulation/latch/latchRuntime';
import { isReplayingProjectValues } from '../../simulation/SensorUpdateRegistry';

export const LATCH_ID = 'motorized-latch';

/** Percent of the travel within which the bolt counts as at that end. */
const OPEN_AT = 4;
const LOCKED_AT = 96;
/** How long a move by hand is announced, ms. */
const MOVED_MS = 900;

/** A text of the part in the app's language, for code outside React. */
export const latchText = (key: string, values?: Record<string, unknown>): string =>
  String(i18next.t(`editor.latch.${key}`, values ?? {}));

/** The latch before any simulation has run: still, where the project puts it. */
export function restingLatch(initialPosition: unknown): LatchView {
  const n = Number(initialPosition);
  const position = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0;
  return {
    mode: 'two-way',
    position,
    moving: 'no',
    stalled: false,
    currentMa: 0,
    peakMa: 0,
    limitOpen: position <= OPEN_AT,
    limitLocked: position >= LOCKED_AT,
    jam: 'none',
    jamAt: 50,
    limitOpenFault: 'none',
    limitLockedFault: 'none',
    powered: false,
  };
}

/** In pulse mode the motor holds the bolt open against the spring: at its stop,
 *  but doing its job, not fighting a jam. */
const holdsOpen = (v: LatchView) => v.mode === 'pulse' && v.powered && v.position <= OPEN_AT;

export const isForcing = (v: LatchView): boolean => v.stalled && !holdsOpen(v);

/** The faults that are on, each in a few words. */
export function latchFaults(v: LatchView): string[] {
  const faults: string[] = [];
  if (v.jam === 'heavy') faults.push(latchText('faultHeavy'));
  if (v.jam === 'stuck') faults.push(latchText('faultStuck', { at: Math.round(v.jamAt) }));
  if (v.limitOpenFault === 'never') faults.push(latchText('faultOpenNever'));
  if (v.limitOpenFault === 'always') faults.push(latchText('faultOpenAlways'));
  if (v.limitLockedFault === 'never') faults.push(latchText('faultLockedNever'));
  if (v.limitLockedFault === 'always') faults.push(latchText('faultLockedAlways'));
  return faults;
}

/** The key, under editor.latch, of the sentence that says what it is doing. */
export function latchStateKey(v: LatchView, movedByHand: boolean): string {
  if (isForcing(v)) return 'stateForcing';
  if (v.moving === 'opening') return 'stateOpening';
  if (v.moving === 'locking') return 'stateLocking';
  if (holdsOpen(v)) return 'stateHolding';
  if (movedByHand) return 'stateMoved';
  if (v.position <= OPEN_AT) return 'stateOpen';
  if (v.position >= LOCKED_AT) return 'stateLocked';
  return 'stateBetween';
}

/**
 * Follows one latch: every change the runtime announces, and every frame while
 * the bolt moves. `view` is null until a simulation has run.
 */
export class LatchWatcher {
  view: LatchView | null = null;
  movedByHand = false;
  private readonly componentId: string;
  private readonly onChange: () => void;
  private off: (() => void) | null = null;
  private frame = 0;
  private movedTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(componentId: string, onChange: () => void) {
    this.componentId = componentId;
    this.onChange = onChange;
  }

  start(): void {
    this.off ??= subscribeLatch(this.componentId, this.read);
    this.read();
  }

  stop(): void {
    this.off?.();
    this.off = null;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    clearTimeout(this.movedTimer);
    this.movedByHand = false;
  }

  private readonly read = (): void => {
    const next = getLatchView(this.componentId);
    this.noteHandMove(next);
    // A copy: the next read compares against it.
    this.view = next ? { ...next } : null;
    if (next && next.moving !== 'no' && !this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.read();
      });
    }
    this.onChange();
  };

  /** The bolt changed place with nothing driving it: a hand did. A Reset also
   *  puts it back, but through a replay of the project's values. */
  private noteHandMove(next: LatchView | null): void {
    const still = (v: LatchView | null) => v !== null && v.moving === 'no' && !v.powered;
    if (!still(next)) {
      this.movedByHand = false;
      return;
    }
    if (!still(this.view) || this.view!.position === next!.position) return;
    if (isReplayingProjectValues()) return;
    this.movedByHand = true;
    clearTimeout(this.movedTimer);
    this.movedTimer = setTimeout(() => {
      this.movedByHand = false;
      this.onChange();
    }, MOVED_MS);
  }
}
