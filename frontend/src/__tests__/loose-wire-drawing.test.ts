/** A wire off its pin, as drawn: dashed, and short of the pin at its end. */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Wire } from '../types/wire';
import { looseWirePoints, looseWireTagAt } from '../components/simulator/looseWire';
import { WireRenderer } from '../components/simulator/WireRenderer';

const wire = (end: { x: number; y: number }, waypoints: { x: number; y: number }[] = []) =>
  ({
    id: 'w',
    color: '#ff0000',
    waypoints,
    start: { componentId: 'a', pinName: '1', x: 0, y: 0 },
    end: { componentId: 'b', pinName: '1', ...end },
  }) as unknown as Wire;

describe('the end of a loose wire', () => {
  it('stops short of its pin', () => {
    expect(looseWirePoints(wire({ x: 100, y: 0 })).at(-1)).toEqual({ x: 78, y: 0 });
  });

  it('goes round a corner when the last stretch is shorter than that', () => {
    expect(looseWirePoints(wire({ x: 100, y: 10 }, [{ x: 100, y: 0 }]))).toEqual([
      { x: 0, y: 0 },
      { x: 88, y: 0 },
    ]);
  });

  it('leaves half of a short wire', () => {
    expect(looseWirePoints(wire({ x: 20, y: 0 })).at(-1)).toEqual({ x: 10, y: 0 });
  });

  it('copes with a wire of no length', () => {
    expect(looseWirePoints(wire({ x: 0, y: 0 })).at(-1)).toEqual({ x: 0, y: 0 });
  });

  it('puts the tag in the middle of the longest stretch', () => {
    expect(looseWireTagAt(wire({ x: 200, y: 40 }, [{ x: 200, y: 0 }]))).toEqual({ x: 100, y: 0 });
  });
});

describe('WireRenderer', () => {
  const draw = (loose: boolean) =>
    renderToStaticMarkup(
      createElement(
        'svg',
        null,
        createElement(WireRenderer, {
          wire: wire({ x: 100, y: 0 }),
          isSelected: false,
          isHovered: false,
          loose,
        }),
      ),
    );

  it('dashes the wire and its border', () => {
    expect(draw(true).match(/stroke-dasharray="7 6"/g)).toHaveLength(2);
    expect(draw(false)).not.toContain('dasharray');
  });

  it('marks the free end and the pin it came off', () => {
    expect(draw(true)).toMatch(/<circle cx="78" cy="0"/);
    expect(draw(true)).toMatch(/<circle cx="100" cy="0" r="7" fill="none"/);
    expect(draw(false)).not.toMatch(/<circle cx="78"/);
  });
});
