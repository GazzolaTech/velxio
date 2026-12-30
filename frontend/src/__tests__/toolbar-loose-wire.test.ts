// @vitest-environment jsdom
/**
 * The toolbar with a wire loose in the run: the .zip export still has the wire,
 * and Reset connects it, also on a Raspberry Pi, whose guest runs on.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';
import { EditorToolbar } from '../components/editor/EditorToolbar';
import { runEditorCommand } from '../lib/editorCommands';
import { useCompileLogsStore } from '../store/useCompileLogsStore';
import { useSimulatorStore } from '../store/useSimulatorStore';
import type { Wire } from '../types/wire';

const exported = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock('../utils/wokwiZip', async (original) => ({
  ...(await original<typeof import('../utils/wokwiZip')>()),
  exportToWokwiZip: exported,
}));
vi.mock('../simulation/verify/verifyFromStore', async (original) => ({
  ...(await original<typeof import('../simulation/verify/verifyFromStore')>()),
  prewarmCircuitCheckWhenNeeded: () => () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store = () => useSimulatorStore.getState();
const ids = (wires: readonly Wire[]) => wires.map((w) => w.id);
const wire = (id: string): Wire => ({
  id,
  start: { componentId: 'a', pinName: '1', x: 0, y: 0 },
  end: { componentId: 'b', pinName: '2', x: 10, y: 10 },
  waypoints: [],
  color: '#ff0000',
});

let host: HTMLDivElement;
let root: Root;

/** The toolbar over a project of one board, with `w1` loose. */
async function open(kind: 'arduino-uno' | 'raspberry-pi-3'): Promise<string> {
  const id = store().addBoard(kind, 0, 0);
  store().setActiveBoardId(id);
  store().setComponents(
    ['a', 'b'].map((part) => ({ id: part, metadataId: 'resistor', x: 0, y: 0, properties: {} })),
  );
  store().setWires([wire('w1'), wire('w2')]);
  store().setWireConnected('w1', false);
  await act(async () =>
    root.render(
      createElement(EditorToolbar, {
        consoleOpen: false,
        setConsoleOpen: () => {},
        compileLogs: [],
        setCompileLogs: useCompileLogsStore.getState().setLogs,
      }),
    ),
  );
  return id;
}

function clear(): void {
  for (const b of store().boards) store().removeBoard(b.id);
  store().setComponents([]);
  store().setWires([]);
}

beforeEach(() => {
  clear();
  exported.mockClear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  clear();
});

it('exports the loose wire in its place', async () => {
  await open('arduino-uno');
  await act(async () => runEditorCommand('project.export'));
  expect(exported).toHaveBeenCalledTimes(1);
  expect(ids(exported.mock.calls[0]![2] as Wire[])).toEqual(['w1', 'w2']);
});

it('Reset connects it with a Raspberry Pi that runs on', async () => {
  const pi = await open('raspberry-pi-3');
  await act(async () => store().updateBoard(pi, { running: true, piBooted: true }));
  await act(async () => runEditorCommand('sim.resetBoard'));
  expect(store().looseWires).toEqual([]);
  expect(ids(store().wires)).toEqual(['w1', 'w2']);
  expect(store().boards[0]).toMatchObject({ running: true, piBooted: true });
});
