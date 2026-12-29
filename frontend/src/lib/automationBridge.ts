/**
 * automationBridge — the link that lets an external AI agent operate the
 * simulation open in this tab.
 *
 * Off by default, and nothing here turns it on: the socket is opened only by
 * enable(), which the interface calls after the user has confirmed. While it
 * is on, the API sends commands, automationCommands.ts runs them one at a
 * time, and the results go back. With no socket there is no session, so a tab
 * nobody enabled cannot be reached.
 *
 * THE CODE is what gives access to this tab. It lives in this module's memory
 * and in the state the interface shows, and nowhere else: never in storage, in
 * a URL, or in a log line. A session cannot be resumed: after a reload, a drop
 * or an expiry the user enables it again and gets another code.
 *
 * WHAT THE INTERFACE USES (the `automationBridge` singleton):
 *
 *   const state = useSyncExternalStore(automationBridge.subscribe, automationBridge.getState);
 *
 *   state.status === 'off'         nothing to show
 *   state.status === 'connecting'  enable() was called, no code yet
 *   state.status === 'on'          show state.code with copy and turn off.
 *                                  `expiresAt` is the end of the session in any
 *                                  case, `idleExpiresAt` its end if no other
 *                                  command comes (epoch ms); `activity` is what
 *                                  the running command does, null between
 *                                  commands
 *   state.status === 'ended'       it closed by itself: say why (`reason`) and
 *                                  offer to enable again
 *
 *   automationBridge.enable({ confirmLoad })   from 'off' or 'ended'; ignored
 *                                              in the other two
 *   automationBridge.disable()                 the user's switch; also clears
 *                                              'ended'. Call it on unmount
 *
 *   confirmLoad(signal) asks whether the agent may replace the project on
 *   screen, and resolves to the answer. It is called for the first load of a
 *   session only, and only when there is work to lose. `signal` aborts when the
 *   question is moot (the command ran out of time, the link was turned off):
 *   close the dialog then.
 *
 * Leaving the page or the editor turns it off without the interface's help.
 */

import { getApiBase } from './apiBase';
import {
  asAutomationError,
  AutomationError,
  createAutomationCommands,
  type AutomationCommands,
  type AutomationCommandsOptions,
} from './automationCommands';
import { hasEditorCommand, subscribeEditorCommands } from './editorCommands';

export type AutomationEndReason =
  /** No command came for too long. */
  | 'idle'
  /** The session reached its maximum age. */
  | 'max_age'
  /** The server has as many sessions as it takes. */
  | 'server_full'
  /** The API does not take connections from this page's address. It accepts the
   *  socket first and then closes it, so this comes after an open. */
  | 'origin_refused'
  /** The two sides speak different versions. */
  | 'protocol'
  /** A message over the size limit closed the link. */
  | 'too_large'
  /** It never got as far as a code: no API, or a proxy that does not pass WebSockets. */
  | 'unreachable'
  /** It was on and the connection dropped. */
  | 'connection_lost';

export type AutomationActivityKind =
  | 'load'
  | 'run'
  | 'stop'
  | 'reset'
  | 'read'
  | 'press'
  | 'set'
  | 'serial'
  | 'wait'
  /** Anything this tab has no words for. */
  | 'other';

/** What a command does, in short, for the user to see. */
export interface AutomationActivity {
  readonly kind: AutomationActivityKind;
  /** For 'press' the keys, or the button's id; for 'set' the part's id. It is
   *  text from the agent, already cut short: show it as plain text only. */
  readonly detail: string | null;
}

export type AutomationBridgeState =
  | { readonly status: 'off' }
  | { readonly status: 'connecting' }
  | {
      readonly status: 'on';
      readonly code: string;
      readonly expiresAt: number;
      readonly idleExpiresAt: number;
      readonly activity: AutomationActivity | null;
    }
  | { readonly status: 'ended'; readonly reason: AutomationEndReason };

export interface AutomationEnableOptions {
  confirmLoad: AutomationCommandsOptions['confirmLoad'];
}

export interface AutomationBridge {
  getState: () => AutomationBridgeState;
  subscribe: (listener: () => void) => () => void;
  enable: (options: AutomationEnableOptions) => void;
  disable: () => void;
}

/** What the bridge needs from outside; tests replace it. */
export interface AutomationBridgeDeps {
  createSocket: (url: string) => WebSocket;
  createCommands: (options: AutomationCommandsOptions) => AutomationCommands;
  /** Epoch ms. */
  now: () => number;
}

const PROTOCOL_VERSION = 1;
const CLOSE_OFF = 1000;
const CLOSE_TOO_LARGE = 1009;
const CLOSE_PROTOCOL = 4400;
const CLOSE_ORIGIN = 4403;
const CLOSE_EXPIRED = 4408;
const CLOSE_TRY_LATER = 1013;
/** The close reason that tells the maximum age from idleness. */
const REASON_MAX_AGE = 'max_age';

const READY_TIMEOUT_MS = 10_000;
const DEFAULT_COMMAND_MS = 50_000;
const MAX_COMMAND_MS = 110_000;
/** The API closes the link on a frame over 1 MiB; this leaves it some room. */
const MAX_FRAME_BYTES = 900_000;
const MAX_DETAIL_CHARS = 24;
/** As many steps as a command may have. */
const MAX_STEPS = 50;

// WebSocket.CONNECTING and OPEN, by number: a global stand-in may lack them.
const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;

const OFF: AutomationBridgeState = { status: 'off' };

interface PendingCommand {
  id: string;
  name: string;
  params: unknown;
  timeoutMs: number;
  receivedAt: number;
}

interface Session {
  socket: WebSocket;
  commands: AutomationCommands;
  /** The command being run, if any. */
  running: { id: string; controller: AbortController } | null;
  /** The command that came while a cancelled one was still letting go. */
  queued: PendingCommand | null;
  idleMs: number;
  /** Undoes the timer and the page listeners. */
  cleanup: () => void;
}

function automationSocketUrl(): string {
  const url = new URL(`${getApiBase()}/automation/ws`, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

function endReason(closeCode: number, closeReason: string, wasOn: boolean): AutomationEndReason {
  switch (closeCode) {
    case CLOSE_EXPIRED:
      return closeReason === REASON_MAX_AGE ? 'max_age' : 'idle';
    case CLOSE_TRY_LATER:
      return 'server_full';
    case CLOSE_ORIGIN:
      return 'origin_refused';
    case CLOSE_PROTOCOL:
      return 'protocol';
    case CLOSE_TOO_LARGE:
      return 'too_large';
    default:
      return wasOn ? 'connection_lost' : 'unreachable';
  }
}

/** Text from the agent, made safe to show on one line: no line breaks, control
 *  or direction characters, and short. */
function shortText(raw: string): string | null {
  const clean = [...raw.slice(0, 200).replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim()];
  if (clean.length === 0) return null;
  return clean.length > MAX_DETAIL_CHARS
    ? `${clean.slice(0, MAX_DETAIL_CHARS - 1).join('')}…`
    : clean.join('');
}

const fieldsOf = (raw: unknown): Record<string, unknown> =>
  typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};

/** Sums an `act` up by the step that says most: a press, a change, a serial
 *  text, and only then a wait. Nothing here has been validated yet. */
function activityOfSteps(raw: unknown): AutomationActivity {
  const steps = Array.isArray(raw) ? raw.slice(0, MAX_STEPS).map(fieldsOf) : [];
  const idOf = (step: Record<string, unknown> | undefined) =>
    typeof step?.component_id === 'string' ? shortText(step.component_id) : null;

  const presses = steps.filter((s) => s.do === 'press');
  const keys = presses.map((s) => (typeof s.keys === 'string' ? s.keys.slice(0, 64) : '')).join('');
  const pressed = shortText(keys) ?? idOf(presses[0]);
  if (pressed !== null) return { kind: 'press', detail: pressed };
  const changed = idOf(steps.find((s) => s.do === 'set'));
  if (changed !== null) return { kind: 'set', detail: changed };
  if (steps.some((s) => s.do === 'serial')) return { kind: 'serial', detail: null };
  if (steps.some((s) => s.do === 'wait' || s.do === 'pause')) return { kind: 'wait', detail: null };
  return { kind: 'other', detail: null };
}

function activityOf(name: string, rawParams: unknown): AutomationActivity {
  const params = fieldsOf(rawParams);
  if (name === 'act') return activityOfSteps(params.steps);
  if (name === 'load' || name === 'read') return { kind: name, detail: null };
  if (name === 'control') {
    const { action } = params;
    if (action === 'run' || action === 'stop' || action === 'reset') {
      return { kind: action, detail: null };
    }
  }
  return { kind: 'other', detail: null };
}

function parseMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const message = parsed as Record<string, unknown>;
    return message.v === PROTOCOL_VERSION ? message : null;
  } catch {
    return null;
  }
}

const frameOf = (message: Record<string, unknown>) =>
  JSON.stringify({ v: PROTOCOL_VERSION, ...message });

const tooBig = (text: string) => new TextEncoder().encode(text).length > MAX_FRAME_BYTES;

const seconds = (raw: unknown, fallback: number) =>
  (typeof raw === 'number' && raw > 0 ? raw : fallback) * 1000;

export function createAutomationBridge(
  overrides: Partial<AutomationBridgeDeps> = {},
): AutomationBridge {
  const deps: AutomationBridgeDeps = {
    createSocket: (url) => new WebSocket(url),
    createCommands: createAutomationCommands,
    now: () => Date.now(),
    ...overrides,
  };

  let state: AutomationBridgeState = OFF;
  let session: Session | null = null;
  const listeners = new Set<() => void>();

  function setState(next: AutomationBridgeState): void {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  /** Ends the session, whoever asked. The command goes first: aborting it lets
   *  go of any key it holds before anything else happens. */
  function end(next: AutomationBridgeState, closeCode: number): void {
    const ending = session;
    if (ending) {
      session = null;
      ending.queued = null;
      ending.running?.controller.abort();
      ending.commands.dispose();
      ending.cleanup();
      const { socket } = ending;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      if (socket.readyState === SOCKET_CONNECTING || socket.readyState === SOCKET_OPEN) {
        socket.close(closeCode);
      }
    }
    if (state !== next) setState(next);
  }

  function send(to: Session, message: string): void {
    if (session === to && to.socket.readyState === SOCKET_OPEN) to.socket.send(message);
  }

  function sendError(to: Session, id: string, err: AutomationError): void {
    const { code, message } = err;
    const frame = (details: Record<string, unknown>) =>
      frameOf({ type: 'result', id, ok: false, error: { code, message, details } });
    let text = frame(err.details);
    if (tooBig(text)) {
      // What failed matters more than the state it left, which can be read.
      const { failed_step, steps } = err.details;
      text = frame({ failed_step, steps });
    }
    send(to, text);
  }

  function sendResult(to: Session, id: string, result: unknown): void {
    const text = frameOf({ type: 'result', id, ok: true, result });
    if (!tooBig(text)) {
      send(to, text);
      return;
    }
    const steps = (result as { steps?: unknown } | null)?.steps;
    sendError(
      to,
      id,
      new AutomationError(
        'too_large',
        'The command was carried out, but its answer is too large. Read fewer components at a time.',
        steps === undefined ? {} : { steps },
      ),
    );
  }

  function touch(to: Session, activity: AutomationActivity | null): void {
    if (session !== to || state.status !== 'on') return;
    setState({ ...state, activity, idleExpiresAt: deps.now() + to.idleMs });
  }

  function receiveCommand(to: Session, message: Record<string, unknown>, id: string): void {
    const asked = message.timeout_ms;
    const command: PendingCommand = {
      id,
      name: String(message.name),
      params: message.params,
      timeoutMs:
        typeof asked === 'number' && asked > 0 ? Math.min(asked, MAX_COMMAND_MS) : DEFAULT_COMMAND_MS,
      receivedAt: deps.now(),
    };
    if (!to.running) {
      void runCommand(to, command);
    } else if (to.running.controller.signal.aborted && !to.queued) {
      // The API is done with a command the moment it cancels it, and may send
      // the next one while this tab is still letting go of a button.
      to.queued = command;
    } else {
      sendError(to, id, new AutomationError('busy', 'Another command is still running in this tab.'));
    }
  }

  async function runCommand(to: Session, command: PendingCommand): Promise<void> {
    const { id, name, params } = command;
    const controller = new AbortController();
    const { signal } = controller;
    to.running = { id, controller };
    touch(to, activityOf(name, params));
    // The API has been counting since it sent the command.
    const timeoutMs = Math.max(1, command.timeoutMs - (deps.now() - command.receivedAt));
    let reply: () => void;
    try {
      const result = await to.commands.execute(name, params, { signal, timeoutMs });
      reply = () => sendResult(to, id, result);
    } catch (err) {
      reply = () => sendError(to, id, asAutomationError(err));
    }
    // Free before the answer leaves: the next command may follow right behind.
    to.running = null;
    const next = to.queued;
    to.queued = null;
    // Nobody waits for the answer to a cancelled command.
    if (!signal.aborted) reply();
    if (session !== to) return;
    if (next) void runCommand(to, next);
    else touch(to, null);
  }

  function cancelCommand(to: Session, id: string): void {
    if (to.queued?.id === id) to.queued = null;
    else if (to.running?.id === id) to.running.controller.abort();
  }

  function onMessage(from: Session, data: unknown): void {
    if (session !== from) return;
    if (!handleMessage(from, parseMessage(data))) {
      end({ status: 'ended', reason: 'protocol' }, CLOSE_PROTOCOL);
    }
  }

  /** False for a message the protocol does not have at this point. */
  function handleMessage(from: Session, message: Record<string, unknown> | null): boolean {
    if (!message) return false;
    if (message.type === 'ready') {
      if (state.status !== 'connecting') return false;
      if (typeof message.code !== 'string' || message.code === '') return false;
      from.idleMs = seconds(message.idle_timeout_s, 1800);
      const now = deps.now();
      setState({
        status: 'on',
        code: message.code,
        expiresAt: now + seconds(message.max_age_s, 14_400),
        idleExpiresAt: now + from.idleMs,
        activity: null,
      });
      return true;
    }
    // Commands are for a session the user can see, and so can turn off.
    if (state.status !== 'on' || typeof message.id !== 'string') return false;
    if (message.type === 'command') receiveCommand(from, message, message.id);
    else if (message.type === 'cancel') cancelCommand(from, message.id);
    else return false;
    return true;
  }

  function enable({ confirmLoad }: AutomationEnableOptions): void {
    if (session) return;
    let socket: WebSocket;
    try {
      socket = deps.createSocket(automationSocketUrl());
    } catch {
      // The browser refuses the address outright (ws: from an https: page).
      setState({ status: 'ended', reason: 'unreachable' });
      return;
    }

    const timer = setTimeout(() => {
      if (session === opened && state.status === 'connecting') {
        end({ status: 'ended', reason: 'unreachable' }, CLOSE_OFF);
      }
    }, READY_TIMEOUT_MS);
    // A page kept for the Back button would come back with a dead session.
    window.addEventListener('pagehide', disable);
    // The toolbar takes its commands with it when the editor goes. One that is
    // only being remounted has put them back by the next task.
    let inEditor = hasEditorCommand('sim.run');
    const offCommands = subscribeEditorCommands(() => {
      if (hasEditorCommand('sim.run')) {
        inEditor = true;
        return;
      }
      if (!inEditor) return;
      setTimeout(() => {
        if (session === opened && !hasEditorCommand('sim.run')) disable();
      }, 0);
    });

    const opened: Session = {
      socket,
      commands: deps.createCommands({ confirmLoad }),
      running: null,
      queued: null,
      idleMs: 0,
      cleanup: () => {
        clearTimeout(timer);
        window.removeEventListener('pagehide', disable);
        offCommands();
      },
    };
    session = opened;
    socket.onopen = () => send(opened, frameOf({ type: 'hello' }));
    socket.onmessage = (e: MessageEvent) => onMessage(opened, e.data);
    socket.onclose = (e: CloseEvent) => {
      if (session !== opened) return;
      end({ status: 'ended', reason: endReason(e.code, e.reason, state.status === 'on') }, CLOSE_OFF);
    };
    setState({ status: 'connecting' });
  }

  function disable(): void {
    end(OFF, CLOSE_OFF);
  }

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    enable,
    disable,
  };
}

/** The bridge of this tab. */
export const automationBridge = createAutomationBridge();
