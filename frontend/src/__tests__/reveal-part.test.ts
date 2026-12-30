/** The canvas moving for a part to show above the panel along the bottom. */
import { describe, expect, it } from 'vitest';
import { revealShift } from '../components/simulator/revealPart';

const free = { top: 100, bottom: 400 };

describe('revealShift', () => {
  it('leaves a part that shows where it is', () => {
    expect(revealShift({ top: 100, bottom: 200 }, free)).toBe(0);
  });

  it('centres a part under the panel, or above the canvas', () => {
    expect(revealShift({ top: 450, bottom: 550 }, free)).toBe(-250);
    expect(revealShift({ top: 0, bottom: 100 }, free)).toBe(200);
  });

  it('shows the top of a part taller than the room there is', () => {
    expect(revealShift({ top: 300, bottom: 700 }, free)).toBe(-200);
  });
});
