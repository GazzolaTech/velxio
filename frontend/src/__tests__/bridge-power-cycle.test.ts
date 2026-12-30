// @vitest-environment node
/**
 * The power cut and given back at once: the ESP32 bridge opens a new session
 * while the old socket is still closing, and what that one still says, or its
 * end, must not be taken for the new session's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Esp32Bridge } from '../simulation/Esp32Bridge';

/** A socket whose close is only heard when the server answers it. */
class SlowSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: SlowSocket[] = [];
  readyState = SlowSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    SlowSocket.all.push(this);
  }
  send() {}
  close() {
    this.readyState = SlowSocket.CLOSING;
  }
}

describe('an ESP32 switched off and on again', () => {
  beforeEach(() => {
    SlowSocket.all = [];
    vi.stubGlobal('WebSocket', SlowSocket);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps the new session when the old one ends', () => {
    const bridge = new Esp32Bridge('cycle-esp32', 'esp32');
    const gone = vi.fn();
    const heard = vi.fn();
    bridge.connect();
    const [first] = SlowSocket.all;
    first!.onopen?.();
    bridge.disconnect();

    bridge.connect();
    const second = SlowSocket.all[1]!;
    second.onopen?.();
    bridge.onDisconnected = gone;
    bridge.onSerialData = heard;
    first!.onmessage?.({ data: JSON.stringify({ type: 'serial_output', data: { data: 'old' } }) });
    first!.onclose?.({ code: 1000 });

    expect(heard).not.toHaveBeenCalled();
    expect(gone).not.toHaveBeenCalled();
    expect(bridge.connected).toBe(true);
    bridge.disconnect();
  });
});
