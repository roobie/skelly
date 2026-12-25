// @vitest-environment happy-dom

import { fillText } from '@skelly/engine/text';
import type { ComboBoxOption } from '@skelly/presentation/internal/ui/comboBox.ts';
import { renderCrafting } from '@skelly/presentation/internal/ui/crafting.ts';
import type { CraftRow } from '@skelly/presentation/internal/ui/craftReadout.ts';
import { comboBox } from '@skelly/presentation/ui';
import { html, render } from 'lit-html';
import { afterEach, expect, it, vi } from 'vitest';
import { baseScreenText } from './baseRegistry.ts';

const OPTIONS: readonly ComboBoxOption[] = [
  { value: '', label: 'Cheapest available' },
  { value: 'rag', label: 'Rag' },
  { value: 'cloth_strip', label: 'Cloth strip' },
  { value: 'duct_tape', label: 'Duct tape' },
];

const hosts: HTMLElement[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) {
    host.remove();
  }
});

const host = (): HTMLElement => {
  const element = document.createElement('div');
  document.body.append(element);
  hosts.push(element);
  return element;
};

/** Mounts a combo box whose owner renders the chosen value back, as crafting and the debug panel do. */
const mount = (initial = '') => {
  const root = host();
  let value = initial;
  const choose = vi.fn<(next: string) => void>();
  const draw = () =>
    render(html`${comboBox({ label: 'Material', options: OPTIONS, value, emptyLabel: 'fixture none', choose })}`, root);
  choose.mockImplementation((next) => {
    value = next;
    draw();
  });
  draw();
  const field = root.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const list = root.querySelector<HTMLElement>('[role="listbox"]')!;
  const options = () => [...list.querySelectorAll<HTMLElement>('[role="option"]')];
  return {
    field,
    list,
    choose,
    draw,
    shown: () => (list.hidden ? [] : options().map((option) => option.textContent)),
    option: (label: string) => options().find((option) => option.textContent === label)!,
    active: () => {
      const id = field.getAttribute('aria-activedescendant');
      return id ? root.querySelector(`#${id}`)?.textContent : undefined;
    },
    key: (key: string) => field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    type: (text: string) => {
      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
  };
};

it('filters as the player types, keeps the filter through owner redraws, and chooses the highlight with Enter', () => {
  const box = mount();
  box.field.focus();

  box.type('ST');
  box.draw();

  expect(box.field.value).toBe('ST');
  expect(box.shown()).toEqual(['Cheapest available', 'Cloth strip']);
  box.key('ArrowDown');
  expect(box.active()).toBe('Cloth strip');
  box.key('Enter');
  expect(box.choose).toHaveBeenCalledExactlyOnceWith('cloth_strip');
  expect(box.list.hidden).toBe(true);
  expect(box.field.value).toBe('Cloth strip');
  expect(document.activeElement).not.toBe(box.field);
});

it('opens on Down at the chosen option and closes on Escape without choosing', () => {
  const box = mount('duct_tape');
  box.field.focus();

  box.key('ArrowDown');
  expect(box.field.getAttribute('aria-expanded')).toBe('true');
  expect(box.shown()).toEqual(OPTIONS.map(({ label }) => label));
  expect(box.active()).toBe('Duct tape');
  box.type('zz');
  expect(box.shown()).toEqual([]);
  expect(box.list.querySelector('.combo-box-empty')).not.toBeNull();
  box.key('Escape');

  expect(box.list.hidden).toBe(true);
  expect(box.field.getAttribute('aria-expanded')).toBe('false');
  expect(box.field.value).toBe('Duct tape');
  expect(box.choose).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(box.field);
});

it('opens on a click, ignores a press on its own option, chooses that option, and closes on a press outside', () => {
  const box = mount();
  const outside = host();
  box.field.focus();
  box.field.click();
  expect(box.list.hidden).toBe(false);

  outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(box.list.hidden).toBe(true);
  expect(box.choose).not.toHaveBeenCalled();

  box.field.click();
  // The drawn cursor forwards a press and then a click to the option under it.
  box.option('Rag').dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(box.list.hidden).toBe(false);
  box.option('Rag').click();
  expect(box.choose).toHaveBeenCalledExactlyOnceWith('rag');
  expect(box.list.hidden).toBe(true);
});

it('hangs the list below the field, or flips it above when it fits there better, within the viewport', () => {
  const box = mount();
  const rect = (top: number) => ({ top, bottom: top + 24, left: 40, right: 200, width: 160, height: 24 }) as DOMRect;
  Object.defineProperty(box.list, 'scrollHeight', { configurable: true, value: 300 });
  const fieldBox = vi.spyOn(box.field, 'getBoundingClientRect');

  fieldBox.mockReturnValue(rect(40));
  box.field.click();
  expect(box.list.style.top).toBe('64px');
  expect(box.list.style.bottom).toBe('auto');
  expect(Number.parseFloat(box.list.style.maxHeight)).toBeLessThanOrEqual(innerHeight - 64);
  box.key('Escape');

  fieldBox.mockReturnValue(rect(innerHeight - 64));
  box.field.click();
  expect(box.list.style.top).toBe('auto');
  expect(box.list.style.bottom).toBe('64px');
  expect(Number.parseFloat(box.list.style.maxHeight)).toBeLessThanOrEqual(innerHeight - 64);
});

it('sends a crafting material choice to the recipe preference', () => {
  const root = host();
  const row: CraftRow = {
    id: 'bandage',
    name: 'Bandage',
    itemName: 'Bandage',
    kind: 'craft',
    length: '5 min',
    reason: undefined,
    components: [
      {
        group: 0,
        preferred: '',
        selected: 'rag',
        draws: [],
        automatic: true,
        vessels: [],
        alternatives: [
          { kind: 'item', id: 'rag', name: 'Rag', needed: 1n, found: 1n },
          { kind: 'item', id: 'cloth_strip', name: 'Cloth strip', needed: 1n, found: 2n },
        ],
      },
    ],
    qualities: [],
    skills: [],
    workstation: null,
  };
  const prefer = vi.fn();
  const text = baseScreenText().crafting;
  const actions = { start: vi.fn(), prefer, source: vi.fn(), openGroup: vi.fn(), closeGroup: vi.fn() };
  renderCrafting(root, [row], actions, { text });
  const group = root.querySelector<HTMLButtonElement>('[data-craft-group]')!;
  expect(group.textContent).toContain(fillText(text.alternatives, { count: '1' }));
  group.click();
  expect(actions.openGroup).toHaveBeenCalledExactlyOnceWith(0);
  renderCrafting(root, [row], actions, { text, openGroup: 0 });
  [...root.querySelectorAll<HTMLButtonElement>('.craft-alternatives button')]
    .find((option) => option.textContent!.includes('Cloth strip'))!
    .click();

  expect(prefer).toHaveBeenCalledExactlyOnceWith('bandage', 0, 'cloth_strip');
});
