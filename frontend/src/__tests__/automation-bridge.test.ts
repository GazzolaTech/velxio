// @vitest-environment jsdom
/**
 * The link between the tab and the API (lib/automationBridge): nothing is
 * opened before the user enables it, the code stays in memory, and turning it
 * off stops whatever was running.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAutomationBridge,
  type AutomationBridge,
  type AutomationBridgeState,
} from '../lib/automationBridge';
import {
  AutomationError,
  type AutomationCommands,
  type AutomationExecuteOptions,
} from '../lib/automationCommands';
import { registerEditorCommand } from '../lib/editorCommands';

const CODE = 'vlx_test-code';

class FakeSocket {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  closedWith: number | undefined;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;

  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }
  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  // The server's side.
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify({ v: 1, ...message }) });
  }
  drop(code: number, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  get results(): Array<Record<string, unknown>> {
    return this.sent.filter((m) => m.type === 'result');
  }
}

interface Execution {
  name: string;
  params: unknown;
  options: AutomationExecuteOptions;
  resolve: (result: unknown) => void;
  reject: (err: unknown) => void;
}

let sockets: FakeSocket[];
let urls: string[];
let executions: Execution[];
let bridge: AutomationBridge;
let now: number;
const dispose = vi.fn();

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  sockets = [];
  urls = [];
  executions = [];
  now = 1_000_000;
  dispose.mockClear();
  const commands: AutomationCommands = {
    execute: (name, params, options) =>
      new Promise((resolve, reject) => executions.push({ name, params, options, resolve, reject })),
    dispose,
  };
  bridge = createAutomationBridge({
    createSocket: (url) => {
      const socket = new FakeSocket();
      urls.push(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    createCommands: () => commands,
    now: () => now,
  });
});

afterEach(() => {
  bridge.disable();
  vi.useRealTimers();
});

function enable(): FakeSocket {
  bridge.enable({ confirmLoad: async () => true });
  return sockets[sockets.length - 1]!;
}

function turnOn(): FakeSocket {
  const socket = enable();
  socket.open();
  socket.receive({ type: 'ready', code: CODE, idle_timeout_s: 1800, max_age_s: 14400 });
  return socket;
}

const command = (id: string, timeout_ms = 50_000) => ({
  type: 'command',
  id,
  name: 'read',
  params: { serial_since: null },
  timeout_ms,
});

describe('turning it on', () => {
  it('opens no socket until it is enabled', () => {
    expect(sockets).toEqual([]);
    expect(bridge.getState()).toEqual({ status: 'off' });
  });

  it('says hello, and is on once the code comes', () => {
    const seen: AutomationBridgeState[] = [];
    bridge.subscribe(() => seen.push(bridge.getState()));
    const socket = enable();
    expect(socket.sent).toEqual([]);
    socket.open();
    expect(socket.sent).toEqual([{ v: 1, type: 'hello' }]);
    socket.receive({ type: 'ready', code: CODE, idle_timeout_s: 1800, max_age_s: 14400 });
    expect(seen).toEqual([
      { status: 'connecting' },
      {
        status: 'on',
        code: CODE,
        expiresAt: now + 14_400_000,
        idleExpiresAt: now + 1_800_000,
        activity: null,
      },
    ]);
  });

  it('a second enable does nothing', () => {
    turnOn();
    enable();
    expect(sockets).toHaveLength(1);
  });

  it('keeps the code out of the URL, storage and the console', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const store = vi.spyOn(Storage.prototype, 'setItem');
    try {
      const socket = turnOn();
      socket.drop(1006);
      expect(urls[0]).toMatch(/^ws:\/\/[^/]+\/api\/automation\/ws$/);
      expect(store).not.toHaveBeenCalled();
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      expect(JSON.stringify(bridge.getState())).not.toContain(CODE);
    } finally {
      store.mockRestore();
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('gives up when no code comes', () => {
    vi.useFakeTimers();
    const socket = enable();
    socket.open();
    vi.advanceTimersByTime(10_000);
    expect(bridge.getState()).toEqual({ status: 'ended', reason: 'unreachable' });
    expect(socket.closedWith).toBe(1000);
  });
});

describe('commands', () => {
  it('runs one and answers with its id', async () => {
    const socket = turnOn();
    now += 60_000;
    socket.receive(command('c1'));
    expect(executions[0]).toMatchObject({ name: 'read', params: { serial_since: null } });
    expect(executions[0]!.options.timeoutMs).toBe(50_000);
    expect(bridge.getState()).toMatchObject({
      activity: { kind: 'read', detail: null },
      idleExpiresAt: now + 1_800_000,
    });
    executions[0]!.resolve({ phase: 'stopped' });
    await settle();
    expect(socket.results).toEqual([
      { v: 1, type: 'result', id: 'c1', ok: true, result: { phase: 'stopped' } },
    ]);
    expect(bridge.getState()).toMatchObject({ activity: null });
  });

  it('passes an error on with its code and details', async () => {
    const socket = turnOn();
    socket.receive(command('c1'));
    executions[0]!.reject(new AutomationError('tab_hidden', 'hidden', { failed_step: 0 }));
    await settle();
    expect(socket.results[0]).toMatchObject({
      ok: false,
      error: { code: 'tab_hidden', message: 'hidden', details: { failed_step: 0 } },
    });
  });

  it('refuses a second command while one runs', () => {
    const socket = turnOn();
    socket.receive(command('c1'));
    socket.receive(command('c2'));
    expect(executions).toHaveLength(1);
    expect(socket.results[0]).toMatchObject({ id: 'c2', ok: false, error: { code: 'busy' } });
  });

  it('holds the command after a cancel until the cancelled one has let go', async () => {
    const socket = turnOn();
    socket.receive(command('c1'));
    socket.receive({ type: 'cancel', id: 'c1' });
    expect(executions[0]!.options.signal.aborted).toBe(true);

    socket.receive(command('c2', 50_000));
    now += 300;
    expect(executions).toHaveLength(1);
    expect(socket.results).toEqual([]);

    executions[0]!.reject(new AutomationError('timeout', 'cancelled'));
    await settle();
    expect(executions).toHaveLength(2);
    expect(executions[1]!.options.signal.aborted).toBe(false);
    // The API counts from when it sent the command.
    expect(executions[1]!.options.timeoutMs).toBe(49_700);

    executions[1]!.resolve({});
    await settle();
    // Nothing was ever said about the cancelled one.
    expect(socket.results.map((m) => m.id)).toEqual(['c2']);
  });

  it('a cancel for another command changes nothing, and one for the held command drops it', async () => {
    const socket = turnOn();
    socket.receive(command('c1'));
    socket.receive({ type: 'cancel', id: 'c0' });
    expect(executions[0]!.options.signal.aborted).toBe(false);

    socket.receive({ type: 'cancel', id: 'c1' });
    socket.receive(command('c2'));
    socket.receive({ type: 'cancel', id: 'c2' });
    executions[0]!.reject(new AutomationError('timeout', 'cancelled'));
    await settle();
    expect(executions).toHaveLength(1);
    expect(bridge.getState()).toMatchObject({ status: 'on', activity: null });
  });

  it('never sends a frame over the limit', async () => {
    const socket = turnOn();
    const send = vi.spyOn(socket, 'send');
    const steps = [{ index: 0, ok: true, elapsed_ms: 1 }];
    // Three bytes each: under the limit in characters, over it in bytes.
    const huge = '█'.repeat(400_000);

    socket.receive(command('c1'));
    executions[0]!.resolve({ steps, state: huge });
    await settle();
    socket.receive(command('c2'));
    executions[1]!.reject(new AutomationError('wait_timeout', 'no', { failed_step: 0, steps, state: huge }));
    await settle();

    expect(socket.results[0]).toMatchObject({ error: { code: 'too_large', details: { steps } } });
    expect(socket.results[1]).toMatchObject({
      error: { code: 'wait_timeout', details: { failed_step: 0, steps } },
    });
    for (const [text] of send.mock.calls) {
      expect(new TextEncoder().encode(text).length).toBeLessThan(1_000_000);
    }
  });
});

describe('what a command does, in short', () => {
  const press = (keys: unknown, component_id: unknown = 'keypad1') => ({
    do: 'press',
    component_id,
    keys,
  });
  const wait = { do: 'wait', for: { type: 'serial', contains: 'OK' } };

  it.each([
    ['load', { vlx: {} }, 'load', null],
    ['control', { action: 'run' }, 'run', null],
    ['control', { action: 'stop' }, 'stop', null],
    ['control', { action: 'reset' }, 'reset', null],
    ['control', { action: 'explode' }, 'other', null],
    ['act', { steps: [wait, press('12'), { do: 'pause', ms: 5 }, press('34#')] }, 'press', '1234#'],
    ['act', { steps: [press(undefined, 'btn1')] }, 'press', 'btn1'],
    ['act', { steps: [wait, { do: 'set', component_id: 'dht1' }] }, 'set', 'dht1'],
    ['act', { steps: [{ do: 'serial', text: 'secret' }, wait] }, 'serial', null],
    ['act', { steps: [wait] }, 'wait', null],
    ['act', { steps: [null, 7, press(3, 9)] }, 'other', null],
    ['act', { steps: 'x' }, 'other', null],
    ['act', null, 'other', null],
  ])('%s %j', (name, params, kind, detail) => {
    const socket = turnOn();
    socket.receive({ ...command('c1'), name, params });
    expect(bridge.getState()).toMatchObject({ activity: { kind, detail } });
  });

  it('cuts the text of the agent and keeps it on one line', () => {
    const socket = turnOn();
    const steps = [press(undefined, `a\n\u202eb${'x'.repeat(5000)}`)];
    socket.receive({ ...command('c1'), name: 'act', params: { steps } });
    expect(bridge.getState()).toMatchObject({
      activity: { kind: 'press', detail: `a b${'x'.repeat(20)}…` },
    });
  });
});

describe('what the protocol does not have', () => {
  const closesWithProtocol = (socket: FakeSocket) => {
    expect(socket.closedWith).toBe(4400);
    expect(bridge.getState()).toEqual({ status: 'ended', reason: 'protocol' });
  };

  it.each([
    ['text that is not JSON', 'not json'],
    ['JSON that is not an object', '[]'],
    ['another version', JSON.stringify({ v: 2, ...command('c1') })],
    ['an unknown type', JSON.stringify({ v: 1, type: 'ping' })],
    ['an unknown type with an id', JSON.stringify({ v: 1, type: 'ping', id: 'c1' })],
    ['a command with no id', JSON.stringify({ v: 1, type: 'command', name: 'read' })],
  ])('closes with 4400 on %s', (_name, data) => {
    const socket = turnOn();
    socket.onmessage?.({ data });
    closesWithProtocol(socket);
    expect(executions).toEqual([]);
  });

  it('closes with 4400 on a command before the code', () => {
    const socket = enable();
    socket.open();
    socket.receive(command('c1'));
    closesWithProtocol(socket);
    expect(executions).toEqual([]);
  });
});

describe('turning it off', () => {
  it('stops the command, closes the socket and forgets the code', async () => {
    const socket = turnOn();
    socket.receive(command('c1'));
    let abortedBeforeClose = false;
    executions[0]!.options.signal.addEventListener('abort', () => {
      abortedBeforeClose = socket.closedWith === undefined;
    });
    bridge.disable();
    expect(abortedBeforeClose).toBe(true);
    expect(socket.closedWith).toBe(1000);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(bridge.getState()).toEqual({ status: 'off' });

    executions[0]!.reject(new AutomationError('timeout', 'cancelled'));
    await settle();
    expect(socket.results).toEqual([]);
    expect(bridge.getState()).toEqual({ status: 'off' });
  });

  it.each([
    [4408, 'idle', 'idle'],
    [4408, 'max_age', 'max_age'],
    [4408, '', 'idle'],
    [1013, '', 'server_full'],
    [4400, '', 'protocol'],
    [1009, '', 'too_large'],
    [1006, '', 'connection_lost'],
  ])('says why when the API closes with %i "%s"', (code, closeReason, reason) => {
    const socket = turnOn();
    socket.receive(command('c1'));
    socket.drop(code, closeReason);
    expect(executions[0]!.options.signal.aborted).toBe(true);
    expect(bridge.getState()).toEqual({ status: 'ended', reason });
  });

  it('a refused origin opens first and then closes with 4403', () => {
    const socket = enable();
    socket.open();
    expect(bridge.getState()).toEqual({ status: 'connecting' });
    socket.drop(4403);
    expect(bridge.getState()).toEqual({ status: 'ended', reason: 'origin_refused' });
  });

  it('can be enabled again after it ended', () => {
    turnOn().drop(4408);
    enable();
    expect(sockets).toHaveLength(2);
    expect(bridge.getState()).toEqual({ status: 'connecting' });
  });

  it('leaving the page turns it off', () => {
    const socket = turnOn();
    window.dispatchEvent(new Event('pagehide'));
    expect(socket.closedWith).toBe(1000);
    expect(bridge.getState()).toEqual({ status: 'off' });
  });

  it('leaving the editor turns it off, a remount of the toolbar does not', () => {
    vi.useFakeTimers();
    const offFirst = registerEditorCommand('sim.run', () => {});
    turnOn();
    offFirst();
    const offSecond = registerEditorCommand('sim.run', () => {});
    vi.advanceTimersByTime(1);
    expect(bridge.getState().status).toBe('on');

    offSecond();
    vi.advanceTimersByTime(1);
    expect(bridge.getState()).toEqual({ status: 'off' });
  });
});
