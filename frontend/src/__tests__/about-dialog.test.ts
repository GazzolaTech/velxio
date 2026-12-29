// @vitest-environment jsdom
/**
 * The About window (components/layout/AboutDialog) and the ways to it: the
 * editor's Help menu and the menu of the page header, the one a phone shows.
 */
import { act, createElement, type FunctionComponent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../i18n';
import { EditorMenuBar } from '../components/editor/EditorMenuBar';
import { AppHeader } from '../components/layout/AppHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SOURCE = 'https://github.com/GazzolaTech/velxio';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const show = (component: FunctionComponent) =>
  act(async () => root.render(createElement(MemoryRouter, null, createElement(component))));
const press = (selector: string, label: string) =>
  act(async () =>
    [...host.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim() === label)!.click(),
  );
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

describe('the Help menu', () => {
  beforeEach(async () => {
    await show(EditorMenuBar);
    await press('.emb-trigger', 'Help');
  });

  it('has the documentation of Velxio, the examples, About and the source of this app', () => {
    const items = [...host.querySelectorAll<HTMLElement>('.emb-item')];
    expect(items.map((el) => [el.textContent, el.getAttribute('href')])).toEqual([
      ['Velxio documentation', 'https://velxio.dev/docs'],
      ['Examples', '/examples'],
      ['About GazzolaLab', null],
      ['GitHub Repository', SOURCE],
    ]);
  });

  it('opens About, which says where the app comes from and closes with Escape', async () => {
    await press('.emb-item', 'About GazzolaLab');
    const about = dialog()!;
    expect(host.querySelector('.emb-menu')).toBeNull();
    expect(document.getElementById(about.getAttribute('aria-labelledby')!)?.textContent).toBe('About GazzolaLab');
    for (const said of ['Based on Velxio', 'David Montero Crespo', 'AGPLv3']) expect(about.textContent).toContain(said);
    expect(about.querySelector('a')?.getAttribute('href')).toBe(SOURCE);
    expect(document.activeElement).toBe(about.querySelector('button'));

    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(dialog()).toBeNull();
  });
});

describe('the menu of the page header', () => {
  it('opens About and closes with its button', async () => {
    await show(AppHeader);
    await press('.header-nav-link', 'About');
    expect(dialog()?.textContent).toContain('About GazzolaLab');
    await act(async () => dialog()!.querySelector('button')!.click());
    expect(dialog()).toBeNull();
  });
});
