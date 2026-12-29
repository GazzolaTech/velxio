// @vitest-environment jsdom
/**
 * The bar that lets an AI agent into the simulation of this tab
 * (components/editor/AgentControl): nothing connects before the user says so,
 * the request to replace the project never takes the focus, and going away
 * turns it off.
 */
import { createElement, act, Fragment } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AutomationActivity,
  AutomationBridgeState,
  AutomationEnableOptions,
  AutomationEndReason,
} from '../lib/automationBridge';

const fake = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let state: unknown = { status: 'off' };
  return {
    listeners,
    get: () => state,
    set: (next: unknown) => {
      state = next;
      for (const listener of [...listeners]) listener();
    },
  };
});
const enable = vi.hoisted(() => vi.fn());
const disable = vi.hoisted(() => vi.fn());

vi.mock('../lib/automationBridge', () => ({
  automationBridge: {
    getState: fake.get,
    subscribe: (listener: () => void) => {
      fake.listeners.add(listener);
      return () => fake.listeners.delete(listener);
    },
    enable,
    disable,
  },
}));

import '../i18n';
import { AgentControl } from '../components/editor/AgentControl';
import { EditorMenuBar } from '../components/editor/EditorMenuBar';
import { MessageDialogHost } from '../components/ui/MessageDialogHost';
import { useMessageDialogStore } from '../store/useMessageDialogStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CODE = 'vlx_test-code';
const MINUTE = 60_000;

let host: HTMLDivElement;
let root: Root;
let up: boolean;

const setState = (next: AutomationBridgeState) => act(async () => fake.set(next));
const on = (activity: AutomationActivity | null = null, idleLeft = 30 * MINUTE) =>
  setState({
    status: 'on',
    code: CODE,
    expiresAt: Date.now() + 240 * MINUTE,
    idleExpiresAt: Date.now() + idleLeft,
    activity,
  });
const unmount = async () => {
  if (!up) return;
  up = false;
  await act(async () => root.unmount());
};

beforeEach(async () => {
  fake.set({ status: 'off' });
  enable.mockReset().mockImplementation(() => fake.set({ status: 'connecting' }));
  disable.mockReset().mockImplementation(() => fake.set({ status: 'off' }));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  up = true;
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          Fragment,
          null,
          createElement(EditorMenuBar),
          createElement(AgentControl),
          createElement(MessageDialogHost),
        ),
      ),
    );
  });
});

afterEach(async () => {
  await unmount();
  host.remove();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
});

const bar = () => host.querySelector<HTMLElement>('.agent-bar');
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};
const click = (label: string) => act(async () => button(label).click());
const field = () => bar()!.querySelector('input')!;

async function askFromMenu(): Promise<void> {
  await act(async () => host.querySelector<HTMLButtonElement>('[data-menu="run"]')!.click());
  await click('Turn on AI agent');
}
async function turnOn(): Promise<AutomationEnableOptions> {
  await askFromMenu();
  await click('Turn on');
  await on();
  return enable.mock.calls[0]![0] as AutomationEnableOptions;
}

describe('turning it on', () => {
  it('asks first, and connects to nothing on Cancel', async () => {
    expect(bar()).toBeNull();
    await askFromMenu();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('press buttons');
    expect(enable).not.toHaveBeenCalled();
    await click('Cancel');
    expect(enable).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[data-menu="run"]'));
  });

  it('shows the code once it comes, and stores it nowhere', async () => {
    const store = vi.spyOn(Storage.prototype, 'setItem');
    try {
      await askFromMenu();
      await click('Turn on');
      expect(enable).toHaveBeenCalledTimes(1);
      expect(bar()!.textContent).toContain('Turning on');
      await on();
      expect(field().value).toBe(CODE);
      expect(field().readOnly).toBe(true);
      expect(bar()!.textContent).toContain('Valid for 30 more min');
      expect(document.activeElement).toBe(button('Copy'));
      for (const call of store.mock.calls) expect(call.join()).not.toContain(CODE);
    } finally {
      store.mockRestore();
    }
  });

  it('leaves the focus where the user is typing', async () => {
    const editor = document.createElement('textarea');
    host.appendChild(editor);
    await askFromMenu();
    await click('Turn on');
    editor.focus();
    await on();
    expect(document.activeElement).toBe(editor);
  });
});

describe('turning it off', () => {
  it('from the bar and from the menu', async () => {
    await turnOn();
    await click('Turn off');
    expect(disable).toHaveBeenCalledTimes(1);
    expect(bar()).toBeNull();

    await on();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-menu="run"]')!.click());
    await click('Turn off AI agent');
    expect(disable).toHaveBeenCalledTimes(2);
  });

  it('when the editor goes away', async () => {
    await turnOn();
    await unmount();
    expect(disable).toHaveBeenCalled();
  });

  it('a question left open is answered no when the editor goes away', async () => {
    await askFromMenu();
    await unmount();
    expect(useMessageDialogStore.getState().open).toBe(false);
    expect(enable).not.toHaveBeenCalled();
  });
});

describe('what the agent does', () => {
  it('is said while it lasts and a little after, as plain text', async () => {
    // Not setImmediate, which act() needs.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await turnOn();
    await on({ kind: 'press', detail: '<b>12</b>' });
    expect(bar()!.textContent).toContain('Agent pressing <b>12</b>');
    expect(bar()!.querySelector('b')).toBeNull();
    await on();
    expect(bar()!.textContent).toContain('Agent pressing');
    await act(async () => vi.advanceTimersByTime(800));
    expect(bar()!.textContent).toContain('Agent on');
    // The agent has the code by now.
    expect(bar()!.textContent).not.toContain('Paste the code');
  });
});

describe('the request to open another project', () => {
  async function ask() {
    const { confirmLoad } = await turnOn();
    const editor = document.createElement('textarea');
    host.appendChild(editor);
    editor.focus();
    const controller = new AbortController();
    let answer: Promise<boolean>;
    await act(async () => {
      answer = confirmLoad(controller.signal);
    });
    expect(bar()!.textContent).toContain('wants to open another project');
    expect(document.activeElement).toBe(editor);
    return { answer: answer!, controller };
  }

  it.each([
    ['Allow', true],
    ['Refuse', false],
  ])('%s', async (label, allowed) => {
    const { answer } = await ask();
    await click(label);
    await expect(answer).resolves.toBe(allowed);
    expect(field().value).toBe(CODE);
  });

  it('goes away unanswered, as a no, when the command is over', async () => {
    const { answer, controller } = await ask();
    await act(async () => controller.abort());
    await expect(answer).resolves.toBe(false);
    expect(bar()!.textContent).not.toContain('wants to open');
  });
});

describe('when it ends by itself', () => {
  it.each<[AutomationEndReason, string]>([
    ['idle', 'Turned off for inactivity'],
    ['max_age', 'Turned off after 4 hours'],
    ['connection_lost', 'Connection lost'],
    ['unreachable', 'Could not turn on'],
    ['server_full', 'Server full. Try again later.'],
    ['origin_refused', 'does not accept agents'],
    ['protocol', 'Reload the page'],
    ['too_large', 'too large'],
  ])('says why: %s', async (reason, said) => {
    await setState({ status: 'ended', reason });
    expect(bar()!.textContent).toContain(said);
  });

  it('asks again before connecting again, and can be dismissed', async () => {
    await setState({ status: 'ended', reason: 'connection_lost' });
    await click('Turn on again');
    expect(enable).not.toHaveBeenCalled();
    await click('Cancel');
    expect(document.activeElement).toBe(button('Turn on again'));
    await act(async () => bar()!.querySelector<HTMLButtonElement>('.agent-bar__dismiss')!.click());
    expect(bar()).toBeNull();
  });
});

describe('copying the code', () => {
  it('uses the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await turnOn();
    await click('Copy');
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(button('Copied')).toBeTruthy();
  });

  it('falls back to the old command where there is no clipboard', async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    await turnOn();
    await click('Copy');
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.activeElement).toBe(button('Copied'));
  });

  it('leaves the code selected when neither works', async () => {
    await turnOn();
    await click('Copy');
    expect(button('Use Ctrl+C')).toBeTruthy();
    expect(document.activeElement).toBe(field());
    expect(field().selectionEnd! - field().selectionStart!).toBe(CODE.length);
  });
});
