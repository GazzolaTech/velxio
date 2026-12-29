/**
 * The worker of an ESP32 is told at the start which pads the circuit holds.
 *
 * It puts a pad at its internal pull the moment the sketch turns that on, and a
 * button held down from before the start would read HIGH in setup() if nobody
 * had said so. What the input connector pushes at Run finds no open socket.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

class ScriptedSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static last: ScriptedSocket | null = null;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  sent: Array<{ type: string; data?: Record<string, unknown> }> = [];
  constructor(_url: string) {
    ScriptedSocket.last = this;
  }
  send(frame: string): void {
    this.sent.push(JSON.parse(frame));
  }
  close(): void {
    this.readyState = ScriptedSocket.CLOSED;
  }
  open(): void {
    this.readyState = ScriptedSocket.OPEN;
    this.onopen?.();
  }
}
vi.stubGlobal('WebSocket', ScriptedSocket);

import { noteStraps } from '../simulation/pullSeeds';
import { Strength } from '../simulation/customChips/busLogic';
import { setBoardPinDrive } from '../simulation/customChips/busNets';
import {
  getBoardPinManager,
  getBoardSimulator,
  getEsp32Bridge,
  useSimulatorStore,
} from '../store/useSimulatorStore';

const store = () => useSimulatorStore.getState();
afterEach(() => {
  for (const b of [...store().boards]) store().removeBoard(b.id);
});

/** What the tab sends as the socket of an ESP32 opens, on a circuit that holds these pads. */
function start(
  straps: Array<[number, boolean]> | null,
  before: (boardId: string) => void = () => {},
) {
  const id = store().addBoard('esp32', 0, 0);
  if (straps) noteStraps(getBoardSimulator(id)!, new Map(straps));
  before(id);
  getEsp32Bridge(id)!.connect();
  const socket = ScriptedSocket.last!;
  socket.open();
  return socket.sent;
}
const levels = (sent: ScriptedSocket['sent']) =>
  sent.filter((m) => m.type === 'esp32_gpio_in').map((m) => m.data);

describe('the start of an ESP32 in QEMU', () => {
  it('is followed at once by the level of each pad the circuit holds', () => {
    const sent = start([
      [4, false],
      [34, true],
    ]);
    expect(sent[0]!.type).toBe('start_esp32');
    expect(levels(sent)).toEqual([
      { pin: 4, state: 0 },
      { pin: 34, state: 1 },
    ]);
  });

  it('leaves out a pad that a chip of the tab drives', () => {
    const sent = start([[4, true]], (id) => {
      const low = { value: 0 as const, strength: Strength.STRONG };
      setBoardPinDrive(getBoardPinManager(id)!, 4, 'chip::OUT', low, () => {});
    });
    expect(levels(sent)).toEqual([]);
  });

  it('says nothing of a circuit that has not been solved', () => {
    expect(levels(start(null))).toEqual([]);
  });
});
