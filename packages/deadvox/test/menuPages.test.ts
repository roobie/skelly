// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { comboBox, mountMenuPages } from '@skelly/presentation/ui';
import { render } from 'lit-html';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseScreenText } from './baseRegistry.ts';

const PAGE = readFileSync(join(import.meta.dirname, '../index.html'), 'utf8');
const BODY = /<body>([\s\S]*?)<script/u.exec(PAGE)![1]!;

const byId = (id: string): HTMLElement => document.getElementById(id)!;
const shown = (element: Element): boolean => element.closest('[hidden]') === null;

/** The game page's own card, so a control moved onto a page fails here. */
const mount = () => {
  document.body.innerHTML = BODY;
  const overlay = byId('overlay');
  const card = overlay.querySelector<HTMLElement>('.card')!;
  mountMenuPages(overlay, baseScreenText().menu);
  const open = (page: string) => {
    const opener = overlay.querySelector<HTMLElement>(`[data-menu-open="${page}"]`)!;
    opener.click();
    return opener;
  };
  return { overlay, card, open };
};

const pressEscape = () => {
  const event = new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
};

/** The game's own Escape handling, registered after the pages as `main.ts` registers it. */
const gameEscape = () => {
  const heard = vi.fn();
  globalThis.addEventListener('keydown', heard, true);
  return { heard, stop: () => globalThis.removeEventListener('keydown', heard, true) };
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the card’s pages', () => {
  it('takes Escape on a page back one page with focus on its link, and leaves it to the game otherwise', () => {
    const { open } = mount();
    const game = gameEscape();
    const opener = open('settings');
    expect(document.activeElement).toBe(document.querySelector('[data-menu-back]'));
    expect(shown(byId('audio-options'))).toBe(true);
    expect(shown(byId('title-choice'))).toBe(false);

    expect(pressEscape().defaultPrevented).toBe(true);
    expect(game.heard).not.toHaveBeenCalled();
    expect(shown(byId('audio-options'))).toBe(false);
    expect(shown(byId('title-choice'))).toBe(true);
    expect(document.activeElement).toBe(opener);

    expect(pressEscape().defaultPrevented).toBe(false);
    expect(game.heard).toHaveBeenCalledTimes(1);
    game.stop();
  });

  it('does not let a click beside the card reach play while a page is open', () => {
    const { overlay, open } = mount();
    const resume = vi.fn();
    overlay.addEventListener('click', resume);
    open('feedback');
    resume.mockClear();
    overlay.click();
    expect(resume).not.toHaveBeenCalled();
    pressEscape();
    overlay.click();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('lets an open choice list take its own Escape, and goes back on the next', () => {
    const { open, overlay } = mount();
    open('settings');
    render(
      comboBox({
        label: 'Fixture choice',
        options: [{ value: 'a', label: 'A' }],
        value: 'a',
        emptyLabel: '',
        choose: () => undefined,
      }),
      byId('graphics-options'),
    );
    const field = byId('graphics-options').querySelector<HTMLInputElement>('[role="combobox"]')!;
    const pressInList = () =>
      field.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true }));
    field.click();
    expect(field.getAttribute('aria-expanded')).toBe('true');

    pressInList();
    expect(field.getAttribute('aria-expanded')).toBe('false');
    expect(overlay.dataset.page).toBe('settings');
    pressInList();
    expect(overlay.dataset.page).toBeUndefined();
  });

  it('reopens on the first view after the menu closes', async () => {
    const { overlay, open } = mount();
    open('storage');
    overlay.hidden = true;
    await vi.waitFor(() => expect(overlay.dataset.page).toBeUndefined());
    overlay.hidden = false;
    expect(shown(byId('title-choice'))).toBe(true);
    expect(shown(byId('save-persist').parentElement!)).toBe(false);
  });
});
