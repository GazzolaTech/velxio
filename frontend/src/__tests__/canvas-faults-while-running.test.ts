// @vitest-environment jsdom
/**
 * The faults put on from the canvas while the circuit runs: a wire let loose
 * from its menu, and the power cut from a battery or from the bar.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const META_TEXT = readFileSync(resolve(process.cwd(), 'public/components-metadata.json'), 'utf-8');
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
  String(input).endsWith('/components-metadata.json')
    ? new Response(META_TEXT, { status: 200, headers: { 'content-type': 'application/json' } })
    : realFetch(input, init)) as typeof fetch;

const { SimulatorCanvas } = await import('../components/simulator/SimulatorCanvas');
const { useSimulatorStore } = await import('../store/useSimulatorStore');
const registry = (await import('../services/ComponentRegistry')).default;
await registry.loadPromise;

const WIRE = {
  id: 'w1',
  start: { componentId: 'ghost-a', pinName: '1', x: 100, y: 300 },
  end: { componentId: 'ghost-b', pinName: '1', x: 400, y: 300 },
  waypoints: [],
  color: '#00aa00',
};
const store = () => useSimulatorStore.getState();

let host: HTMLDivElement;
let root: Root;

function reset() {
  for (const id of store().boards.map((b) => b.id)) store().removeBoard(id);
  useSimulatorStore.setState({ components: [], wires: [], looseWires: [], powerCut: false });
  store().setRunning(false);
}

/** Screen point of the middle of the wire, from the canvas world's transform. */
function onWire(): { x: number; y: number } {
  const tf = (host.querySelector('.canvas-world') as HTMLElement).style.transform;
  const m = tf.match(/translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\)\s*scale\(\s*([\d.]+)\s*\)/)!;
  return { x: Number(m[1]) + 250 * Number(m[3]), y: Number(m[2]) + 300 * Number(m[3]) };
}

const click = (on: Element, at = { x: 0, y: 0 }) =>
  act(async () => {
    on.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }),
    );
  });
const clickWire = () => click(host.querySelector('.canvas-content')!, onWire());
const button = (text: string) =>
  [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === text);

beforeEach(async () => {
  reset();
  useSimulatorStore.setState({
    components: [{ id: 'bat', metadataId: 'battery-9v', x: 100, y: 500, properties: {} }],
    wires: [WIRE],
  } as never);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root.render(createElement(SimulatorCanvas)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  reset();
});

describe('a wire of a running circuit', () => {
  beforeEach(() => act(async () => store().setRunning(true)));

  it('is let loose and put back from the menu a click opens', async () => {
    await clickWire();
    expect(button('Add node here')).toHaveLength(0);
    await click(button('Disconnect wire')[0]!);
    expect(store().wires).toHaveLength(0);
    expect(store().looseWires.map((w) => w.id)).toEqual(['w1']);
    expect(host.querySelector('.wire-loose-tag')?.textContent).toBe('Loose');

    await clickWire();
    expect(button('Add to scope')).toHaveLength(0);
    await click(button('Reconnect wire')[0]!);
    expect(store().wires.map((w) => w.id)).toEqual(['w1']);
    expect(host.querySelector('.wire-loose-tag')).toBeNull();
  });

  it('is not selected by the click', async () => {
    await clickWire();
    expect(store().selectedWireId).toBeNull();
  });

  it('is left alone by the end of a pan', async () => {
    const canvas = host.querySelector('.canvas-content')!;
    await act(async () => {
      canvas.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, clientX: 5, clientY: 5, button: 1 }),
      );
    });
    await clickWire();
    expect(button('Disconnect wire')).toHaveLength(0);
  });

  it('that seats a part in a breadboard has no such menu', async () => {
    await act(async () =>
      useSimulatorStore.setState({ wires: [{ ...WIRE, bb: true }] } as never),
    );
    await clickWire();
    expect(button('Disconnect wire')).toHaveLength(0);
  });
});

describe('the power of the circuit', () => {
  const battery = () => host.querySelector('[data-component-id="bat"]')!;

  it('is cut from a battery while it runs, and restored from the bar', async () => {
    await act(async () => store().setRunning(true));
    expect(button('Cut power')).toHaveLength(1);
    await click(battery());
    // The bar's button and the menu's.
    expect(button('Cut power')).toHaveLength(2);
    await click(button('Cut power').at(-1)!);
    expect(store().powerCut).toBe(true);
    expect(host.querySelector('.canvas-power-off')?.textContent).toBe('No power');
    expect(battery().classList).toContain('velxio-power-cut');

    await click(button('Restore power')[0]!);
    expect(store().powerCut).toBe(false);
    expect(host.querySelector('.canvas-power-off')).toBeNull();
  });
});
