// @vitest-environment happy-dom

import { html, render } from 'lit-html';
import { afterEach, expect, it, vi } from 'vitest';
import { comboBox } from '../src/ui/comboBox.ts';
import { firstFocusable } from '../src/ui/focus.ts';
import { mountMenuPointer, mutationChangesHitTest } from '../src/ui/menuPointer.ts';

const canvas = document.createElement('canvas');
const cursor = document.createElement('div');
cursor.id = 'game-cursor';
document.body.append(canvas, cursor);
const input = { locked: true, menuPointer: true, cursorX: 20, cursorY: 40, moveMenuCursor: () => undefined };
let underCursor: Element | null = null;
Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => underCursor });
const host = document.createElement('div');
host.id = 'inventory';
document.body.append(host);
const pointer = mountMenuPointer({ input, canvas, cursor });
afterEach(() => {
  render(html``, host);
  (document.activeElement as HTMLElement | null)?.blur();
});

/** A real locked click lands on the canvas; the menu pointer forwards it to whatever is under the drawn cursor. */
const lockedClick = (under: Element) => {
  underCursor = under;
  canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
};

it('focuses a button clicked through the drawn cursor, so Enter and Space then activate it', () => {
  render(html`<button id="fixture-button" type="button"><span id="fixture-label">fixture</span></button>`, host);
  const button = host.querySelector<HTMLElement>('#fixture-button')!;
  const clicked = vi.fn();
  button.addEventListener('click', clicked);

  lockedClick(host.querySelector('#fixture-label')!);

  expect(clicked).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(button);
});

it('keeps focus on the combo field when an option is clicked through the drawn cursor, and picks it', () => {
  const choose = vi.fn();
  const options = [
    { value: 'fixture-a', label: 'A' },
    { value: 'fixture-b', label: 'B' },
  ];
  render(html`${comboBox({ label: 'fixture', options, value: 'fixture-a', emptyLabel: 'none', choose })}`, host);
  const field = host.querySelector<HTMLInputElement>('[role="combobox"]')!;
  lockedClick(field);
  expect(document.activeElement).toBe(field);

  let focusedAtClick: Element | null = null;
  const record = (event: Event) => {
    if (event.target !== canvas) {
      focusedAtClick = document.activeElement;
    }
  };
  document.addEventListener('click', record, true);
  try {
    lockedClick(host.querySelectorAll('[role="option"]')[1]!);
  } finally {
    document.removeEventListener('click', record, true);
  }

  expect(focusedAtClick).toBe(field);
  expect(choose).toHaveBeenCalledExactlyOnceWith('fixture-b');
});

it('skips the hit test and clears hover styling while the pointer is locked with the menu pointer off', () => {
  render(html`<button id="fixture-hover" type="button">fixture</button>`, host);
  const button = host.querySelector<HTMLElement>('#fixture-hover')!;
  const hitTest = vi.fn(() => button);
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')!;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });
  try {
    pointer.update();
    expect(button.classList.contains('game-cursor-hover')).toBe(true);

    input.menuPointer = false;
    hitTest.mockClear();
    pointer.update();

    expect(hitTest).not.toHaveBeenCalled();
    expect(document.querySelector('.game-cursor-hover')).toBeNull();
    expect(cursor.classList.contains('hand')).toBe(false);
  } finally {
    input.menuPointer = true;
    Object.defineProperty(document, 'elementFromPoint', original);
  }
});

it('reuses the menu hit until the cursor moves or the menu DOM changes', async () => {
  render(html`<button id="fixture-first-hit" type="button">first</button>`, host);
  const hitTest = vi.fn(() => null);
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')!;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });
  try {
    await Promise.resolve();
    pointer.update();
    hitTest.mockClear();

    pointer.update();
    pointer.update();
    pointer.update();
    expect(hitTest).not.toHaveBeenCalled();

    input.cursorX += 1;
    pointer.update();
    expect(hitTest).toHaveBeenCalledOnce();
    hitTest.mockClear();

    render(html`<button id="fixture-same-task-hit" type="button">same task</button>`, host);
    pointer.update();
    expect(hitTest).toHaveBeenCalledOnce();
    hitTest.mockClear();

    render(html`<button id="fixture-second-hit" type="button">second</button>`, host);
    await Promise.resolve();
    pointer.update();
    expect(hitTest).toHaveBeenCalledOnce();
  } finally {
    input.cursorX -= 1;
    Object.defineProperty(document, 'elementFromPoint', original);
  }
});

it('ignores stationary pointer moves with no buttons held but still forwards cursor movement', () => {
  const hitTest = vi.fn(() => null);
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')!;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hitTest });
  try {
    canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 0 }));
    expect(hitTest).not.toHaveBeenCalled();
    const move = new PointerEvent('pointermove', { bubbles: true, buttons: 0 });
    Object.defineProperty(move, 'movementX', { value: 1 });
    canvas.dispatchEvent(move);
    expect(hitTest).toHaveBeenCalledOnce();
  } finally {
    Object.defineProperty(document, 'elementFromPoint', original);
  }
});

it('ignores a same-value hidden write but keeps a changed hidden attribute', () => {
  const fixture = document.createElement('div');
  fixture.hidden = true;
  const sameValue = {
    attributeName: 'hidden',
    oldValue: '',
    target: fixture,
    type: 'attributes',
  } as unknown as MutationRecord;
  const changed = {
    attributeName: 'hidden',
    oldValue: null,
    target: fixture,
    type: 'attributes',
  } as unknown as MutationRecord;

  expect(mutationChangesHitTest([sameValue])).toBe(false);
  expect(mutationChangesHitTest([changed])).toBe(true);
});

it('picks the first control that is enabled, shown and outside inert content', () => {
  render(
    html`<div style="display: none"><button>not shown</button></div><button disabled>disabled</button>
      <div inert><button>inert</button></div><p>text</p><button id="fixture-first">first</button><button>second</button>`,
    host,
  );

  expect(firstFocusable(host)).toBe(host.querySelector('#fixture-first'));
});
