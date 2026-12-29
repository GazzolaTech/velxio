// @vitest-environment jsdom
/**
 * A Run that something overtakes (lib/runActivity): the project is replaced
 * while its circuit is checked or its sketch builds, or Stop is pressed. The
 * compiler, the circuit check and the engine are stand-ins; the toolbar and
 * the stores are the app's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '../i18n';
import { EditorToolbar } from '../components/editor/EditorToolbar';
import { runEditorCommand } from '../lib/editorCommands';
import { runActivityState } from '../lib/runActivity';
import type { CompileResult } from '../services/compilation';
import type { VerificationResult } from '../simulation/verify/circuitVerifier';
import { useCompileLogsStore } from '../store/useCompileLogsStore';
import { useCompileProgressStore } from '../store/useCompileProgressStore';
import { useEditorStore } from '../store/useEditorStore';
import { useSimulatorStore } from '../store/useSimulatorStore';

/** Calls that wait for the test to answer them, oldest first. */
const calls = vi.hoisted(() => ({
  builds: [] as Array<{ resolve: (r: unknown) => void; reject: (e: Error) => void }>,
  checks: [] as Array<(r: unknown) => void>,
  holdChecks: false,
}));
vi.mock('../services/compilation', async (original) => ({
  ...(await original<typeof import('../services/compilation')>()),
  compileCode: () =>
    new Promise((resolve, reject) => {
      calls.builds.push({ resolve, reject });
    }),
}));
vi.mock('../simulation/verify/verifyFromStore', async (original) => ({
  ...(await original<typeof import('../simulation/verify/verifyFromStore')>()),
  prewarmCircuitCheckWhenNeeded: () => () => {},
  verifyCircuitFromStore: () =>
    calls.holdChecks
      ? new Promise((resolve) => {
          calls.checks.push(resolve);
        })
      : Promise.resolve(null),
}));
vi.mock('../services/metricsService', async (original) => ({
  ...(await original<typeof import('../services/metricsService')>()),
  reportRunEvent: async () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UNO = 'arduino-uno';
const OK: CompileResult = { success: true, hex_content: ':00000001FF', stdout: '', stderr: '' };
/** Another build of nothing. */
const NEW_HEX = ':00000001FF\n';
const FAILED: CompileResult = {
  success: false,
  stdout: '',
  stderr: "sketch.ino:1:1: error: 'old' was not declared in this scope",
  error: 'Compilation failed',
};

const sim = () => useSimulatorStore.getState();
const uno = () => sim().boards.find((b) => b.id === UNO)!;
const logs = () => useCompileLogsStore.getState().logs;
const buildsInFlight = () =>
  Object.values(useCompileProgressStore.getState().entries).filter((e) => e.outcome === null);
const real = { startBoard: sim().startBoard, compileBoardProgram: sim().compileBoardProgram };
const startBoard = vi.fn((id: string) => sim().updateBoard(id, { running: true }));
const compileBoardProgram = vi.fn(real.compileBoardProgram);

/** Opens a project whose one board has the same id as every other's here. */
function open(sketch: string): void {
  sim().loadProjectState({
    boards: [{ id: UNO, boardKind: 'arduino-uno', x: 0, y: 0, activeFileGroupId: `group-${UNO}` }],
    fileGroups: { [`group-${UNO}`]: [{ name: 'sketch.ino', content: sketch }] },
    components: [],
    wires: [],
    activeBoardId: UNO,
  } as never);
}

const command = (id: 'sim.run' | 'sim.stop') => act(async () => runEditorCommand(id));
const answer = (reply: () => void) => act(async () => reply());

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  calls.builds.length = 0;
  calls.checks.length = 0;
  calls.holdChecks = false;
  startBoard.mockClear();
  compileBoardProgram.mockClear();
  useCompileLogsStore.getState().clear();
  useCompileProgressStore.getState().reset();
  useSimulatorStore.setState({ startBoard, compileBoardProgram });
  useEditorStore.setState({ codeChangedSinceLastCompile: true });
  open('// one\n');
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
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
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useSimulatorStore.setState(real);
  useCompileProgressStore.getState().reset();
});

it('a Run nothing overtakes builds and starts the board', async () => {
  await command('sim.run');
  expect(calls.builds).toHaveLength(1);
  expect(runActivityState()).toBe('active');
  await answer(() => calls.builds[0]!.resolve(OK));
  expect(uno().compiledProgram).toBe(OK.hex_content);
  expect(startBoard).toHaveBeenCalledTimes(1);
  expect(runActivityState()).toBe('idle');
});

describe('another project opened meanwhile', () => {
  it('does not get the program of the old one, and its own Run is not held back', async () => {
    await command('sim.run');
    await act(async () => open('// two\n'));
    expect(runActivityState()).toBe('idle');
    expect(buildsInFlight()).toEqual([]);
    expect(host.querySelector<HTMLButtonElement>('.tb-btn-compile')!.disabled).toBe(false);

    await command('sim.run');
    expect(calls.builds).toHaveLength(2);
    // The old build ends while the new one runs, and leaves it alone.
    await answer(() => calls.builds[0]!.resolve(OK));
    expect(compileBoardProgram).not.toHaveBeenCalled();
    expect(startBoard).not.toHaveBeenCalled();
    expect(buildsInFlight()).toHaveLength(1);
    expect(host.querySelector<HTMLButtonElement>('.tb-btn-compile')!.disabled).toBe(true);

    await answer(() => calls.builds[1]!.resolve({ ...OK, hex_content: NEW_HEX }));
    expect(uno().compiledProgram).toBe(NEW_HEX);
    expect(startBoard).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['failed', () => calls.builds[0]!.resolve(FAILED)],
    ['threw', () => calls.builds[0]!.reject(new Error('the old build broke'))],
  ])('does not list the errors of an old build that %s', async (_name, end) => {
    await command('sim.run');
    await act(async () => open('// two\n'));
    const before = logs();
    await answer(end);
    expect(logs()).toEqual(before);
    expect(startBoard).not.toHaveBeenCalled();
  });

  it('is not built or judged by the circuit check of the old one', async () => {
    calls.holdChecks = true;
    await command('sim.run');
    await act(async () => open('// two\n'));
    const verdict = {
      errors: [{ code: 'short', message: 'Short circuit' }],
      warnings: [],
    } as unknown as VerificationResult;
    await answer(() => calls.checks[0]!(verdict));
    expect(logs()).toEqual([]);
    expect(calls.builds).toHaveLength(0);
  });
});

describe('Stop', () => {
  it('during the build: the program is kept and the board stays off', async () => {
    await command('sim.run');
    await command('sim.stop');
    expect(runActivityState()).toBe('stopped');
    await answer(() => calls.builds[0]!.resolve(OK));
    expect(uno().compiledProgram).toBe(OK.hex_content);
    expect(startBoard).not.toHaveBeenCalled();

    // And the next Run is as good as any.
    await command('sim.run');
    expect(startBoard).toHaveBeenCalledTimes(1);
  });

  it('during the circuit check: nothing is built', async () => {
    calls.holdChecks = true;
    await command('sim.run');
    await command('sim.stop');
    await answer(() => calls.checks[0]!(null));
    expect(calls.builds).toHaveLength(0);
    expect(startBoard).not.toHaveBeenCalled();
    expect(runActivityState()).toBe('idle');
  });
});
