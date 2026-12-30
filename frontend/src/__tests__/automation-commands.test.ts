// @vitest-environment jsdom
/**
 * The commands an external agent runs in the open tab (lib/automationCommands).
 *
 * The clock is a fake that only moves once the code under test has nothing
 * left to do but sleep, and then to the first sleep that ends, so the tests say
 * exactly how much real time and how much guest time went by. A sleep that is
 * cancelled before that (the limit on a question already answered) takes none.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutomationError,
  createAutomationCommands,
  createBrowserHost,
  keptLength,
  type AutomationActResult,
  type AutomationCommands,
  type AutomationControlState,
  type AutomationHost,
  type AutomationState,
} from '../lib/automationCommands';
import type { RunActivityState } from '../lib/runActivity';
import { attachLatch } from '../simulation/latch/latchRuntime';
import { registerSensorUpdate, unregisterSensorUpdate } from '../simulation/SensorUpdateRegistry';
import { useCompileLogsStore } from '../store/useCompileLogsStore';
import { useCompileProgressStore } from '../store/useCompileProgressStore';
import { useElectricalStore } from '../store/useElectricalStore';
import { replayProjectSensorValuesOnAttach, useSimulatorStore } from '../store/useSimulatorStore';
import { CIRCUIT_CHECK_TARGET, type CompilationLog } from '../utils/compilationLogger';
import type { BoardInstance, BoardKind } from '../types/board';

type Props = Record<string, unknown>;

const BOARD = 'board1';

function setBoard(kind: BoardKind, patch: Partial<BoardInstance> = {}): void {
  const board: BoardInstance = {
    id: BOARD,
    boardKind: kind,
    x: 0,
    y: 0,
    running: true,
    compiledProgram: null,
    serialOutput: '',
    serialBaudRate: 0,
    serialMonitorOpen: false,
    activeFileGroupId: 'group-board1',
    languageMode: 'arduino',
    ...patch,
  };
  useSimulatorStore.setState({ boards: [board], activeBoardId: BOARD });
}

function patchBoard(patch: Partial<BoardInstance>): void {
  useSimulatorStore.setState((s) => ({ boards: s.boards.map((b) => ({ ...b, ...patch })) }));
}

/** What a part's element was told, with the guest and real time it was at. */
interface Told {
  id: string;
  type: string;
  detail: unknown;
  guest: number;
  real: number;
}

let real = 0;
let guest = 0;
/** Guest ms per real ms. */
let speed = 1;
let visible = true;
/** What the toolbar has under way. */
let toolbar: RunActivityState = 'idle';
let onTick: () => void = () => {};
let told: Told[] = [];
let ran: string[] = [];

/** Puts a part on the canvas; `props` are both its project and its element's. */
function addPart(id: string, metadataId: string, props: Props = {}, element: Props = props): HTMLElement {
  useSimulatorStore.setState((s) => ({
    components: [...s.components, { id, metadataId, x: 0, y: 0, properties: props }],
  }));
  const el = document.createElement('div');
  el.id = id;
  Object.assign(el, element);
  for (const type of ['button-press', 'button-release', 'change', 'input']) {
    el.addEventListener(type, (e) =>
      told.push({ id, type, detail: (e as CustomEvent).detail ?? null, guest, real }),
    );
  }
  document.body.appendChild(el);
  return el;
}

interface Sleeper {
  until: number;
  wake: () => void;
}
let sleepers: Sleeper[] = [];
let ticking = false;

/** Ends the first sleep due, after whatever is still to run has run. */
function tick(): void {
  if (ticking) return;
  ticking = true;
  setTimeout(() => {
    ticking = false;
    if (sleepers.length === 0) return;
    const next = sleepers.reduce((a, b) => (b.until < a.until ? b : a));
    const ms = next.until - real;
    real = next.until;
    guest += ms * speed;
    onTick();
    // Unless what just happened cancelled it.
    if (sleepers.includes(next)) next.wake();
    if (sleepers.length > 0) tick();
  }, 0);
}

const fakeSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const onAbort = () => {
      sleepers = sleepers.filter((x) => x !== sleeper);
      reject(new AutomationError('timeout', 'cancelled'));
    };
    const sleeper: Sleeper = {
      until: real + ms,
      wake: () => {
        sleepers = sleepers.filter((x) => x !== sleeper);
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort);
    sleepers.push(sleeper);
    tick();
  });

function makeHost(overrides: Partial<AutomationHost> = {}): Partial<AutomationHost> {
  return {
    clock: {
      now: () => real,
      sleep: fakeSleep,
      dispose: () => {},
    },
    isVisible: () => visible,
    editorReady: () => true,
    runCommand: (id) => ran.push(id),
    runActivity: () => toolbar,
    boardClockMs: () => guest,
    runsOnServer: (b) => b.boardKind === 'esp32',
    hasWork: () => true,
    validateProject: async () => {},
    importProject: async () => {},
    afterRender: async () => {},
    ...overrides,
  };
}

const makeCommands = (
  overrides: Partial<AutomationHost> = {},
  confirmLoad: (signal: AbortSignal) => Promise<boolean> = async () => true,
): AutomationCommands => createAutomationCommands({ confirmLoad, host: makeHost(overrides) });

const options = (timeoutMs = 50_000) => ({ signal: new AbortController().signal, timeoutMs });

const act = (steps: unknown[], commands = makeCommands(), opts = options()) =>
  commands.execute('act', { steps }, opts) as Promise<AutomationActResult>;

const read = async (params: Props = {}) =>
  (await makeCommands().execute('read', params, options())) as AutomationState;

async function failure(promise: Promise<unknown>): Promise<AutomationError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(AutomationError);
    return err as AutomationError;
  }
  throw new Error('expected the command to fail');
}

const errorLog = (message: string, target?: CompilationLog['target']): CompilationLog => ({
  timestamp: new Date(),
  type: 'error',
  message,
  target,
});

beforeEach(() => {
  real = 0;
  guest = 0;
  sleepers = [];
  speed = 1;
  visible = true;
  toolbar = 'idle';
  onTick = () => {};
  told = [];
  ran = [];
  document.body.innerHTML = '';
  // As a project load does: the live sensor values kept for the last test's
  // parts go with them, and the next part of the same id starts with none.
  useSimulatorStore.getState().setComponents([]);
  useSimulatorStore.setState({
    boards: [],
    activeBoardId: null,
    wires: [],
    looseWires: [],
    powerCut: false,
    boardsWithoutPower: [],
    burntComponents: new Set<string>(),
  });
  useCompileLogsStore.getState().clear();
  useCompileProgressStore.getState().reset();
  useElectricalStore.getState().setPaused(false);
});

describe('press', () => {
  it('counts the hold on the guest clock, not on the wall', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    speed = 0.25;
    await act([{ do: 'press', component_id: 'btn1', hold_ms: 150 }]);

    const [down, up] = told;
    expect(told.map((t) => t.type)).toEqual(['button-press', 'button-release']);
    expect(up!.guest - down!.guest).toBeGreaterThanOrEqual(150);
    expect(up!.guest - down!.guest).toBeLessThan(160);
    expect(up!.real - down!.real).toBeGreaterThanOrEqual(600);
  });

  it.each([
    ['150 ms on a board with a clock of its own', 'arduino-uno', () => guest, {}, 150],
    ['250 ms on a board with none', 'esp32', () => null, {}, 250],
    ['what the agent says on a board with none', 'esp32', () => null, { hold_ms: 150 }, 150],
    ['what the agent says on a board with a clock', 'arduino-uno', () => guest, { hold_ms: 250 }, 250],
  ] as Array<[string, BoardKind, () => number | null, Props, number]>)(
    'holds for %s',
    async (_name, kind, boardClockMs, given, expected) => {
      setBoard(kind);
      addPart('btn1', 'pushbutton');
      await act([{ do: 'press', component_id: 'btn1', ...given }], makeCommands({ boardClockMs }));
      expect(told.map((t) => t.type)).toEqual(['button-press', 'button-release']);
      expect(told[1]!.real - told[0]!.real).toBe(expected);
    },
  );

  it("an ESP32 on QEMU has no clock of its own: the page's is not taken for one", () => {
    const { addBoard, removeBoard } = useSimulatorStore.getState();
    const { boardClockMs } = createBrowserHost();
    const esp32 = addBoard('esp32', 0, 0);
    const uno = addBoard('arduino-uno', 0, 0);
    try {
      expect(boardClockMs(esp32)).toBeNull();
      expect(boardClockMs(uno)).toBeTypeOf('number');
    } finally {
      removeBoard(esp32);
      removeBoard(uno);
    }
  });

  it('types 64 keys with the default times on a board with no clock, within the default limit', async () => {
    setBoard('esp32');
    addPart('pad', 'membrane-keypad');
    await act(
      [{ do: 'press', component_id: 'pad', keys: '1'.repeat(64) }],
      makeCommands({ boardClockMs: () => null }),
    );
    expect(told).toHaveLength(128);
    expect(real).toBe(64 * 250 + 63 * 150);
  });

  it('gives up, and lets go, when the guest clock stands still', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    speed = 0;
    const err = await failure(act([{ do: 'press', component_id: 'btn1' }]));
    expect(err.code).toBe('timeout');
    expect(told.map((t) => t.type)).toEqual(['button-press', 'button-release']);
  });

  it('a clock that goes back is a reboot: the time already held still counts', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    let rebooted = false;
    onTick = () => {
      if (rebooted || guest < 100) return;
      rebooted = true;
      guest = 0;
    };
    await act([{ do: 'press', component_id: 'btn1', hold_ms: 150 }]);
    expect(told[1]!.real).toBeLessThan(200);
  });

  it('lets go at once when the command is cancelled', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    const controller = new AbortController();
    let typesRightAfterAbort: string[] = [];
    onTick = () => {
      if (real < 50 || controller.signal.aborted) return;
      controller.abort();
      typesRightAfterAbort = told.map((t) => t.type);
    };
    await failure(
      act(
        [
          { do: 'press', component_id: 'btn1', hold_ms: 5000 },
          { do: 'press', component_id: 'btn1' },
        ],
        makeCommands(),
        { signal: controller.signal, timeoutMs: 50_000 },
      ),
    );
    expect(typesRightAfterAbort).toEqual(['button-press', 'button-release']);
    // Released once, and the next step never ran.
    expect(told).toHaveLength(2);
  });

  it('lets go when the board stops under it', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    onTick = () => patchBoard({ running: false });
    const err = await failure(act([{ do: 'press', component_id: 'btn1' }]));
    expect(err.code).toBe('not_running');
    expect(told.map((t) => t.type)).toEqual(['button-press', 'button-release']);
  });

  it('leaves a gap between two presses in a row', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    await act([
      { do: 'press', component_id: 'btn1', gap_ms: 80 },
      { do: 'press', component_id: 'btn1', gap_ms: 80 },
    ]);
    expect(told[2]!.guest - told[1]!.guest).toBeGreaterThanOrEqual(80);
  });

  it('types on a keypad by row and column', async () => {
    setBoard('arduino-uno');
    addPart('pad', 'membrane-keypad');
    await act([{ do: 'press', component_id: 'pad', keys: '1#a' }]);
    expect(told.filter((t) => t.type === 'button-press').map((t) => t.detail)).toEqual([
      { key: '1', row: 0, column: 0 },
      { key: '#', row: 3, column: 2 },
      { key: 'A', row: 0, column: 3 },
    ]);
  });

  it('a three-column keypad has no fourth column, and nothing is pressed for a bad key', async () => {
    setBoard('arduino-uno');
    addPart('pad', 'membrane-keypad', { columns: '3' });
    const err = await failure(act([{ do: 'press', component_id: 'pad', keys: '1A' }]));
    expect(err.code).toBe('invalid_value');
    expect(told).toEqual([]);
    expect((await read()).components[0]!.keys).toEqual([
      '1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#',
    ]);
  });

  it('needs a running board', async () => {
    setBoard('arduino-uno', { running: false });
    addPart('btn1', 'pushbutton');
    expect((await failure(act([{ do: 'press', component_id: 'btn1' }]))).code).toBe('not_running');
    expect(told).toEqual([]);
  });
});

describe('set', () => {
  beforeEach(() => setBoard('arduino-uno'));

  it('slides a switch', async () => {
    const el = addPart('sw1', 'slide-switch', { value: 0 });
    await act([{ do: 'set', component_id: 'sw1', control: 'value', value: 1 }]);
    expect((el as unknown as Props).value).toBe(1);
    expect(told.map((t) => t.type)).toEqual(['change']);
  });

  it('flips one lever of a DIP switch in a new array', async () => {
    const values = [1, 0, 0, 0, 0, 0, 0, 0];
    const el = addPart('dip', 'dip-switch-8', { values });
    await act([{ do: 'set', component_id: 'dip', control: '3', value: 1 }]);
    expect((el as unknown as Props).values).toEqual([1, 0, 1, 0, 0, 0, 0, 0]);
    expect(values[2]).toBe(0);
  });

  it('turns a potentiometer inside its own range', async () => {
    const el = addPart('pot', 'potentiometer', { min: 0, max: 100, value: 5 });
    await act([{ do: 'set', component_id: 'pot', control: 'value', value: 40 }]);
    expect((el as unknown as Props).value).toBe(40);
    expect(told.map((t) => t.type)).toEqual(['input']);
    const err = await failure(act([{ do: 'set', component_id: 'pot', control: 'value', value: 101 }]));
    expect(err.code).toBe('invalid_value');
  });

  it('feeds a sensor, and refuses a value out of range or a part nobody listens to', async () => {
    addPart('dht1', 'dht22');
    const step = (value: number) => [
      { do: 'set', component_id: 'dht1', control: 'temperature', value },
    ];
    expect((await failure(act(step(31)))).code).toBe('not_ready');

    const heard = vi.fn();
    registerSensorUpdate('dht1', heard);
    try {
      await act(step(31));
      expect(heard).toHaveBeenCalledWith({ temperature: 31 });
      const { controls } = (await read()).components[0]!;
      expect(controls.find((c) => c.name === 'temperature')?.value).toBe(31);

      expect((await failure(act(step(5000)))).code).toBe('invalid_value');
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      unregisterSensorUpdate('dht1');
    }
  });

  it('keeps a sensor value set before the first run when the part attaches anew', async () => {
    patchBoard({ running: false });
    addPart('dht1', 'dht22', { temperature: '20' });
    registerSensorUpdate('dht1', () => {});
    try {
      await act([{ do: 'set', component_id: 'dht1', control: 'temperature', value: 31 }]);
      // What DynamicComponent does when a new program is loaded.
      unregisterSensorUpdate('dht1');
      const heard = vi.fn();
      registerSensorUpdate('dht1', heard);
      replayProjectSensorValuesOnAttach('dht1');
      expect(heard).toHaveBeenCalledWith({ temperature: 31, humidity: 50 });
      const { controls } = (await read()).components[0]!;
      expect(controls.find((c) => c.name === 'temperature')?.value).toBe(31);

      // The project's own value is not lost: Reset brings it back.
      useSimulatorStore.getState().resetBoard(BOARD);
      expect(useSimulatorStore.getState().components[0]!.properties.temperature).toBe('20');
    } finally {
      unregisterSensorUpdate('dht1');
    }
  });

  it('jams a latch and moves it by hand, but not against its motor, and writes nothing in the project', async () => {
    addPart('latch1', 'motorized-latch');
    const detach = attachLatch('latch1');
    const set = (control: string, value: number) =>
      act([{ do: 'set', component_id: 'latch1', control, value }]);
    try {
      await set('position', 70);
      await set('jam', 2);
      const [latch] = (await read()).components;
      expect(latch!.state).toEqual({
        kind: 'latch', mode: 'two-way', position: 70, moving: 'no', stalled: false,
        current_ma: 0, peak_ma: 0, limit_open: false, limit_locked: false, jam: 'stuck',
        limit_faults: { open: 'none', locked: 'none' },
      });
      expect(useSimulatorStore.getState().components[0]!.properties).toEqual({});

      useElectricalStore.setState({
        pinNetMap: new Map([['latch1:M+', 'n0'], ['latch1:M-', '0']]),
        nodeVoltages: { n0: 6 },
        branchCurrents: { v_latch1_mot: 0.15 },
        window: undefined,
      });
      const err = await failure(set('position', 0));
      expect(err.code).toBe('unsupported_action');
      expect(err.message).toContain('energized');
      await set('jam', 0);
    } finally {
      detach();
      useElectricalStore.getState().reset();
    }
  });

  it('refuses a part with nothing to set, and one that is not there', async () => {
    addPart('r1', 'resistor');
    const set = (id: string) => act([{ do: 'set', component_id: id, control: 'value', value: 1 }]);
    expect((await failure(set('r1'))).code).toBe('unsupported_action');
    expect((await failure(set('nope'))).code).toBe('component_not_found');
  });
});

describe('read', () => {
  const lcd = (text: string, size = 32) =>
    Uint8Array.from({ length: size }, (_, i) => text.charCodeAt(i) || 0x20);

  it('reads an LCD as lines of text', async () => {
    addPart('lcd1', 'lcd1602-i2c', {}, { characters: lcd('Senha:          25\xdfC') });
    expect((await read()).components[0]!.state).toEqual({ kind: 'text', lines: ['Senha:', '25°C'] });
  });

  it('reads LEDs, burnt ones included', async () => {
    addPart('led1', 'led', {}, { value: true, brightness: 0.8 });
    addPart('led2', 'led', {}, { value: true, brightness: 1 });
    addPart('rgb', 'rgb-led', {}, { ledRed: 0, ledGreen: 0.5, ledBlue: 0 });
    useSimulatorStore.setState({ burntComponents: new Set(['led2']) });
    const states = (await read()).components.map((c) => c.state);
    expect(states).toEqual([
      { kind: 'led', on: true, brightness: 0.8, burnt: false },
      { kind: 'led', on: false, brightness: 0, burnt: true },
      { kind: 'rgb', on: true, red: 0, green: 0.5, blue: 0, burnt: false },
    ]);
  });

  it('decodes a 7-segment display', async () => {
    const one = [0, 1, 1, 0, 0, 0, 0, 1];
    const two = [1, 1, 0, 1, 1, 0, 1, 0];
    addPart('seg', '7segment', {}, { values: [...one, ...two] });
    expect((await read()).components[0]!.state).toMatchObject({ kind: '7segment', text: '1.2' });
  });

  it('reads what a DRV8833 does from the voltages of its pins', async () => {
    addPart('drv1', 'motor-driver-drv8833');
    const pins = { EEP: 5, IN1: 5, IN2: 0, OUT1: 5.9, OUT2: 0.1, VCC: 6 };
    useElectricalStore.setState({
      pinNetMap: new Map(Object.keys(pins).map((pin) => [`drv1:${pin}`, pin])),
      nodeVoltages: pins,
      window: undefined,
    });
    expect((await read()).components[0]!.state).toEqual({
      kind: 'motor-driver', awake: true, bridge_a: 'forward', bridge_b: 'coast', fault: false,
    });
    useElectricalStore.getState().reset();
  });

  it('says a graphic display cannot be read', async () => {
    addPart('oled', 'ssd1306');
    expect((await read()).components[0]!.state).toEqual({ kind: 'graphic', readable: false });
  });

  it('gives the serial output from a cursor, and starts over when the buffer shrank', async () => {
    setBoard('arduino-uno', { serialOutput: 'hello world' });
    const serial = async (since: number | null) =>
      (await read({ serial_since: since })).boards[0]!.serial;
    expect(await serial(6)).toEqual({ text: 'world', from: 6, next: 11, truncated: false });
    expect(await serial(500)).toEqual({ text: 'hello world', from: 0, next: 11, truncated: false });

    patchBoard({ serialOutput: 'x'.repeat(10_000) });
    const long = await serial(null);
    expect(long).toMatchObject({ from: 10_000 - 8192, next: 10_000, truncated: true });
    expect(long.text).toHaveLength(8192);
  });

  it('works in a hidden tab, and filters by id', async () => {
    setBoard('arduino-uno');
    addPart('led1', 'led');
    addPart('led2', 'led');
    visible = false;
    const state = await read({ component_ids: ['led2'] });
    expect(state.visible).toBe(false);
    expect(state.components.map((c) => c.id)).toEqual(['led2']);
    expect((await failure(read({ component_ids: ['x'] }))).code).toBe('component_not_found');
  });
});

describe('wait', () => {
  const waitSerial = (contains: string) => ({
    do: 'wait',
    for: { type: 'serial', contains },
    timeout_ms: 1000,
  });

  it('hears serial output that was cleared before the wait began', async () => {
    setBoard('arduino-uno', { serialOutput: 'boot\n' });
    onTick = () => {
      if (real === 10) patchBoard({ serialOutput: 'boot\nOK\n' });
      if (real === 20) patchBoard({ serialOutput: '' });
      if (real === 30) patchBoard({ serialOutput: 'later\n' });
    };
    const { steps } = await act([{ do: 'pause', ms: 100 }, waitSerial('OK'), waitSerial('later')]);
    expect(steps.map((s) => s.ok)).toEqual([true, true, true]);
  });

  it('does not take output from before the command', async () => {
    setBoard('arduino-uno', { serialOutput: 'OK\n' });
    const err = await failure(act([waitSerial('OK')]));
    expect(err.code).toBe('wait_timeout');
    expect(err.details).toMatchObject({ failed_step: 0, steps: [{ index: 0, ok: false }] });
    expect((err.details.state as AutomationState).phase).toBe('running');
  });

  it('tells a cut buffer from a cleared one', () => {
    const before = 'a line long enough to know again\nand one more\n';
    expect(keptLength(before, before + 'new')).toBe(before.length);
    expect(keptLength(before, before.slice(5) + 'new')).toBe(before.length - 5);
    expect(keptLength(before, 'something else entirely\n')).toBe(0);
    expect(keptLength('x\nOK\n', 'OK\n')).toBe(0);
  });

  it('waits for text on a display and for an LED', async () => {
    setBoard('arduino-uno');
    const lcd = addPart('lcd1', 'lcd1602', {}, { characters: new Uint8Array(32) });
    const led = addPart('led1', 'led', {}, { value: false });
    onTick = () => {
      if (real < 100) return;
      const characters = Uint8Array.from({ length: 32 }, (_, i) => 'ABERTO'.charCodeAt(i) || 0x20);
      Object.assign(lcd, { characters });
      Object.assign(led, { value: true });
    };
    const { steps } = await act([
      { do: 'wait', for: { type: 'display', component_id: 'lcd1', contains: 'ABERTO' } },
      { do: 'wait', for: { type: 'led', component_id: 'led1', on: true } },
    ]);
    expect(steps[0]!.elapsed_ms).toBeGreaterThanOrEqual(100);
    expect(steps[1]!.ok).toBe(true);
  });
});

describe('act', () => {
  it('stops at the step that fails and reports what was done', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    const err = await failure(
      act([
        { do: 'press', component_id: 'btn1' },
        { do: 'press', component_id: 'gone' },
        { do: 'press', component_id: 'btn1' },
      ]),
    );
    expect(err.details).toMatchObject({
      failed_step: 1,
      steps: [
        { index: 0, ok: true },
        { index: 1, ok: false },
      ],
    });
    expect(told).toHaveLength(2);
  });

  it('checks every step before the first one runs', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    const err = await failure(
      act([
        { do: 'press', component_id: 'btn1' },
        { do: 'press', component_id: 'btn1', hold_ms: 5 },
      ]),
    );
    expect(err.code).toBe('invalid_request');
    expect(told).toEqual([]);
  });

  it('in a hidden tab, refuses an engine of the browser and goes on with a server one', async () => {
    addPart('btn1', 'pushbutton');
    visible = false;
    const press = () => act([{ do: 'press', component_id: 'btn1' }]);

    expect((await failure(press())).code).toBe('tab_hidden'); // no board
    setBoard('arduino-uno');
    expect((await failure(press())).code).toBe('tab_hidden');
    expect(told).toEqual([]);

    setBoard('esp32');
    await press();
    expect(told).toHaveLength(2);
  });

  it('lets go of the button when the tab is hidden during the press', async () => {
    setBoard('arduino-uno');
    addPart('btn1', 'pushbutton');
    onTick = () => {
      visible = false;
    };
    const err = await failure(act([{ do: 'press', component_id: 'btn1' }]));
    expect(err.code).toBe('tab_hidden');
    expect(told.map((t) => t.type)).toEqual(['button-press', 'button-release']);
  });
});

describe('faults', () => {
  const end = (componentId: string, pinName: string) => ({ componentId, pinName, x: 0, y: 0 });
  /** An Uno runs in the tab: no socket is opened for it. */
  function unoWithWires(): string {
    const id = useSimulatorStore.getState().addBoard('arduino-uno', 0, 0);
    useSimulatorStore.setState((s) => ({
      activeBoardId: id,
      boards: s.boards.map((b) => ({ ...b, running: true })),
      wires: [
        { id: 'w1', start: end(id, '13'), end: end('led1', 'A'), waypoints: [], color: 'red' },
        { id: 'w2', start: end('x', '1'), end: end('bb1', 'a1'), waypoints: [], color: 'red', bb: true },
      ] as never,
    }));
    return id;
  }

  it('disconnects a wire and says which', async () => {
    const id = unoWithWires();
    try {
      const { state } = await act([{ do: 'wire', wire_id: 'w1', connected: false }]);
      expect(state.loose_wires).toEqual([{ id: 'w1', from: `${id}:13`, to: 'led1:A' }]);
      const wire = (wire_id: string) => act([{ do: 'wire', wire_id, connected: false }]);
      expect((await failure(wire('w2'))).code).toBe('unsupported_action');
      expect((await failure(wire('nope'))).code).toBe('component_not_found');
      const back = await act([{ do: 'wire', wire_id: 'w1', connected: true }]);
      expect(back.state.loose_wires).toEqual([]);
    } finally {
      useSimulatorStore.getState().removeBoard(id);
    }
  });

  it('with the power cut refuses a key and the serial port, and a wait outlasts the cut', async () => {
    const id = unoWithWires();
    addPart('btn1', 'pushbutton');
    const { setProjectPower } = useSimulatorStore.getState();
    try {
      const { state } = await act([{ do: 'power', on: false }]);
      expect(state).toMatchObject({ power: 'off', phase: 'stopped' });
      for (const step of [
        { do: 'press', component_id: 'btn1' },
        { do: 'serial', text: 'x' },
      ]) {
        const err = await failure(act([step]));
        expect(err.code).toBe('not_running');
        expect(err.message).toContain('power is cut');
      }
      const started = real;
      let restored = false;
      onTick = () => {
        if (restored || real - started < 4000) return;
        restored = true;
        setProjectPower(true);
      };
      const { state: after } = await act([
        { do: 'pause', ms: 100 },
        { do: 'wait', for: { type: 'serial', contains: 'Power restored' }, timeout_ms: 8000 },
      ]);
      expect(after.power).toBe('on');
      expect(after.boards[0]!.running).toBe(true);
    } finally {
      useSimulatorStore.getState().removeBoard(id);
    }
  });

  it('a pause outlasts a cut in the middle of it, and a key press does not', async () => {
    const id = unoWithWires();
    addPart('btn1', 'pushbutton');
    const { setProjectPower } = useSimulatorStore.getState();
    const cutAt = (at: number) => () => {
      if (real >= at && !useSimulatorStore.getState().powerCut) setProjectPower(false);
    };
    try {
      onTick = cutAt(real + 100);
      const started = real;
      await act([{ do: 'pause', ms: 1000 }]);
      expect(real - started).toBeGreaterThanOrEqual(1000);
      expect(useSimulatorStore.getState().powerCut).toBe(true);

      setProjectPower(true);
      onTick = cutAt(real + 10);
      const err = await failure(act([{ do: 'press', component_id: 'btn1', hold_ms: 500 }]));
      expect(err.code).toBe('not_running');
    } finally {
      useSimulatorStore.getState().removeBoard(id);
    }
  });

  it('waits for the latch to be somewhere', async () => {
    setBoard('arduino-uno');
    addPart('latch1', 'motorized-latch');
    addPart('btn1', 'pushbutton');
    const detach = attachLatch('latch1');
    const waitAt = (component_id: string, at: string) =>
      act([{ do: 'wait', for: { type: 'latch', component_id, at }, timeout_ms: 100 }]);
    try {
      await waitAt('latch1', 'open');
      expect((await failure(waitAt('latch1', 'locked'))).code).toBe('wait_timeout');
      await act([{ do: 'set', component_id: 'latch1', control: 'position', value: 50 }]);
      await waitAt('latch1', 'between');
      expect((await failure(waitAt('btn1', 'open'))).code).toBe('unsupported_action');
      expect((await failure(waitAt('latch1', 'ajar'))).code).toBe('invalid_request');
    } finally {
      detach();
    }
  });
});

describe('control', () => {
  const control = (action: string, timeoutMs = 50_000, commands = makeCommands()) =>
    commands.execute('control', { action }, options(timeoutMs)) as Promise<AutomationControlState>;

  it('does not run what already runs', async () => {
    setBoard('arduino-uno');
    expect((await control('run')).phase).toBe('running');
    expect(ran).toEqual([]);
  });

  it('runs until the board starts', async () => {
    setBoard('arduino-uno', { running: false });
    onTick = () => {
      if (real >= 500) patchBoard({ running: true });
    };
    expect((await control('run')).phase).toBe('running');
    expect(ran).toEqual(['sim.run']);
  });

  it('a compile that outlasts the command is reported, and a second run only waits for it', async () => {
    setBoard('arduino-uno', { running: false });
    const commands = makeCommands();
    onTick = () => {
      if (real === 50) useCompileProgressStore.getState().begin(BOARD, 'Uno');
    };
    expect((await control('run', 2000, commands)).phase).toBe('compiling');

    onTick = () => patchBoard({ running: true });
    expect((await control('run', 2000, commands)).phase).toBe('running');
    expect(ran).toEqual(['sim.run']);
  });

  it('presses Run again after a run that started and stopped between commands', async () => {
    setBoard('arduino-uno', { running: false });
    const commands = makeCommands();
    expect((await control('run', 1000, commands)).phase).toBe('compiling');
    patchBoard({ running: true });
    patchBoard({ running: false });
    onTick = () => patchBoard({ running: true });
    expect((await control('run', 1000, commands)).phase).toBe('running');
    expect(ran).toEqual(['sim.run', 'sim.run']);
  });

  it('reports a compile error, and not one of an earlier build', async () => {
    setBoard('arduino-uno', { running: false });
    useCompileLogsStore.getState().appendLogs([errorLog('old')]);
    onTick = () => {
      if (real === 1000) useCompileLogsStore.getState().setLogs([errorLog("';' expected")]);
    };
    const err = await failure(control('run'));
    expect(err.code).toBe('compile_failed');
    expect(real).toBeGreaterThanOrEqual(2000);
    expect(err.details).toMatchObject({
      phase: 'stopped',
      errors: [{ source: 'compile', message: "';' expected" }],
    });
  });

  it('a chip that failed is not the end while the toolbar still builds another', async () => {
    setBoard('arduino-uno', { running: false });
    onTick = () => {
      if (real === 100) toolbar = 'active';
      if (real === 200) useCompileLogsStore.getState().appendLogs([errorLog('chip A failed')]);
      if (real === 5000) {
        toolbar = 'idle';
        patchBoard({ running: true });
      }
    };
    expect((await control('run')).phase).toBe('running');

    // With nothing left to build, the same error is the outcome.
    patchBoard({ running: false });
    const from = real;
    onTick = () => {
      if (real === from + 100) toolbar = 'active';
      if (real === from + 200) useCompileLogsStore.getState().appendLogs([errorLog('chip A failed')]);
      if (real === from + 3000) toolbar = 'idle';
    };
    expect((await failure(control('run'))).code).toBe('compile_failed');
    expect(real - from).toBeGreaterThanOrEqual(3900);
  });

  it('a stop during a build answers stopped, and the next run waits for the build', async () => {
    setBoard('arduino-uno', { running: false });
    const commands = makeCommands({
      runCommand: (id) => {
        ran.push(id);
        toolbar = id === 'sim.stop' ? 'stopped' : 'active';
      },
    });
    useCompileProgressStore.getState().begin(BOARD, 'Uno');
    toolbar = 'active';
    expect((await control('stop', 1000, commands)).phase).toBe('stopped');

    const from = real;
    onTick = () => {
      if (real === from + 500) {
        useCompileProgressStore.getState().finish(BOARD, 'success');
        toolbar = 'idle';
      }
      if (ran.at(-1) === 'sim.run') patchBoard({ running: true });
    };
    expect((await control('run', 5000, commands)).phase).toBe('running');
    expect(ran).toEqual(['sim.stop', 'sim.run']);
    expect(real - from).toBeGreaterThanOrEqual(500);
  });

  it('a stop also ends a run that has shown nothing yet', async () => {
    setBoard('arduino-uno', { running: false });
    const commands = makeCommands();
    expect((await control('run', 1000, commands)).phase).toBe('compiling');
    expect((await control('stop', 1000, commands)).phase).toBe('stopped');
  });

  it('reports a run the circuit check stopped', async () => {
    setBoard('arduino-uno', { running: false });
    onTick = () => {
      if (real === 100) {
        useCompileLogsStore.getState().appendLogs([errorLog('Short circuit', CIRCUIT_CHECK_TARGET)]);
      }
    };
    const err = await failure(control('run'));
    expect(err.code).toBe('circuit_blocked');
    expect(err.details).toMatchObject({ errors: [{ source: 'circuit', message: 'Short circuit' }] });
  });

  it('a hidden tab cannot run an engine of the browser', async () => {
    setBoard('arduino-uno', { running: false });
    visible = false;
    expect((await failure(control('run'))).code).toBe('tab_hidden');
    expect(ran).toEqual([]);
  });

  it('stops and resets through the toolbar', async () => {
    setBoard('arduino-uno');
    await control('stop');
    await control('reset');
    expect(ran).toEqual(['sim.stop', 'sim.resetBoard']);
  });

  it('needs the editor', async () => {
    const commands = makeCommands({ editorReady: () => false });
    expect((await failure(control('stop', 1000, commands))).code).toBe('editor_not_ready');
  });
});

describe('load', () => {
  const vlx = { format: 'velxio-project' };
  const load = (commands: AutomationCommands, opts = options()) =>
    commands.execute('load', { vlx }, opts) as Promise<AutomationState>;

  it('asks once per session, and waits for the parts to be drawn', async () => {
    const confirmLoad = vi.fn(async () => true);
    const importProject = vi.fn(async () => {
      document.body.innerHTML = '';
      useSimulatorStore.setState({
        components: [{ id: 'led9', metadataId: 'led', x: 0, y: 0, properties: {} }],
      });
    });
    onTick = () => {
      if (real < 300 || document.getElementById('led9')) return;
      const el = document.createElement('div');
      el.id = 'led9';
      document.body.appendChild(el);
    };
    const commands = makeCommands({ importProject }, confirmLoad);
    const state = await load(commands);
    expect(state.components.map((c) => c.id)).toEqual(['led9']);
    expect(real).toBeGreaterThanOrEqual(300);

    await load(commands);
    expect(importProject).toHaveBeenCalledTimes(2);
    expect(confirmLoad).toHaveBeenCalledTimes(1);
  });

  it('changes nothing when the user declines, and asks again the next time', async () => {
    const importProject = vi.fn(async () => {});
    const confirmLoad = vi.fn(async () => false);
    const commands = makeCommands({ importProject }, confirmLoad);
    expect((await failure(load(commands))).code).toBe('user_declined');
    expect((await failure(load(commands))).code).toBe('user_declined');
    expect(confirmLoad).toHaveBeenCalledTimes(2);
    expect(importProject).not.toHaveBeenCalled();
  });

  it('a question nobody answers ends with the command, and replaces nothing', async () => {
    const importProject = vi.fn(async () => {});
    const asked: AbortSignal[] = [];
    const commands = makeCommands({ importProject }, (signal) => {
      asked.push(signal);
      return new Promise<boolean>(() => {});
    });
    expect((await failure(load(commands))).code).toBe('timeout');
    expect(real).toBe(50_000);
    expect(asked.map((s) => s.aborted)).toEqual([true]);
    expect(importProject).not.toHaveBeenCalled();
  });

  it('does not ask when there is nothing to lose', async () => {
    const confirmLoad = vi.fn(async () => true);
    await load(makeCommands({ hasWork: () => false }, confirmLoad));
    expect(confirmLoad).not.toHaveBeenCalled();
  });

  it('gives up on a part that never appears', async () => {
    const importProject = async () => {
      useSimulatorStore.setState({
        components: [{ id: 'x', metadataId: 'no-such-part', x: 0, y: 0, properties: {} }],
      });
    };
    const err = await failure(load(makeCommands({ importProject })));
    expect(err.code).toBe('not_ready');
    expect(err.details).toEqual({ missing: ['x'] });
  });

  it('refuses a bad project before asking, and a hidden tab', async () => {
    const confirmLoad = vi.fn(async () => true);
    const validateProject = async () => {
      throw new Error('Missing or invalid "wires" array.');
    };
    const err = await failure(load(makeCommands({ validateProject }, confirmLoad)));
    expect(err.code).toBe('load_failed');
    expect(err.message).toContain('wires');
    expect(confirmLoad).not.toHaveBeenCalled();

    visible = false;
    expect((await failure(load(makeCommands()))).code).toBe('tab_hidden');
  });

  it('does not list the errors of the project before', async () => {
    useCompileLogsStore.getState().appendLogs([errorLog('old')]);
    expect((await load(makeCommands())).errors).toEqual([]);
  });
});
