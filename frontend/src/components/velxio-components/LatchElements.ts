/**
 * LatchElements.ts: the motorized latch and the DRV8833 module that drives it.
 *
 * Tags defined:
 *   velxio-motorized-latch       bolt with a DC motor and two limit switches
 *   velxio-motor-driver-drv8833  dual H-bridge module, 12 pins
 *
 * Pin layout (CSS pixels):
 *   latch (190 x 104)   M+ (16, 104)  M- (32, 104)  ABERTO (64, 104)
 *                       GND (86, 104)  TRANCADO (112, 104)
 *   DRV8833 (104 x 64)  six pads along y 6, six along y 58, 16 apart
 *
 * The latch draws what simulation/latch computes; it holds no state of its own.
 */
import i18next from 'i18next';
import type { LatchView } from '../../simulation/latch/latchRuntime';
import {
  LatchWatcher,
  isForcing,
  latchFaults,
  latchStateKey,
  latchText,
  restingLatch,
} from './latchView';

const BODY = '#f8f4ee';
const STROKE = '#2a2a2a';
const LEAD = '#555555';
const COIL_LINE = '#8a5a00';
const FAULT = '#b45309';
const WARNING = '#fbbf24';
const DEAD = '#b91c1c';

type Pin = { name: string; x: number; y: number; number: number; signals: string[]; description?: string };

// ─── DRV8833 dual H-bridge module ────────────────────────────────────────────

const DRV_TOP = ['EEP', 'OUT1', 'OUT2', 'OUT3', 'OUT4', 'ULT'];
const DRV_BOTTOM = ['IN1', 'IN2', 'VCC', 'GND', 'IN4', 'IN3'];

function drv8833Pins(): Pin[] {
  const row = (names: string[], y: number, first: number): Pin[] =>
    names.map((name, i) => ({ name, x: 12 + i * 16, y, number: first + i, signals: [] }));
  return [...row(DRV_TOP, 6, 1), ...row(DRV_BOTTOM, 58, 7)];
}

class Drv8833Element extends HTMLElement {
  readonly pinInfo = drv8833Pins();
  constructor() {
    super();
    const pads = this.pinInfo
      .map(
        (p) => `
        <rect x="${p.x - 4}" y="${p.y - 4}" width="8" height="8" rx="1" fill="#d9b44a"/>
        <circle cx="${p.x}" cy="${p.y}" r="2" fill="#3a3a3a"/>
        <text x="${p.x}" y="${p.y < 32 ? 17 : 51}" text-anchor="middle" font-family="sans-serif" font-size="5" font-weight="bold" fill="#ffffff">${p.name}</text>`,
      )
      .join('');
    this.attachShadow({ mode: 'open' }).innerHTML = `
      <style>:host{display:inline-block;line-height:0}</style>
      <svg width="104" height="64" xmlns="http://www.w3.org/2000/svg">
        <rect x="0.75" y="0.75" width="102.5" height="62.5" rx="3" fill="#00733f" stroke="#004d2a" stroke-width="1.5"/>
        ${pads}
        <!-- Chip and its legs -->
        <path d="M34 24.5h36M34 41.5h36" stroke="#c9ccd1" stroke-width="3" stroke-dasharray="2 2.6"/>
        <rect x="32" y="25" width="40" height="16" rx="1" fill="#1f1f1f"/>
        <circle cx="35.5" cy="37.5" r="1.2" fill="#777777"/>
        <text x="52.5" y="35.5" text-anchor="middle" font-family="sans-serif" font-size="7" font-weight="bold" fill="#e5e7eb">DRV8833</text>
        <!-- Capacitor, resistor, power LED -->
        <rect x="80" y="26" width="8" height="13" rx="1" fill="#c8a165"/>
        <path d="M80 26h8v3h-8zM80 36h8v3h-8z" fill="#d9d9d9"/>
        <rect x="15" y="27" width="10" height="5" rx="0.5" fill="#222222"/>
        <rect x="15" y="35" width="10" height="5" rx="1" fill="#7a2a24"/>
      </svg>`;
  }
}

// ─── Motorized latch ─────────────────────────────────────────────────────────

const LATCH_PINS: Array<[name: string, x: number, role: string]> = [
  ['M+', 16, 'pinMotor'],
  ['M-', 32, 'pinMotor'],
  ['ABERTO', 64, 'pinLimit'],
  ['GND', 86, 'pinCommon'],
  ['TRANCADO', 112, 'pinLimit'],
];

function latchPins(): Pin[] {
  return LATCH_PINS.map(([name, x, role], i) => ({
    name,
    x,
    y: 104,
    number: i + 1,
    signals: [],
    // Read when it is shown, so it follows the language.
    get description() {
      return latchText(role);
    },
  }));
}

const warningSign = (x: number, y: number, s: number) => `
  <g transform="translate(${x},${y})">
    <path d="M0 ${-s * 0.55}L${s * 0.6} ${s * 0.5}H${-s * 0.6}Z" fill="${WARNING}" stroke="#1a1a1a" stroke-width="0.9" stroke-linejoin="round"/>
    <path d="M0 ${-s * 0.18}V${s * 0.14}M0 ${s * 0.3}v0.1" stroke="#1a1a1a" stroke-width="1.1" stroke-linecap="round"/>
  </g>`;

const HAND =
  '<path d="M18 11V6a2 2 0 0 0-4 0M14 10V4a2 2 0 0 0-4 0v2M10 10.5V6a2 2 0 0 0-4 0v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>';

/** A limit switch: its lever, the lamp that says whether it is pressed, and
 *  the marks of a fault (a cross on the lamp of one that never closes). */
const limitSwitch = (x: number, pressed: boolean, fault: LatchView['limitOpenFault']) => `
  <path d="M${x - 9} 56h18v7h-18z" fill="${STROKE}"/>
  <path d="M${x - 8} 56L${x + 7} ${pressed ? 54.5 : 50.5}" stroke="${STROKE}" stroke-width="1.6" stroke-linecap="round"/>
  <circle cx="${x + 16}" cy="59.5" r="4.5" fill="${pressed ? '#22c55e' : '#ffffff'}" stroke="${STROKE}" stroke-width="1"/>
  ${pressed ? `<path d="M${x + 13.8} 59.6l1.6 1.7 3-3.4" fill="none" stroke="#06240f" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
  ${fault === 'never' ? `<path d="M${x + 12} 55.5l8 8M${x + 20} 55.5l-8 8" stroke="${DEAD}" stroke-width="1.6"/>` : ''}
  ${fault === 'always' || fault === 'never' ? warningSign(x - 14, 59.5, 8) : ''}`;

function latchSvg(v: LatchView, pulse: boolean, movedByHand: boolean): string {
  const travel = 40 * (v.position / 100);
  const bolt = 62 + travel;
  const cam = 64 + travel;
  const forcing = isForcing(v);

  const spring = `<path d="M44 37${Array.from(
    { length: 8 },
    (_, i) => `L${44 + ((i + 0.5) * (bolt - 44)) / 8} ${i % 2 ? 42 : 32}`,
  ).join('')}L${bolt} 37" fill="none" stroke="${COIL_LINE}" stroke-width="1.3"/>`;
  const screw = `
    <path d="M42 37H122" stroke="${COIL_LINE}" stroke-width="4"/>
    <path d="M42 37H122" stroke="${BODY}" stroke-width="4" stroke-dasharray="1 2.5"/>`;
  const hatch =
    v.jam === 'none'
      ? ''
      : Array.from(
          { length: 7 },
          (_, i) =>
            `<path d="M${bolt + 6 + i * 10} 46l8-18" stroke="${FAULT}" stroke-width="${v.jam === 'stuck' ? 3.2 : 1.4}"/>`,
        ).join('');
  const arrow =
    v.moving === 'no' || forcing
      ? ''
      : `<path d="${
          v.moving === 'locking'
            ? `M${bolt + 28} 37h18m-6-5 6 5-6 5`
            : `M${bolt + 46} 37h-18m6-5-6 5 6 5`
        }" fill="none" stroke="#1a1a1a" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`;
  const labels = LATCH_PINS.map(
    ([name, x]) => `<text x="${x}" y="78">${name.replace('-', '−')}</text>`,
  ).join('');

  return `
    <path d="${LATCH_PINS.map(([, x]) => `M${x} 82V104`).join('')}" stroke="${LEAD}" stroke-width="2"/>
    <rect x="4" y="4" width="140" height="78" rx="4" fill="${BODY}" stroke="${STROKE}" stroke-width="1.5"/>
    <!-- Strike plate -->
    <path d="M156 14h28v46h-28z" fill="#eaefea" stroke="${STROKE}" stroke-width="1.5"/>
    <path d="M156 25h25v24h-25z" fill="${STROKE}"/>
    <text x="10" y="16" font-family="sans-serif" font-size="9" font-weight="bold" fill="#333333">${latchText('short')}</text>
    <text x="138" y="16" text-anchor="end" font-family="sans-serif" font-size="8" fill="#333333">${Math.round(v.position)} %</text>
    <!-- Motor -->
    <path d="M16 50V70M32 50V70" stroke="${COIL_LINE}" stroke-width="1.2"/>
    <rect x="9" y="24" width="31" height="26" rx="4" fill="${forcing ? '#fde68a' : '#d5d8de'}" stroke="${forcing ? FAULT : STROKE}" stroke-width="${forcing ? 2.2 : 1.5}"/>
    <path d="M40 33h4v8h-4z" fill="${STROKE}"/>
    ${
      forcing
        ? warningSign(24.5, 37.5, 18)
        : '<text x="24.5" y="41" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="bold" fill="#333333">M</text>'
    }
    ${pulse ? spring : screw}
    <!-- Bolt -->
    <path d="M${cam - 4} 46h12l-3 6h-6z" fill="#6b7280" stroke="${STROKE}"/>
    <rect x="${bolt}" y="28" width="76" height="18" rx="2" fill="#aeb6c2" stroke="${STROKE}" stroke-width="1.5"/>
    <path d="M${bolt + 3} 31.5h70" stroke="#e5e9ef" stroke-width="2"/>
    ${hatch}${arrow}
    ${limitSwitch(64, v.limitOpen, v.limitOpenFault)}${limitSwitch(104, v.limitLocked, v.limitLockedFault)}
    <g font-family="sans-serif" font-size="6" fill="#333333" text-anchor="middle">${labels}</g>
    ${
      movedByHand
        ? `<g transform="translate(${bolt + 58},30)" stroke-linejoin="round">
            <g fill="#ffffff" stroke="#ffffff" stroke-width="5">${HAND}</g>
            <g fill="#ffffff" stroke="#1a1a1a" stroke-width="1.8" stroke-linecap="round">${HAND}</g>
          </g>`
        : ''
    }`;
}

/** The tags over the part while the circuit runs (DynamicComponent sets
 *  data-running): what it is doing, and the fault that is on, or how many. */
function latchTags(v: LatchView, movedByHand: boolean): string {
  const faults = latchFaults(v);
  const fault =
    faults.length > 1 ? latchText('faultCount', { n: faults.length }) : (faults[0] ?? '');
  return `${
    fault
      ? `<span class="tag fault"><svg width="13" height="12" viewBox="-6.5 -6.5 13 12">${warningSign(0, 0, 10)}</svg>${fault}</span>`
      : ''
  }<span class="tag">${latchText(latchStateKey(v, movedByHand))} · ${Math.round(v.currentMa)} mA</span>`;
}

const LATCH_STYLE = `
  :host{display:inline-block;line-height:0;position:relative}
  svg{display:block}
  #tags{position:absolute;left:0;bottom:calc(100% + 4px);display:flex;flex-direction:column;align-items:flex-start;gap:2px;pointer-events:none}
  .tag{display:flex;align-items:center;gap:4px;padding:2px 4px;border:1px solid var(--wb-8);border-radius:3px;background:var(--color-canvas-label-bg);color:var(--color-probe-dc);font:11px/13px Consolas,monospace;white-space:nowrap}
  :host(:not([data-running])) #tags{display:none}
  .fault{border-color:var(--color-feedback-warning);color:var(--color-feedback-warning);font-weight:bold}`;

class MotorizedLatchElement extends HTMLElement {
  readonly pinInfo = latchPins();
  private pulse = false;
  private initial: unknown = 0;
  private watcher: LatchWatcher | null = null;
  private readonly art: SVGSVGElement;
  private readonly tags: HTMLElement;
  private drawn = '';

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>${LATCH_STYLE}</style>
      <div id="tags"></div>
      <svg id="art" width="190" height="104" xmlns="http://www.w3.org/2000/svg"></svg>`;
    this.art = root.querySelector('#art')!;
    this.tags = root.querySelector('#tags')!;
    this.paint();
  }

  get mode(): string {
    return this.pulse ? 'pulse' : 'two-way';
  }
  set mode(value: unknown) {
    this.pulse = value === 'pulse';
    this.paint();
  }

  get initialPosition(): unknown {
    return this.initial;
  }
  set initialPosition(value: unknown) {
    this.initial = value;
    this.paint();
  }

  connectedCallback(): void {
    i18next.on('languageChanged', this.paint);
    // The property dialog's preview has no id: it shows the part at rest.
    if (this.id) {
      this.watcher = new LatchWatcher(this.id, this.paint);
      this.watcher.start();
    }
    this.paint();
  }

  disconnectedCallback(): void {
    i18next.off('languageChanged', this.paint);
    this.watcher?.stop();
    this.watcher = null;
  }

  private readonly paint = (): void => {
    const live = this.watcher?.view ?? null;
    const v = live ? { ...live } : restingLatch(this.initial);
    const moved = this.watcher?.movedByHand ?? false;
    // Four steps instead of a slide for who asked for less motion.
    if (v.moving !== 'no' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      v.position = Math.round(v.position / 25) * 25;
    }
    const art = latchSvg(v, this.pulse, moved);
    const tags = live ? latchTags(live, moved) : '';
    if (art + tags === this.drawn) return;
    this.drawn = art + tags;
    this.art.innerHTML = art;
    this.tags.innerHTML = tags;
  };
}

if (!customElements.get('velxio-motor-driver-drv8833')) {
  customElements.define('velxio-motor-driver-drv8833', Drv8833Element);
}
if (!customElements.get('velxio-motorized-latch')) {
  customElements.define('velxio-motorized-latch', MotorizedLatchElement);
}

export {};
