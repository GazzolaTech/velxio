/**
 * automationCommands — runs the commands an external AI agent sends to the
 * simulation open in this tab: load a project, run/stop/reset it, read it, and
 * act on its parts.
 *
 * It knows nothing about how a command got here. The WebSocket, the session
 * code and the user's switch live in automationBridge.ts; this module takes a
 * command name with its params and answers with plain JSON, or throws an
 * AutomationError. What it needs from a browser tab (clock, visibility, the
 * elements on the canvas, the toolbar's commands) comes through
 * AutomationHost, so a mode with no tab can hand in its own.
 *
 * Two clocks are at work, on purpose:
 *  - how long a key is HELD is counted on the guest's clock
 *    (boardScopeClockMs). A simulation running at a third of real speed would
 *    otherwise see a 150 ms press as 50 ms, and a sketch that debounces would
 *    miss it. Real time only caps the wait;
 *  - every timeout is real time.
 *
 * A held key never outlives its command: it is let go in a `finally`, and at
 * once, synchronously, when the command is cancelled.
 */

import {
  allWires,
  boardScopeClockMs,
  getEsp32Bridge,
  getStm32Bridge,
  useSimulatorStore,
} from '../store/useSimulatorStore';
import { useCompileLogsStore } from '../store/useCompileLogsStore';
import { useCompileProgressStore } from '../store/useCompileProgressStore';
import { useElectricalStore } from '../store/useElectricalStore';
import { dipSwitchValues, DIP_SWITCH_POSITIONS } from '../simulation/benchParts';
import { isChipPart } from '../simulation/customChips/chipBackedParts';
import { DRV8833_ID, readDrv8833 } from '../simulation/drv8833';
import { LOCKED_CLOSES_AT, OPEN_CLOSES_AT } from '../simulation/latch/latchModel';
import { getLatchView } from '../simulation/latch/latchRuntime';
import { traceDetailed } from '../simulation/PinTrace';
import {
  dispatchSensorUpdate,
  getLastSensorValues,
  getSensorUpdate,
} from '../simulation/SensorUpdateRegistry';
import {
  getSensorControlForComponent,
  projectSensorValues,
  sliderInput,
} from '../simulation/sensorControlConfig';
import { isPiBoardKind, type BoardInstance } from '../types/board';
import type { WireEndpoint } from '../types/wire';
import { CIRCUIT_CHECK_TARGET_ID, type CompilationLog } from '../utils/compilationLogger';
import { importVlxFile, parseVlxFile } from '../utils/vlxFile';
import { workspaceHasWork } from '../utils/workspaceDraft';
import { createBackgroundClock, type BackgroundClock } from './backgroundClock';
import { hasEditorCommand, runEditorCommand } from './editorCommands';
import { getInstantEngine } from './instantEngine';
import { runActivityState, type RunActivityState } from './runActivity';

// ── Contract types ─────────────────────────────────────────────────────────

export type AutomationErrorCode =
  | 'tab_hidden'
  | 'busy'
  | 'timeout'
  | 'wait_timeout'
  | 'user_declined'
  | 'editor_not_ready'
  | 'load_failed'
  | 'compile_failed'
  | 'circuit_blocked'
  | 'component_not_found'
  | 'unsupported_action'
  | 'invalid_value'
  | 'not_running'
  | 'not_ready'
  | 'invalid_request'
  | 'too_large';

export class AutomationError extends Error {
  readonly code: AutomationErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: AutomationErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'AutomationError';
    this.code = code;
    this.details = details;
  }
}

export type AutomationPhase = 'stopped' | 'compiling' | 'running';

export interface AutomationSerial {
  text: string;
  /** Where `text` starts and ends in the board's current buffer. */
  from: number;
  next: number;
  /** True when older output was left out of `text`. */
  truncated: boolean;
}

export interface AutomationBoard {
  id: string;
  kind: string;
  running: boolean;
  serial: AutomationSerial;
}

export interface AutomationControl {
  name: string;
  min: number;
  max: number;
  step: number;
  unit: string;
  value: number;
}

export interface AutomationComponent {
  id: string;
  type: string;
  actions: Array<'press' | 'set'>;
  /** Only on a keypad: the keys `press` accepts. */
  keys?: string[];
  controls: AutomationControl[];
  state: Record<string, unknown>;
}

export interface AutomationRunError {
  source: 'compile' | 'circuit';
  message: string;
}

export interface AutomationControlState {
  phase: AutomationPhase;
  boards: AutomationBoard[];
  errors: AutomationRunError[];
}

export interface AutomationLooseWire {
  id: string;
  /** `component:pin` */
  from: string;
  to: string;
}

export interface AutomationState extends AutomationControlState {
  visible: boolean;
  power: 'on' | 'off';
  loose_wires: AutomationLooseWire[];
  active_board_id: string | null;
  components: AutomationComponent[];
}

export interface AutomationStepResult {
  index: number;
  ok: boolean;
  elapsed_ms: number;
}

export interface AutomationActResult {
  steps: AutomationStepResult[];
  state: AutomationState;
}

// ── Host: what a tab provides ──────────────────────────────────────────────

export type AutomationClock = BackgroundClock;

export interface AutomationHost {
  clock: AutomationClock;
  isVisible(): boolean;
  /** The editor's toolbar is mounted, so run/stop/reset have a handler. */
  editorReady(): boolean;
  runCommand(id: 'sim.run' | 'sim.stop' | 'sim.resetBoard'): void;
  /** Whether what the toolbar's Run or Compile began is still under way. */
  runActivity(): RunActivityState;
  /** The element that draws a component; null until it is on the page. */
  getElement(componentId: string): HTMLElement | null;
  /** The guest's clock in ms, or null when the board keeps none. */
  boardClockMs(boardId: string): number | null;
  /** The board's engine is on the server, so a hidden tab does not stop it. */
  runsOnServer(board: BoardInstance): boolean;
  hasWork(): boolean;
  /** Throws when `vlx` is not a project. Changes nothing. */
  validateProject(vlx: Record<string, unknown>): Promise<void>;
  /** Replaces the project on screen. */
  importProject(vlx: Record<string, unknown>): Promise<void>;
  /** Resolves once the last store change has been rendered. */
  afterRender(): Promise<void>;
}

const cancelled = () => new AutomationError('timeout', 'The command was cancelled.');

const vlxAsFile = (vlx: Record<string, unknown>) =>
  new File([JSON.stringify(vlx)], 'agent.vlx', { type: 'application/json' });

function engineOnServer(board: BoardInstance): boolean {
  if (isPiBoardKind(board.boardKind)) {
    return board.engineMode ? board.engineMode === 'linux' : getInstantEngine() === null;
  }
  // The QEMU bridges. An engine an overlay runs in the tab stands in for the
  // bridge and says so the same way the store asks it (startBoard).
  const bridge = getEsp32Bridge(board.id) ?? getStm32Bridge(board.id);
  if (!bridge) return false;
  return (bridge as unknown as { hostsCustomChips?: () => boolean }).hostsCustomChips?.() !== false;
}

/**
 * boardScopeClockMs answers with the page's clock for a bridge that has no time
 * of the guest's (both QEMU ones). Here that is a board with no clock.
 */
function ownClockMs(boardId: string): number | null {
  const bridge = getEsp32Bridge(boardId) ?? getStm32Bridge(boardId);
  if (!bridge) return boardScopeClockMs(boardId);
  return (bridge as unknown as { scopeClockMs?: () => number | null }).scopeClockMs?.() ?? null;
}

/** The host for the editor open in this tab. */
export function createBrowserHost(): AutomationHost {
  return {
    clock: createBackgroundClock(cancelled),
    isVisible: () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
    editorReady: () => hasEditorCommand('sim.run'),
    runCommand: runEditorCommand,
    runActivity: runActivityState,
    // DynamicComponent gives the element the component's id.
    getElement: (componentId) => document.getElementById(componentId),
    boardClockMs: ownClockMs,
    runsOnServer: engineOnServer,
    hasWork: workspaceHasWork,
    validateProject: async (vlx) => {
      await parseVlxFile(vlxAsFile(vlx));
    },
    importProject: async (vlx) => {
      await importVlxFile(vlxAsFile(vlx));
    },
    afterRender: () =>
      new Promise<void>((resolve) => {
        // Two frames: React commits before the first, its effects are done by
        // the second. A hidden page gets no frames, so a timer ends it too.
        setTimeout(resolve, 250);
        if (typeof requestAnimationFrame !== 'function') return;
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  };
}

// ── Limits ─────────────────────────────────────────────────────────────────

const MAX_STEPS = 50;
const MAX_KEYS = 64;
const MAX_SERIAL_IN = 4096;
const MAX_CONTAINS = 1024;
const MAX_WAIT_MS = 110_000;
const HOLD_MS = { min: 30, max: 10_000 };
/** How long a press lasts when the agent does not say. */
const DEFAULT_HOLD_MS = 150;
/**
 * The same on a board with no clock of its own (an ESP32 on QEMU): the hold is
 * then counted on the page's clock, and an emulator that stalls for a moment
 * can sleep through a shorter one.
 */
const DEFAULT_HOLD_NO_CLOCK_MS = 250;
const GAP_MS = { min: 0, max: 10_000, fallback: 150 };
const WAIT_MS = { min: 0, max: MAX_WAIT_MS, fallback: 5000 };
const PAUSE_MS = { min: 0, max: MAX_WAIT_MS };

/** Serial output reported per board, in characters. */
const SERIAL_WINDOW = 8192;
/** What a `wait` on serial can look back over, in characters. */
const SERIAL_HISTORY = 1_000_000;
const MAX_ERRORS = 50;
const MAX_ERROR_CHARS = 500;

const POLL_MS = 10;
const ELEMENTS_TIMEOUT_MS = 10_000;
/** A stop shorter than this is a board restarting (an ESP32 Reset takes 500 ms). */
const RESTART_GRACE_MS = 1500;
/** How long a Run that shows no sign of life still counts as compiling. */
const PENDING_RUN_MS = 180_000;

// ── Request parsing ────────────────────────────────────────────────────────

type WaitFor =
  | { type: 'display'; componentId: string; contains: string }
  | { type: 'serial'; contains: string; boardId: string | null }
  | { type: 'led'; componentId: string; on: boolean }
  | { type: 'latch'; componentId: string; at: LatchPlace };

const LATCH_PLACES = ['open', 'locked', 'between', 'stalled'] as const;
type LatchPlace = (typeof LATCH_PLACES)[number];

type Step =
  | { do: 'press'; componentId: string; keys: string | null; holdMs: number | null; gapMs: number }
  | { do: 'set'; componentId: string; control: string; value: number }
  | { do: 'serial'; text: string; boardId: string | null }
  | { do: 'wire'; wireId: string; connected: boolean }
  | { do: 'power'; on: boolean }
  | { do: 'pause'; ms: number }
  | { do: 'wait'; for: WaitFor; timeoutMs: number };

const invalid = (message: string) => new AutomationError('invalid_request', message);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textParam(source: Record<string, unknown>, key: string, max: number): string {
  const v = source[key];
  if (typeof v !== 'string' || v === '') throw invalid(`"${key}" must be a non-empty string.`);
  if (v.length > max) throw invalid(`"${key}" is longer than ${max} characters.`);
  return v;
}

function optionalId(source: Record<string, unknown>, key: string): string | null {
  return source[key] === undefined || source[key] === null ? null : textParam(source, key, 256);
}

function msParam(
  source: Record<string, unknown>,
  key: string,
  limits: { min: number; max: number; fallback?: number },
): number {
  const v = source[key] ?? limits.fallback;
  if (typeof v !== 'number' || !(v >= limits.min && v <= limits.max)) {
    throw invalid(`"${key}" must be a number from ${limits.min} to ${limits.max}.`);
  }
  return v;
}

function boolParam(source: Record<string, unknown>, key: string): boolean {
  const v = source[key];
  if (typeof v !== 'boolean') throw invalid(`"${key}" must be true or false.`);
  return v;
}

function parseWaitFor(raw: unknown): WaitFor {
  if (!isObject(raw)) throw invalid('"for" must be an object.');
  switch (raw.type) {
    case 'display':
      return {
        type: 'display',
        componentId: textParam(raw, 'component_id', 256),
        contains: textParam(raw, 'contains', MAX_CONTAINS),
      };
    case 'serial':
      return {
        type: 'serial',
        contains: textParam(raw, 'contains', MAX_CONTAINS),
        boardId: optionalId(raw, 'board_id'),
      };
    case 'led':
      return {
        type: 'led',
        componentId: textParam(raw, 'component_id', 256),
        on: boolParam(raw, 'on'),
      };
    case 'latch': {
      const at = LATCH_PLACES.find((place) => place === raw.at);
      if (!at) throw invalid('"at" must be "open", "locked", "between" or "stalled".');
      return { type: 'latch', componentId: textParam(raw, 'component_id', 256), at };
    }
    default:
      throw invalid('"for.type" must be "display", "serial", "led" or "latch".');
  }
}

function parseStep(raw: unknown): Step {
  if (!isObject(raw)) throw invalid('A step must be an object.');
  switch (raw.do) {
    case 'press':
      return {
        do: 'press',
        componentId: textParam(raw, 'component_id', 256),
        keys: raw.keys === undefined || raw.keys === null ? null : textParam(raw, 'keys', MAX_KEYS),
        holdMs:
          raw.hold_ms === undefined || raw.hold_ms === null ? null : msParam(raw, 'hold_ms', HOLD_MS),
        gapMs: msParam(raw, 'gap_ms', GAP_MS),
      };
    case 'set': {
      const value = typeof raw.value === 'boolean' ? Number(raw.value) : raw.value;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw invalid('"value" must be a number.');
      }
      return {
        do: 'set',
        componentId: textParam(raw, 'component_id', 256),
        control: textParam(raw, 'control', 256),
        value,
      };
    }
    case 'serial':
      return {
        do: 'serial',
        text: textParam(raw, 'text', MAX_SERIAL_IN),
        boardId: optionalId(raw, 'board_id'),
      };
    case 'wire':
      return {
        do: 'wire',
        wireId: textParam(raw, 'wire_id', 256),
        connected: boolParam(raw, 'connected'),
      };
    case 'power':
      return { do: 'power', on: boolParam(raw, 'on') };
    case 'pause':
      return { do: 'pause', ms: msParam(raw, 'ms', PAUSE_MS) };
    case 'wait':
      return {
        do: 'wait',
        for: parseWaitFor(raw.for),
        timeoutMs: msParam(raw, 'timeout_ms', WAIT_MS),
      };
    default:
      throw invalid('"do" must be "press", "set", "serial", "wire", "power", "pause" or "wait".');
  }
}

function parseSteps(raw: unknown): Step[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_STEPS) {
    throw invalid(`"steps" must be a list of 1 to ${MAX_STEPS} steps.`);
  }
  return raw.map((step, index) => {
    try {
      return parseStep(step);
    } catch (err) {
      if (!(err instanceof AutomationError)) throw err;
      throw new AutomationError(err.code, `Step ${index}: ${err.message}`, { failed_step: index });
    }
  });
}

// ── Reading parts ──────────────────────────────────────────────────────────

type CanvasComponent = ReturnType<typeof useSimulatorStore.getState>['components'][number];

const PRESSABLE = new Set(['pushbutton', 'pushbutton-6mm', 'ky-040', 'analog-joystick']);
const LATCH = 'motorized-latch';
const KEYPAD = 'membrane-keypad';
const KEYPAD_ROWS = 4;
/** The element keeps four keys a row even when it draws three columns. */
const KEYPAD_STRIDE = 4;
const DEFAULT_KEYS = ['1', '2', '3', 'A', '4', '5', '6', 'B', '7', '8', '9', 'C', '*', '0', '#', 'D'];

const LCD_SIZE: Record<string, { cols: number; rows: number }> = {
  lcd1602: { cols: 16, rows: 2 },
  'lcd1602-i2c': { cols: 16, rows: 2 },
  lcd2002: { cols: 20, rows: 2 },
  lcd2004: { cols: 20, rows: 4 },
  'lcd2004-i2c': { cols: 20, rows: 4 },
};
const GRAPHIC_DISPLAY = /^(ssd1306|ili9341|epaper-)/;

/** Codes the HD44780 draws as something other than their ASCII character. */
const LCD_CHARS: Record<number, string> = {
  0x5c: '¥',
  0x7e: '→',
  0x7f: '←',
  0xdf: '°',
  0xe0: 'α',
  0xe4: 'µ',
  0xf4: 'Ω',
  0xff: '█',
};

/** Segments a..g, as they stand in the element's `values`, to a character. */
const SEVEN_SEGMENT: Record<string, string> = {
  '0000000': ' ',
  '1111110': '0',
  '0110000': '1',
  '1101101': '2',
  '1111001': '3',
  '0110011': '4',
  '1011011': '5',
  '1011111': '6',
  '1110000': '7',
  '1110010': '7',
  '1111111': '8',
  '1111011': '9',
  '1110011': '9',
  '1110111': 'A',
  '0011111': 'b',
  '1001110': 'C',
  '0001101': 'c',
  '0111101': 'd',
  '1001111': 'E',
  '1000111': 'F',
  '0110111': 'H',
  '0010111': 'h',
  '0111000': 'J',
  '0001110': 'L',
  '0010101': 'n',
  '0011101': 'o',
  '1100111': 'P',
  '0000101': 'r',
  '0001111': 't',
  '0111110': 'U',
  '0011100': 'u',
  '0111011': 'Y',
  '0000001': '-',
  '0001000': '_',
  '1100011': '°',
};

function finite(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const round = (value: number, digits: number): number => Number(value.toFixed(digits));

/** The rows of a character display at full width, trailing spaces included. */
function lcdRows(type: string, characters: unknown): string[] {
  const { cols, rows } = LCD_SIZE[type]!;
  const codes = characters as ArrayLike<number> | null | undefined;
  return Array.from({ length: rows }, (_, row) =>
    Array.from({ length: cols }, (_unused, col) => {
      const code = Number(codes?.[row * cols + col] ?? 0x20);
      // A display nobody has written to yet is all zeros. 1 to 15 are the
      // sketch's own drawings, which have no text.
      if (code === 0) return ' ';
      if (LCD_CHARS[code] !== undefined) return LCD_CHARS[code];
      return code >= 0x20 && code < 0x7e ? String.fromCharCode(code) : '\uFFFD';
    }).join(''),
  );
}

function sevenSegmentText(values: number[]): string {
  let text = '';
  for (let d = 0; d + 8 <= values.length; d += 8) {
    text += SEVEN_SEGMENT[values.slice(d, d + 7).join('')] ?? '?';
    if (values[d + 7]) text += '.';
  }
  return text;
}

// ── The commands ───────────────────────────────────────────────────────────

export interface AutomationCommandsOptions {
  /**
   * Asks the user whether the agent may replace the project on screen. Called
   * for the first load of a session only, and only when there is work to lose.
   * `signal` aborts when the answer is no longer needed (the command ended).
   */
  confirmLoad: (signal: AbortSignal) => Promise<boolean>;
  /** Replaces parts of the browser host (tests, a mode with no tab). */
  host?: Partial<AutomationHost>;
}

export interface AutomationExecuteOptions {
  signal: AbortSignal;
  timeoutMs: number;
}

export interface AutomationCommands {
  /** Resolves with the command's result; rejects with an AutomationError. */
  execute(name: string, params: unknown, options: AutomationExecuteOptions): Promise<unknown>;
  dispose(): void;
}

interface Context {
  signal: AbortSignal;
  deadline: number;
}

/** One instance per session: it remembers that the user agreed to a load. */
export function createAutomationCommands(options: AutomationCommandsOptions): AutomationCommands {
  const host: AutomationHost = { ...createBrowserHost(), ...options.host };
  const { clock } = host;

  let loadAllowed = false;
  /** A Run asked for here that has neither started a board nor failed yet. */
  let pendingRun: { startedAt: number; known: Set<CompilationLog> } | null = null;
  /** Log lines of the project before the last load. */
  let staleLogs = new WeakSet<CompilationLog>();

  // ── Time ────────────────────────────────────────────────────────────────

  const remaining = (ctx: Context) => ctx.deadline - clock.now();

  function checkpoint(ctx: Context): void {
    if (ctx.signal.aborted) throw cancelled();
    if (remaining(ctx) <= 0) throw new AutomationError('timeout', 'The command ran out of time.');
  }

  async function sleep(ctx: Context, ms: number): Promise<void> {
    checkpoint(ctx);
    await clock.sleep(Math.max(0, Math.min(ms, remaining(ctx))), ctx.signal);
    checkpoint(ctx);
  }

  // ── Simulation state ────────────────────────────────────────────────────

  const sim = () => useSimulatorStore.getState();
  const boardOf = (id: string | null) => sim().boards.find((b) => b.id === id);
  const activeBoard = () => boardOf(sim().activeBoardId);

  /** Something runs: any board, or the solver on a canvas with none. */
  function anythingRuns(): boolean {
    const { boards, powerCut } = sim();
    if (powerCut) return false;
    return boards.length > 0 ? boards.some((b) => b.running) : !useElectricalStore.getState().paused;
  }

  /** What `run` starts is running: the active board, or the solver. */
  const targetRuns = () => (sim().boards.length > 0 ? !!activeBoard()?.running : anythingRuns());

  const compileInFlight = () =>
    Object.values(useCompileProgressStore.getState().entries).some((e) => e.outcome === null);

  // A Run that started is no longer pending, also when it starts between two
  // commands: the next Run must press the button again after a Stop.
  const settleRun = () => {
    if (pendingRun && targetRuns()) pendingRun = null;
  };
  const stopWatching = [
    useSimulatorStore.subscribe(settleRun),
    useElectricalStore.subscribe(settleRun),
  ];

  /** Error lines a Run logged since it was asked for. */
  function newErrors(known: Set<CompilationLog>): CompilationLog[] {
    return useCompileLogsStore
      .getState()
      .logs.filter((l) => l.type === 'error' && !l.run && !known.has(l));
  }

  function phase(): AutomationPhase {
    if (targetRuns()) return 'running';
    const toolbar = host.runActivity();
    if (toolbar === 'active') return 'compiling';
    // A build that goes on after a Stop starts nothing: that is stopped.
    if (toolbar === 'idle' && compileInFlight()) return 'compiling';
    if (
      pendingRun &&
      toolbar !== 'stopped' &&
      clock.now() - pendingRun.startedAt < PENDING_RUN_MS &&
      newErrors(pendingRun.known).length === 0
    ) {
      return 'compiling';
    }
    return anythingRuns() ? 'running' : 'stopped';
  }

  /**
   * An engine in this tab only advances while the tab is shown (it runs on
   * animation frames), and so does a canvas with no board. Every board
   * concerned must be on the server for a command to make sense when hidden.
   */
  function requireLiveTab(boards: BoardInstance[]): void {
    if (host.isVisible()) return;
    if (boards.length > 0 && boards.every((b) => host.runsOnServer(b))) return;
    throw new AutomationError(
      'tab_hidden',
      'The GazzolaLab tab is in the background and this simulation only runs while it is visible.',
    );
  }

  function boardsInPlay(): BoardInstance[] {
    const running = sim().boards.filter((b) => b.running);
    if (running.length > 0) return running;
    const active = activeBoard();
    return active ? [active] : [];
  }

  /** The board whose pins a component's wires reach; null with no board. */
  function boardIdFor(componentId: string): string | null {
    const state = sim();
    if (state.boards.length <= 1) return state.boards[0]?.id ?? null;
    for (const w of state.wires) {
      for (const end of [w.start, w.end]) {
        if (end.componentId !== componentId) continue;
        const hit = traceDetailed(state, componentId, end.pinName);
        // Below zero is a supply pad, which says nothing about who reads the part.
        if (hit.arduinoPin !== null && hit.arduinoPin >= 0 && boardOf(hit.boardId ?? null)) {
          return hit.boardId!;
        }
      }
    }
    return state.activeBoardId;
  }

  function requireRunning(boardId: string | null): void {
    if (boardId === null ? anythingRuns() : boardOf(boardId)?.running) return;
    if (sim().powerCut) {
      throw new AutomationError(
        'not_running',
        'The power is cut. Restore it with the step {"do":"power","on":true}.',
      );
    }
    throw new AutomationError(
      'not_running',
      boardId === null ? 'The simulation is not running.' : `Board "${boardId}" is not running.`,
    );
  }

  /**
   * Lets `ms` pass on a board's own clock. A clock that goes back is a guest
   * that rebooted: what had passed still counts. Real time is the ceiling, so
   * a guest that stands still cannot hold a key down for ever. `overCut`: goes
   * on through a power cut, in real time.
   */
  async function guestSleep(
    ctx: Context,
    ms: number,
    boardId: string | null,
    overCut = false,
  ): Promise<void> {
    const started = clock.now();
    const ceiling = Math.max(5000, ms * 10);
    let last = boardId === null ? null : host.boardClockMs(boardId);
    let lastReal = started;
    let elapsed = 0;
    while (elapsed < ms) {
      await sleep(ctx, last === null ? Math.min(POLL_MS, ms - elapsed) : POLL_MS);
      requireLiveTab(boardsInPlay());
      const cut = overCut && sim().powerCut;
      if (!cut) requireRunning(boardId);
      const real = clock.now();
      const t = boardId === null || cut ? null : host.boardClockMs(boardId);
      elapsed += t === null || last === null ? real - lastReal : Math.max(0, t - last);
      last = t;
      lastReal = real;
      if (elapsed < ms && real - started >= ceiling) {
        throw new AutomationError('timeout', 'The simulation is running too slowly to finish this step.');
      }
    }
  }

  // ── Reading ─────────────────────────────────────────────────────────────

  function serialOf(board: BoardInstance, since: number | null): AutomationSerial {
    const all = board.serialOutput;
    const asked = since !== null && since <= all.length ? since : 0;
    const from = Math.max(asked, all.length - SERIAL_WINDOW);
    return { text: all.slice(from), from, next: all.length, truncated: from > asked };
  }

  function runErrors(): AutomationRunError[] {
    return useCompileLogsStore
      .getState()
      .logs.filter((l) => l.type === 'error' && !l.run && !staleLogs.has(l))
      .slice(0, MAX_ERRORS)
      .map((l) => ({
        source: l.target?.id === CIRCUIT_CHECK_TARGET_ID ? 'circuit' : 'compile',
        message: l.message.slice(0, MAX_ERROR_CHARS),
      }));
  }

  function controlState(serialSince: number | null = null): AutomationControlState {
    const { boards, activeBoardId } = sim();
    return {
      phase: phase(),
      boards: boards.map((b) => ({
        id: b.id,
        kind: b.boardKind,
        running: b.running,
        serial: serialOf(b, b.id === activeBoardId ? serialSince : null),
      })),
      errors: runErrors(),
    };
  }

  // The parts' elements are custom elements with no types of their own here.
  type PartElement = HTMLElement & Record<string, unknown>;
  const elementOf = (id: string) => host.getElement(id) as PartElement | null;

  /** A property as the element holds it now, else as the project does. */
  function valueOf(c: CanvasComponent, key: string): unknown {
    return elementOf(c.id)?.[key] ?? c.properties[key];
  }

  function keypadLayout(c: CanvasComponent): { keys: string[]; columns: number } {
    const raw = valueOf(c, 'keys');
    const keys =
      Array.isArray(raw) || typeof raw === 'string' ? Array.from(raw as ArrayLike<unknown>, String) : DEFAULT_KEYS;
    return { keys, columns: Number(valueOf(c, 'columns')) === 3 ? 3 : KEYPAD_STRIDE };
  }

  function keypadKeys(c: CanvasComponent): Array<{ key: string; row: number; column: number }> {
    const { keys, columns } = keypadLayout(c);
    const out: Array<{ key: string; row: number; column: number }> = [];
    for (let row = 0; row < KEYPAD_ROWS; row++) {
      for (let column = 0; column < columns; column++) {
        const key = keys[row * KEYPAD_STRIDE + column];
        if (key) out.push({ key, row, column });
      }
    }
    return out;
  }

  function controlsOf(c: CanvasComponent): AutomationControl[] {
    switch (c.metadataId) {
      case 'slide-switch':
        return [
          { name: 'value', min: 0, max: 1, step: 1, unit: '', value: finite(valueOf(c, 'value'), 0) },
        ];
      case 'dip-switch-8':
        return dipSwitchValues(valueOf(c, 'values')).map((on, i) => ({
          name: String(i + 1),
          min: 0,
          max: 1,
          step: 1,
          unit: '',
          value: on ? 1 : 0,
        }));
      case 'potentiometer':
      case 'slide-potentiometer': {
        const min = finite(valueOf(c, 'min'), 0);
        return [
          {
            name: 'value',
            min,
            max: finite(valueOf(c, 'max'), 1023),
            step: finite(valueOf(c, 'step'), 1),
            unit: '',
            value: finite(valueOf(c, 'value'), min),
          },
        ];
      }
    }
    const def = getSensorControlForComponent(c);
    if (!def) return [];
    const values = { ...projectSensorValues(c, def), ...getLastSensorValues(c.id) };
    // The motor moves the latch without anybody setting it.
    const latch = c.metadataId === LATCH ? getLatchView(c.id) : null;
    if (latch) values.position = round(latch.position, 1);
    return def.controls.map((ctrl) =>
      ctrl.type === 'slider'
        ? {
            name: ctrl.key,
            min: ctrl.min,
            max: ctrl.max,
            step: ctrl.step,
            unit: ctrl.unit,
            value: finite(values[ctrl.key], ctrl.defaultValue),
          }
        : // A push button on the panel: setting it to 1 presses it.
          { name: ctrl.key, min: 0, max: 1, step: 1, unit: '', value: 0 },
    );
  }

  function stateOf(c: CanvasComponent): Record<string, unknown> {
    const burnt = sim().burntComponents.has(c.id);
    if (c.metadataId === 'led') {
      const on = !burnt && Boolean(elementOf(c.id)?.value);
      return { kind: 'led', on, brightness: on ? finite(elementOf(c.id)?.brightness, 1) : 0, burnt };
    }
    if (c.metadataId === 'rgb-led') {
      const el = elementOf(c.id);
      const level = (key: string) => (burnt ? 0 : finite(el?.[key], 0));
      const [red, green, blue] = [level('ledRed'), level('ledGreen'), level('ledBlue')];
      return { kind: 'rgb', on: red > 0 || green > 0 || blue > 0, red, green, blue, burnt };
    }
    if (LCD_SIZE[c.metadataId]) {
      const lines = lcdRows(c.metadataId, elementOf(c.id)?.characters).map((l) => l.trimEnd());
      return { kind: 'text', lines };
    }
    if (c.metadataId === '7segment') {
      const raw = elementOf(c.id)?.values;
      const values = Array.isArray(raw) ? raw.map((v) => (v ? 1 : 0)) : [];
      return { kind: '7segment', values, text: sevenSegmentText(values) };
    }
    if (GRAPHIC_DISPLAY.test(c.metadataId)) return { kind: 'graphic', readable: false };
    if (c.metadataId === LATCH) {
      const latch = getLatchView(c.id);
      // Not attached to the simulation yet.
      if (!latch) return { kind: 'latch', readable: false };
      return {
        kind: 'latch',
        mode: latch.mode,
        position: round(latch.position, 1),
        moving: latch.moving,
        stalled: latch.stalled,
        current_ma: round(latch.currentMa, 1),
        peak_ma: round(latch.peakMa, 1),
        limit_open: latch.limitOpen,
        limit_locked: latch.limitLocked,
        jam: latch.jam,
        limit_faults: { open: latch.limitOpenFault, locked: latch.limitLockedFault },
      };
    }
    if (c.metadataId === DRV8833_ID) {
      const { awake, bridgeA, bridgeB, fault } = readDrv8833(c.id, useElectricalStore.getState());
      return { kind: 'motor-driver', awake, bridge_a: bridgeA, bridge_b: bridgeB, fault };
    }
    return {};
  }

  function describe(c: CanvasComponent): AutomationComponent {
    const controls = controlsOf(c);
    const actions: AutomationComponent['actions'] = [];
    if (PRESSABLE.has(c.metadataId) || c.metadataId === KEYPAD) actions.push('press');
    if (controls.length > 0) actions.push('set');
    return {
      id: c.id,
      type: c.metadataId,
      actions,
      ...(c.metadataId === KEYPAD ? { keys: keypadKeys(c).map((k) => k.key) } : {}),
      controls,
      state: stateOf(c),
    };
  }

  function componentOf(id: string): CanvasComponent {
    const c = sim().components.find((x) => x.id === id);
    if (!c) throw new AutomationError('component_not_found', `There is no component "${id}".`);
    return c;
  }

  function fullState(ids: string[] | null = null, serialSince: number | null = null): AutomationState {
    const components = ids ? ids.map(componentOf) : sim().components;
    const pad = (end: WireEndpoint) => `${end.componentId}:${end.pinName}`;
    return {
      ...controlState(serialSince),
      visible: host.isVisible(),
      power: sim().powerCut ? 'off' : 'on',
      loose_wires: sim().looseWires.map((w) => ({ id: w.id, from: pad(w.start), to: pad(w.end) })),
      active_board_id: sim().activeBoardId,
      components: components.map(describe),
    };
  }

  // ── load ────────────────────────────────────────────────────────────────

  function requireEditor(): void {
    if (host.editorReady()) return;
    throw new AutomationError('editor_not_ready', 'The GazzolaLab editor is not open in this tab.');
  }

  /** Waits for the user's answer, no longer than the command lasts. */
  async function askToLoad(ctx: Context): Promise<boolean> {
    const asking = new AbortController();
    const stop = () => asking.abort();
    ctx.signal.addEventListener('abort', stop);
    try {
      return await Promise.race([
        options.confirmLoad(asking.signal),
        clock.sleep(Math.max(0, remaining(ctx)), asking.signal).then((): never => {
          throw new AutomationError('timeout', 'The user did not answer the load request in time.');
        }),
      ]);
    } finally {
      ctx.signal.removeEventListener('abort', stop);
      stop();
    }
  }

  /** Parts whose element is not on the page yet, or not defined yet. */
  function missingElements(): string[] {
    return sim()
      .components.filter((c) => {
        // The meters are drawn by React and have no element of their own.
        if (c.metadataId.startsWith('instr-')) return false;
        const el = host.getElement(c.id);
        if (!el) return true;
        return (
          typeof customElements !== 'undefined' &&
          el.localName.includes('-') &&
          customElements.get(el.localName) === undefined
        );
      })
      .map((c) => c.id);
  }

  async function load(ctx: Context, params: Record<string, unknown>): Promise<AutomationState> {
    if (!isObject(params.vlx)) throw invalid('"vlx" must be a project object.');
    requireEditor();
    if (!host.isVisible()) {
      throw new AutomationError('tab_hidden', 'Bring the GazzolaLab tab to the front to load a project.');
    }
    const loadError = (err: unknown) =>
      new AutomationError('load_failed', err instanceof Error ? err.message : 'The project could not be loaded.');
    try {
      await host.validateProject(params.vlx);
    } catch (err) {
      throw loadError(err);
    }
    checkpoint(ctx);

    if (!loadAllowed && host.hasWork() && !(await askToLoad(ctx))) {
      throw new AutomationError('user_declined', 'The user did not allow the project to be replaced.');
    }
    // An answer that came with the cancellation must not replace anything.
    checkpoint(ctx);

    const oldLogs = useCompileLogsStore.getState().logs;
    try {
      await host.importProject(params.vlx);
    } catch (err) {
      throw loadError(err);
    }
    loadAllowed = true;
    pendingRun = null;
    staleLogs = new WeakSet(oldLogs);
    // As when an example loads (utils/loadExample): the last canvas's Stop does
    // not freeze this one, and a chip with no board waits for a Run, which is
    // what compiles it.
    const { boards, components } = sim();
    useElectricalStore
      .getState()
      .setPaused(boards.length === 0 && components.some((c) => c.metadataId === 'custom-chip'));

    // The new parts are drawn after this returns to React, and an element of
    // the old project may still answer for the same id until then.
    await host.afterRender();
    const started = clock.now();
    let missing = missingElements();
    while (missing.length > 0) {
      if (clock.now() - started >= ELEMENTS_TIMEOUT_MS) {
        throw new AutomationError(
          'not_ready',
          'The project was loaded, but some parts did not appear on the canvas.',
          { missing: missing.slice(0, 50) },
        );
      }
      await sleep(ctx, 50);
      missing = missingElements();
    }
    checkpoint(ctx);
    return fullState();
  }

  // ── control ─────────────────────────────────────────────────────────────

  /**
   * Presses the toolbar's Run and follows it to an outcome. The toolbar reports
   * nothing back: a start shows in the stores, and a failure is the error it
   * logs. Running out of time is not a failure: the compile goes on, and the
   * phase says so.
   */
  async function run(ctx: Context): Promise<AutomationControlState> {
    const done = () => {
      pendingRun = null;
      return controlState();
    };
    // A canvas with no board has no Run to press while the solver goes on.
    if (sim().powerCut && sim().boards.length === 0) sim().setProjectPower(true);
    if (targetRuns()) return done();
    const active = activeBoard();
    requireLiveTab(active ? [active] : []);

    // One that never showed a sign of life (a dialog the user closed) is over.
    if (phase() === 'stopped') pendingRun = null;
    const outOfTime = () => remaining(ctx) <= 200;
    if (!pendingRun) {
      // A compile the user started, or one that outlived a Stop: a second one
      // on top of it would race it.
      while (compileInFlight() || host.runActivity() !== 'idle') {
        if (outOfTime()) return { ...controlState(), phase: 'compiling' };
        await sleep(ctx, 100);
      }
      // The toolbar's handler closes over its last render.
      await host.afterRender();
      checkpoint(ctx);
      if (targetRuns()) return done();
      pendingRun = { startedAt: clock.now(), known: new Set(useCompileLogsStore.getState().logs) };
      host.runCommand('sim.run');
    }

    const fail = (code: AutomationErrorCode, message: string) => {
      pendingRun = null;
      return new AutomationError(code, message, { ...controlState() });
    };
    let compiled = false;
    let quietSince = clock.now();
    let hadErrors = false;
    while (pendingRun) {
      if (targetRuns()) return done();
      const toolbar = host.runActivity();
      // The user pressed Stop.
      if (toolbar === 'stopped') return done();
      const errors = newErrors(pendingRun.known);
      // An error line is not the end by itself: a build prints some and still
      // succeeds, and a chip can fail while others still build. It is, once
      // the toolbar is done and nothing has moved since.
      if (compileInFlight()) compiled = true;
      if (compileInFlight() || toolbar === 'active') {
        quietSince = clock.now();
      } else if (errors.length > 0 && !hadErrors) {
        hadErrors = true;
        quietSince = clock.now();
      }
      const quiet = clock.now() - quietSince;
      const blocked = errors.some((l) => l.target?.id === CIRCUIT_CHECK_TARGET_ID);
      const broken = errors.some((l) => l.target?.id !== CIRCUIT_CHECK_TARGET_ID);
      if (broken && quiet >= 1000) throw fail('compile_failed', 'The project did not compile.');
      if (blocked && !broken && !compiled && quiet >= 500) {
        throw fail('circuit_blocked', 'The circuit check found errors; the user decides in the tab.');
      }
      if (compiled && quiet >= 3000) {
        throw fail('not_running', 'The project compiled, but the board did not start.');
      }
      if (outOfTime()) return controlState();
      await sleep(ctx, 50);
    }
    return controlState();
  }

  async function reset(ctx: Context): Promise<AutomationControlState> {
    const board = activeBoard();
    if (!board) {
      throw new AutomationError('unsupported_action', 'A canvas with no board has no reset.');
    }
    // A connected ESP32 is switched off and on again half a second later; the
    // boards that run in the tab stay stopped until the next run.
    const bridge = getEsp32Bridge(board.id);
    const restarts =
      !!bridge && (bridge.connected || sim().boardsWithoutPower.includes(board.id));
    pendingRun = null;
    host.runCommand('sim.resetBoard');
    const started = clock.now();
    while (restarts && !boardOf(board.id)?.running && clock.now() - started < 3000) {
      if (remaining(ctx) <= 200) break;
      await sleep(ctx, 50);
    }
    return controlState();
  }

  async function control(ctx: Context, params: Record<string, unknown>): Promise<AutomationControlState> {
    const { action } = params;
    if (action !== 'run' && action !== 'stop' && action !== 'reset') {
      throw invalid('"action" must be "run", "stop" or "reset".');
    }
    requireEditor();
    if (action === 'run') return run(ctx);
    if (action === 'reset') return reset(ctx);
    // The toolbar keeps a run still on its way from starting after this.
    pendingRun = null;
    host.runCommand('sim.stop');
    return controlState();
  }

  // ── read ────────────────────────────────────────────────────────────────

  function read(params: Record<string, unknown>): AutomationState {
    const ids = params.component_ids ?? null;
    const since = params.serial_since ?? null;
    if (ids !== null && !(Array.isArray(ids) && ids.every((id) => typeof id === 'string'))) {
      throw invalid('"component_ids" must be a list of ids.');
    }
    if (since !== null && !(typeof since === 'number' && Number.isInteger(since) && since >= 0)) {
      throw invalid('"serial_since" must be a whole number, 0 or more.');
    }
    return fullState(ids as string[] | null, since as number | null);
  }

  // ── act ─────────────────────────────────────────────────────────────────

  /**
   * Everything each board prints from now on. The monitor's buffer cannot be
   * searched afterwards: the user can clear it, a Reset empties it, and an
   * overlay may keep only its tail.
   */
  function recordSerial(): { textOf: (boardId: string) => string; stop: () => void } {
    const seen = new Map(sim().boards.map((b) => [b.id, b.serialOutput]));
    const heard = new Map<string, string>();
    const stop = useSimulatorStore.subscribe((state) => {
      for (const { id, serialOutput: now } of state.boards) {
        const before = seen.get(id) ?? '';
        if (now === before) continue;
        seen.set(id, now);
        const added = now.slice(keptLength(before, now));
        if (added) heard.set(id, ((heard.get(id) ?? '') + added).slice(-SERIAL_HISTORY));
      }
    });
    return { textOf: (boardId) => heard.get(boardId) ?? '', stop };
  }

  function requireElement(c: CanvasComponent): PartElement {
    const el = elementOf(c.id);
    if (!el) throw new AutomationError('not_ready', `Component "${c.id}" is not on the canvas yet.`);
    return el;
  }

  /** Holds a button, or one key of a keypad, for `ms` of the guest's time. */
  async function hold(
    ctx: Context,
    el: PartElement,
    detail: { key: string; row: number; column: number } | undefined,
    ms: number,
    boardId: string | null,
  ): Promise<void> {
    checkpoint(ctx);
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      el.dispatchEvent(new CustomEvent('button-release', { detail }));
    };
    // On a cancel the key goes up at once, before whoever cancelled goes on to
    // close the session or leave the page.
    ctx.signal.addEventListener('abort', release);
    try {
      el.dispatchEvent(new CustomEvent('button-press', { detail }));
      await guestSleep(ctx, ms, boardId);
    } finally {
      ctx.signal.removeEventListener('abort', release);
      release();
    }
  }

  async function press(
    ctx: Context,
    step: Extract<Step, { do: 'press' }>,
    afterPress: boolean,
  ): Promise<void> {
    const c = componentOf(step.componentId);
    let strokes: Array<{ key: string; row: number; column: number } | undefined>;
    if (c.metadataId === KEYPAD) {
      if (step.keys === null) throw new AutomationError('invalid_value', 'A keypad needs "keys".');
      const available = keypadKeys(c);
      strokes = [...step.keys].map((wanted) => {
        const hit =
          available.find((k) => k.key === wanted) ??
          available.find((k) => k.key.toLowerCase() === wanted.toLowerCase());
        if (!hit) throw new AutomationError('invalid_value', `Keypad "${c.id}" has no key "${wanted}".`);
        return hit;
      });
    } else if (PRESSABLE.has(c.metadataId)) {
      if (step.keys !== null) throw new AutomationError('invalid_value', `"${c.id}" is one button and takes no "keys".`);
      strokes = [undefined];
    } else {
      throw new AutomationError('unsupported_action', `Component "${c.id}" cannot be pressed.`);
    }
    const el = requireElement(c);
    const boardId = boardIdFor(c.id);
    requireRunning(boardId);
    const holdMs =
      step.holdMs ??
      (boardId !== null && host.boardClockMs(boardId) === null
        ? DEFAULT_HOLD_NO_CLOCK_MS
        : DEFAULT_HOLD_MS);
    for (const [i, stroke] of strokes.entries()) {
      // Two presses with nothing between them can fall in one frame of the
      // engine, and the sketch would see a single one.
      if (i > 0 || afterPress) await guestSleep(ctx, step.gapMs, boardId);
      await hold(ctx, el, stroke, holdMs, boardId);
    }
  }

  function set(step: Extract<Step, { do: 'set' }>): void {
    const c = componentOf(step.componentId);
    const controls = controlsOf(c);
    if (controls.length === 0) {
      throw new AutomationError('unsupported_action', `Component "${c.id}" has nothing to set.`);
    }
    const target = controls.find((x) => x.name === step.control);
    if (!target) {
      throw new AutomationError(
        'unsupported_action',
        `Component "${c.id}" has no control "${step.control}".`,
        { controls: controls.map((x) => x.name) },
      );
    }
    const { value } = step;
    const refuse = (message: string) =>
      new AutomationError('invalid_value', `"${step.control}" of "${c.id}" ${message}`);
    if (value < target.min || value > target.max) {
      throw refuse(`must be from ${target.min} to ${target.max}.`);
    }

    switch (c.metadataId) {
      case 'slide-switch': {
        if (value !== 0 && value !== 1) throw refuse('must be 0 or 1.');
        const el = requireElement(c);
        (el as Record<string, unknown>).value = value;
        el.dispatchEvent(new Event('change'));
        return;
      }
      case 'dip-switch-8': {
        if (value !== 0 && value !== 1) throw refuse('must be 0 or 1.');
        const el = requireElement(c);
        const values = dipSwitchValues(valueOf(c, 'values')).map((on) => (on ? 1 : 0));
        const index = Number(step.control) - 1;
        if (index >= 0 && index < DIP_SWITCH_POSITIONS) values[index] = value;
        // A new array: the element only redraws for one.
        (el as Record<string, unknown>).values = values;
        el.dispatchEvent(new Event('change'));
        return;
      }
      case 'potentiometer':
      case 'slide-potentiometer': {
        const el = requireElement(c);
        (el as Record<string, unknown>).value = value;
        el.dispatchEvent(new Event('input'));
        return;
      }
    }

    // A sensor. Dispatching to a part that is not listening only fills the
    // panel's cache, and the agent would be told a value took effect.
    if (!getSensorUpdate(c.id)) {
      throw new AutomationError('not_ready', `Sensor "${c.id}" is not connected to the simulation yet.`);
    }
    const ctrl = getSensorControlForComponent(c)?.controls.find((x) => x.key === step.control);
    if (ctrl?.type === 'button') {
      if (value !== 1) throw refuse('is a button: set it to 1 to press it.');
      dispatchSensorUpdate(c.id, { [step.control]: true });
      return;
    }
    const input = ctrl ? sliderInput(ctrl) : null;
    if (input?.kind === 'toggle' && value !== 0 && value !== 1) throw refuse('must be 0 or 1.');
    if (input?.kind === 'choice' && !input.options.some((o) => o.value === value)) {
      throw refuse(`must be one of ${input.options.map((o) => `${o.value} (${o.label})`).join(', ')}.`);
    }
    if (c.metadataId === LATCH && step.control === 'position' && getLatchView(c.id)?.powered) {
      throw new AutomationError(
        'unsupported_action',
        `The motor of "${c.id}" is energized: its position cannot be set by hand until it is switched off.`,
      );
    }
    dispatchSensorUpdate(c.id, { [step.control]: value });
    // The latch holds its own values: written into the project they would
    // rebuild the circuit, and the position would outlive a Reset.
    if (c.metadataId === LATCH) return;
    // A Run attaches the parts anew with the values in their properties, and
    // an ESP32 reads its sensors from there: a value left in the part alone
    // would be lost. As a live value, so Reset brings the project's back. A
    // chip keeps its own in `attrs`.
    if (ctrl?.type === 'slider' && !isChipPart(c.metadataId)) {
      sim().applyLivePropertyChange(c.id, ctrl.propertyKey ?? ctrl.key, value);
    }
  }

  function setWire({ wireId, connected }: Extract<Step, { do: 'wire' }>): void {
    if (sim().setWireConnected(wireId, connected)) return;
    if (allWires(sim()).some((w) => w.id === wireId)) {
      throw new AutomationError(
        'unsupported_action',
        `Wire "${wireId}" is a part's seat in a breadboard and cannot be disconnected.`,
      );
    }
    throw new AutomationError('component_not_found', `There is no wire "${wireId}".`);
  }

  function targetBoard(boardId: string | null): BoardInstance {
    const board = boardId === null ? activeBoard() : boardOf(boardId);
    if (board) return board;
    if (boardId === null) throw new AutomationError('unsupported_action', 'There is no board on the canvas.');
    throw new AutomationError('component_not_found', `There is no board "${boardId}".`);
  }

  /** Checks the target now and returns the test to repeat. */
  function waitTest(target: WaitFor, serialSince: (boardId: string) => string): () => boolean {
    if (target.type === 'serial') {
      const { id } = targetBoard(target.boardId);
      return () => serialSince(id).includes(target.contains);
    }
    const c = componentOf(target.componentId);
    if (target.type === 'led') {
      if (c.metadataId !== 'led' && c.metadataId !== 'rgb-led') {
        throw new AutomationError('unsupported_action', `Component "${c.id}" is not an LED.`);
      }
      return () => stateOf(c).on === target.on;
    }
    if (target.type === 'latch') {
      if (c.metadataId !== LATCH) {
        throw new AutomationError('unsupported_action', `Component "${c.id}" is not a latch.`);
      }
      const { at } = target;
      return () => {
        const latch = getLatchView(c.id);
        if (!latch) return false;
        if (at === 'stalled') return latch.stalled;
        // Where it is, whatever a faulty limit switch says. A firmware stops
        // the motor where the switch closes, short of the end.
        const { position } = latch;
        const place =
          position <= OPEN_CLOSES_AT ? 'open' : position >= LOCKED_CLOSES_AT ? 'locked' : 'between';
        return place === at;
      };
    }
    if (LCD_SIZE[c.metadataId]) {
      return () =>
        lcdRows(c.metadataId, elementOf(c.id)?.characters).join('\n').includes(target.contains);
    }
    if (c.metadataId === '7segment') {
      return () => String(stateOf(c).text).includes(target.contains);
    }
    throw new AutomationError('unsupported_action', `The text of component "${c.id}" cannot be read.`);
  }

  async function wait(
    ctx: Context,
    step: Extract<Step, { do: 'wait' }>,
    serialSince: (boardId: string) => string,
  ): Promise<void> {
    const test = waitTest(step.for, serialSince);
    const started = clock.now();
    let aliveAt = started;
    while (!test()) {
      const now = clock.now();
      if (now - started >= step.timeoutMs) {
        throw new AutomationError('wait_timeout', 'What the step waits for did not happen in time.');
      }
      // The power may be cut and come back while it waits.
      if (phase() !== 'stopped' || sim().powerCut) aliveAt = now;
      else if (now - aliveAt >= RESTART_GRACE_MS) requireRunning(null);
      requireLiveTab(boardsInPlay());
      await sleep(ctx, Math.min(POLL_MS, step.timeoutMs - (now - started)));
    }
  }

  async function act(ctx: Context, params: Record<string, unknown>): Promise<AutomationActResult> {
    const steps = parseSteps(params.steps);
    requireLiveTab(boardsInPlay());
    const serial = recordSerial();
    const results: AutomationStepResult[] = [];
    let afterPress = false;
    try {
      for (const [index, step] of steps.entries()) {
        const started = clock.now();
        const report = (ok: boolean) =>
          results.push({ index, ok, elapsed_ms: Math.round(clock.now() - started) });
        try {
          checkpoint(ctx);
          requireLiveTab(boardsInPlay());
          switch (step.do) {
            case 'press':
              await press(ctx, step, afterPress);
              break;
            case 'set':
              set(step);
              break;
            case 'serial': {
              const { id } = targetBoard(step.boardId);
              requireRunning(id);
              sim().serialWriteToBoard(id, step.text);
              break;
            }
            case 'wire':
              setWire(step);
              break;
            case 'power':
              sim().setProjectPower(step.on);
              break;
            case 'pause': {
              const board = activeBoard();
              // With nothing running there is no guest time to count.
              if (anythingRuns()) await guestSleep(ctx, step.ms, board?.running ? board.id : null, true);
              else await sleep(ctx, step.ms);
              break;
            }
            case 'wait':
              await wait(ctx, step, serial.textOf);
              break;
          }
          if (step.do === 'press') afterPress = true;
          else if (step.do === 'pause') afterPress = false;
          report(true);
        } catch (err) {
          report(false);
          const known = asAutomationError(err);
          throw new AutomationError(known.code, known.message, {
            ...known.details,
            failed_step: index,
            steps: results,
            state: fullState(),
          });
        }
      }
    } finally {
      serial.stop();
    }
    return { steps: results, state: fullState() };
  }

  return {
    async execute(name, rawParams, { signal, timeoutMs }) {
      const ctx: Context = { signal, deadline: clock.now() + timeoutMs };
      try {
        checkpoint(ctx);
        const params = rawParams ?? {};
        if (!isObject(params)) throw invalid('"params" must be an object.');
        switch (name) {
          case 'load':
            return await load(ctx, params);
          case 'control':
            return await control(ctx, params);
          case 'read':
            return read(params);
          case 'act':
            return await act(ctx, params);
          default:
            throw invalid('Unknown command.');
        }
      } catch (err) {
        throw asAutomationError(err);
      }
    },
    dispose: () => {
      for (const stop of stopWatching) stop();
      clock.dispose();
    },
  };
}

/** Anything a part or a store threw, as an error the agent can be told. */
export function asAutomationError(err: unknown): AutomationError {
  if (err instanceof AutomationError) return err;
  return new AutomationError('not_ready', 'The tab could not complete the command.');
}

/**
 * How much of the start of `now` was already in `before`: all of `before` when
 * the buffer grew, its surviving tail when the head was cut off, nothing when
 * it was cleared. A tail shorter than 16 characters is taken for new output: a
 * sketch that prints "OK" again after a clear must be heard.
 */
export function keptLength(before: string, now: string): number {
  if (now.startsWith(before)) return before.length;
  const probe = now.slice(0, 16);
  if (probe.length < 16) return 0;
  for (let at = before.indexOf(probe); at !== -1; at = before.indexOf(probe, at + 1)) {
    if (now.startsWith(before.slice(at))) return before.length - at;
  }
  return 0;
}
