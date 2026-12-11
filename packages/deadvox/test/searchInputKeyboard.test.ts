// @vitest-environment happy-dom

import { BindingRegistry } from '@skelly/engine/input';
import {
  isOwnInputUnlock,
  requestInputLock,
  requestInputUnlock,
} from '@skelly/presentation/internal/presentation/input.ts';
import { KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { comboBox } from '@skelly/presentation/ui';
import { html, render } from 'lit-html';
import { expect, it } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';

it('keeps native text codes and defaults intact without emitting gameplay intents', () => {
  const keyboard = new KeyboardInput(
    new BindingRegistry([
      {
        id: 'fixture.walk',
        description: 'Fixture walking toggle',
        contexts: ['play'],
        defaults: [{ code: 'KeyZ' }],
        commands: [{ id: 'fixture.walk', kind: 'press' }],
      },
    ]),
  );
  keyboard.context = () => ({ context: 'play', debug: false });
  const commands: string[] = [];
  keyboard.command = ({ action, phase }) => {
    if (phase === 'down') {
      commands.push(action);
    }
  };
  const remove = keyboard.install();
  const search = document.createElement('input');
  const canvas = document.createElement('canvas');
  document.body.append(search, canvas);
  const observed: string[] = [];
  search.addEventListener('keydown', (domEvent) => observed.push((domEvent as KeyboardEvent).code));
  const event = (type: 'keydown' | 'keyup') =>
    new KeyboardEvent(type, { bubbles: true, cancelable: true, code: 'KeyZ' });
  try {
    const textDown = event('keydown');
    search.dispatchEvent(textDown);
    search.dispatchEvent(event('keyup'));
    expect(observed).toEqual(['KeyZ']);
    expect(textDown.code).toBe('KeyZ');
    expect(textDown.defaultPrevented).toBe(false);
    expect(commands).toEqual([]);
    const playDown = event('keydown');
    canvas.dispatchEvent(playDown);
    expect(playDown.defaultPrevented).toBe(true);
    expect(commands).toEqual(['fixture.walk']);
    canvas.dispatchEvent(event('keyup'));
  } finally {
    remove();
    search.remove();
    canvas.remove();
  }
});

it('gates native debug-checkbox activation but leaves text editing native', () => {
  const keyboard = new KeyboardInput(
    new BindingRegistry(
      [
        {
          id: 'debug.gate',
          description: 'Fixture debug gate',
          contexts: ['debug-panel'],
          defaults: [{ code: 'F2' }],
          commands: [{ id: 'debug.gate', kind: 'held-state' }],
          debug: true,
        },
      ],
      undefined,
    ),
  );
  keyboard.context = () => ({ context: 'debug-panel', debug: true });
  const remove = keyboard.install();
  const panel = document.createElement('section');
  panel.dataset.debugControls = '';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  const text = document.createElement('input');
  panel.append(checkbox, text);
  document.body.append(panel);
  const key = (target: EventTarget, code: string, type = 'keydown') => {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, code });
    target.dispatchEvent(event);
    return event;
  };
  try {
    expect(key(checkbox, 'Space').defaultPrevented).toBe(true);
    key(checkbox, 'Space', 'keyup');
    expect(key(text, 'Space').defaultPrevented).toBe(false);
    key(text, 'Space', 'keyup');
    expect(key(panel, 'F2').defaultPrevented).toBe(true);
    expect(keyboard.held('debug.gate')).toBe(true);
    expect(key(checkbox, 'Space').defaultPrevented).toBe(false);
    key(checkbox, 'Space', 'keyup');
    key(panel, 'F2', 'keyup');
    expect(key(checkbox, 'Space').defaultPrevented).toBe(true);
  } finally {
    remove();
    panel.remove();
  }
});

it('runs gated chords and ordinary range bindings without taking native text entry', () => {
  const keyboard = new KeyboardInput(
    new BindingRegistry([
      {
        id: 'debug.gate',
        description: 'Fixture debug gate',
        contexts: ['debug-panel'],
        defaults: [{ code: 'F2' }],
        commands: [{ id: 'debug.gate', kind: 'held-state' }],
        debug: true,
        text: true,
      },
      {
        id: 'debug.panel-toggle',
        description: 'Fixture debug panel toggle',
        contexts: ['debug-panel'],
        defaults: [{ code: 'Backquote' }],
        commands: [{ id: 'debug.panel-toggle', kind: 'press' }],
        debug: true,
        gate: 'debug.gate',
      },
      {
        id: 'fixture.range-action',
        description: 'Fixture range action',
        contexts: ['debug-panel'],
        defaults: [{ code: 'KeyZ' }],
        commands: [{ id: 'fixture.range-action', kind: 'press' }],
        debug: true,
      },
      {
        id: 'fixture.gated-range-action',
        description: 'Fixture gated range action',
        contexts: ['debug-panel'],
        defaults: [{ code: 'End' }],
        commands: [{ id: 'fixture.gated-range-action', kind: 'press' }],
        debug: true,
        gate: 'debug.gate',
      },
    ]),
  );
  keyboard.context = () => ({ context: 'debug-panel', debug: true });
  const commands: string[] = [];
  keyboard.command = ({ action, phase }) => {
    if (phase === 'down') {
      commands.push(action);
    }
  };
  const remove = keyboard.install();
  const number = document.createElement('input');
  number.type = 'number';
  const range = document.createElement('input');
  range.type = 'range';
  document.body.append(number, range);
  const key = (target: HTMLElement, code: string, type: 'keydown' | 'keyup' = 'keydown') => {
    const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, code });
    target.dispatchEvent(event);
    return event;
  };
  try {
    number.focus();
    expect(key(number, 'F2').defaultPrevented).toBe(true);
    expect(key(number, 'Backquote').defaultPrevented).toBe(true);
    expect(commands).toEqual(['debug.gate', 'debug.panel-toggle']);
    key(number, 'Backquote', 'keyup');
    key(number, 'F2', 'keyup');

    range.focus();
    expect(key(range, 'End').defaultPrevented).toBe(false);
    key(range, 'End', 'keyup');
    expect(key(range, 'F2').defaultPrevented).toBe(true);
    expect(key(range, 'End').defaultPrevented).toBe(true);
    expect(commands).toContain('fixture.gated-range-action');
    key(range, 'End', 'keyup');
    key(range, 'F2', 'keyup');
    expect(key(range, 'KeyZ').defaultPrevented).toBe(true);
    expect(commands).toContain('fixture.range-action');
    key(range, 'KeyZ', 'keyup');

    number.focus();
    expect(key(number, 'KeyZ').defaultPrevented).toBe(false);
  } finally {
    remove();
    number.remove();
    range.remove();
  }
});

it('leaves Escape uncancelled for native search clearing outside the debug panel', () => {
  const keyboard = new KeyboardInput(new BindingRegistry([]));
  keyboard.context = () => ({ context: 'inventory', debug: false });
  const remove = keyboard.install();
  const search = document.createElement('input');
  search.type = 'search';
  document.body.append(search);
  try {
    search.focus();
    const keyDown = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      code: 'Escape',
      key: 'Escape',
    });
    search.dispatchEvent(keyDown);
    expect(keyDown.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(search);
  } finally {
    remove();
    search.remove();
  }
});

it('leaves each debug-panel field and its open combo list once per held Escape', () => {
  const keyboard = new KeyboardInput(new BindingRegistry([]));
  keyboard.context = () => ({ context: 'debug-panel', debug: true });
  const closes: string[] = [];
  keyboard.escape = () => closes.push('close');
  const remove = keyboard.install();
  const panel = document.createElement('section');
  panel.dataset.debugControls = '';
  const fields = ['text', 'number', 'time', 'color', 'range', 'checkbox'].map((type) => {
    const field = document.createElement('input');
    field.type = type;
    panel.append(field);
    return field;
  });
  const comboHost = document.createElement('div');
  panel.append(comboHost);
  render(
    html`${comboBox({
      label: 'Fixture choice',
      emptyLabel: 'Fixture empty',
      value: 'fixture',
      options: [{ value: 'fixture', label: 'Fixture' }],
      choose: () => undefined,
    })}`,
    comboHost,
  );
  const combo = comboHost.querySelector<HTMLInputElement>('[role="combobox"]')!;
  const list = comboHost.querySelector<HTMLElement>('[role="listbox"]')!;
  document.body.append(panel);
  const pressEscape = (target: EventTarget) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Escape', key: 'Escape' }),
    );
  try {
    for (const field of [...fields, combo]) {
      field.focus();
      if (field === combo) {
        combo.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', code: 'ArrowDown' }));
        expect(list.hidden).toBe(false);
      }
      pressEscape(field);
      expect(document.activeElement).not.toBe(field);
      expect(closes).toEqual([]);
      expect(list.hidden).toBe(true);
      panel.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'Escape', repeat: true }));
      expect(closes).toEqual([]);
      panel.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'Escape' }));
      pressEscape(panel);
      expect(closes).toEqual(['close']);
      panel.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, code: 'Escape' }));
      closes.length = 0;
    }
  } finally {
    remove();
    panel.remove();
  }
});

it('coalesces key-before-unlock and ignores repeats after a browser-owned unlock', () => {
  const keyboard = new KeyboardInput(new BindingRegistry([]));
  keyboard.context = () => ({ context: 'debug-panel', debug: true });
  const panel = document.createElement('section');
  panel.dataset.debugControls = '';
  const field = document.createElement('input');
  panel.append(field);
  document.body.append(panel);
  const remove = keyboard.install();
  try {
    const closes: string[] = [];
    keyboard.escape = () => closes.push('close');
    const escapeEdge = (type: 'keydown' | 'keyup', repeat = false) =>
      panel.dispatchEvent(new KeyboardEvent(type, { bubbles: true, code: 'Escape', repeat }));
    field.focus();
    escapeEdge('keydown');
    expect(document.activeElement).not.toBe(field);
    expect(keyboard.debugPanelPointerUnlocked()).toBe(true);
    document.dispatchEvent(new Event('pointerlockchange'));
    escapeEdge('keydown', true);
    expect(closes).toEqual([]);
    escapeEdge('keyup');
    escapeEdge('keydown');
    expect(closes).toEqual(['close']);
    escapeEdge('keyup');

    closes.length = 0;
    field.focus();
    expect(keyboard.debugPanelPointerUnlocked()).toBe(true);
    expect(document.activeElement).not.toBe(field);
    document.dispatchEvent(new Event('pointerlockchange'));
    escapeEdge('keydown', true);
    expect(closes).toEqual([]);
    // The browser may hide both edges; a new non-repeat down must not be swallowed.
    escapeEdge('keydown');
    expect(closes).toEqual(['close']);
  } finally {
    remove();
    panel.remove();
  }
});

it('forgets a held Escape field leave when the debug panel closes', () => {
  const keyboard = new KeyboardInput(new BindingRegistry([]));
  let panelOpen = true;
  keyboard.context = () => ({ context: panelOpen ? 'debug-panel' : 'menu', debug: true });
  const panel = document.createElement('section');
  panel.dataset.debugControls = '';
  const field = document.createElement('input');
  panel.append(field);
  document.body.append(panel);
  try {
    field.focus();
    keyboard.press(new KeyboardEvent('keydown', { code: 'Escape' }));
    expect(keyboard.debugPanelPointerUnlocked()).toBe(true);
    panelOpen = false;
    expect(keyboard.debugPanelPointerUnlocked()).toBe(false);
    keyboard.sync();
    panelOpen = true;
    keyboard.sync();
    expect(keyboard.debugPanelPointerUnlocked()).toBe(false);
  } finally {
    panel.remove();
  }
});

it('classifies only the requested unlock event, before earlier menu listeners run, and clears abandoned requests', async () => {
  const target = document.createElement('canvas');
  let locked: Element | null = target;
  let exits = 0;
  let throwOnExit = false;
  const lockDescriptor = Object.getOwnPropertyDescriptor(document, 'pointerLockElement');
  const exitDescriptor = Object.getOwnPropertyDescriptor(document, 'exitPointerLock');
  const classified: boolean[] = [];
  const observe = (event: Event) => classified.push(isOwnInputUnlock(event));
  document.addEventListener('pointerlockchange', observe);
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
  Object.defineProperty(document, 'exitPointerLock', {
    configurable: true,
    value: () => {
      exits += 1;
      if (throwOnExit) {
        throw new Error('fixture unlock failure');
      }
    },
  });
  target.requestPointerLock = () => Promise.resolve();
  const change = () => {
    document.dispatchEvent(new Event('pointerlockchange'));
    return classified.at(-1);
  };
  try {
    requestInputUnlock();
    expect(exits).toBe(1);
    // Native exit is asynchronous; the record must survive until the event.
    locked = null;
    expect(change()).toBe(true);
    expect(change()).toBe(false);
    requestInputUnlock();
    expect(exits).toBe(1);

    locked = target;
    requestInputUnlock();
    document.dispatchEvent(new Event('pointerlockerror'));
    locked = null;
    expect(change()).toBe(false);

    locked = target;
    throwOnExit = true;
    expect(requestInputUnlock).toThrow('fixture unlock failure');
    throwOnExit = false;
    locked = null;
    expect(change()).toBe(false);

    locked = target;
    requestInputUnlock();
    // A replacement acquisition starts a new lock cycle if an exit produced no event.
    locked = null;
    await requestInputLock(target);
    expect(change()).toBe(false);

    locked = target;
    requestInputUnlock();
    expect(change()).toBe(false);
    locked = null;
    expect(change()).toBe(false);
  } finally {
    document.removeEventListener('pointerlockchange', observe);
    for (const [property, descriptor] of [
      ['pointerLockElement', lockDescriptor],
      ['exitPointerLock', exitDescriptor],
    ] as const) {
      if (descriptor) {
        Object.defineProperty(document, property, descriptor);
      } else {
        Reflect.deleteProperty(document, property);
      }
    }
  }
});

it('routes inventory toggle and tab keys from a focused combo box unless they type into its filter', () => {
  const bindings = new BindingRegistry(INPUT_BINDINGS, undefined);
  const keyboard = new KeyboardInput(bindings);
  keyboard.context = () => ({ context: 'inventory', debug: false });
  const commands: string[] = [];
  keyboard.command = ({ action, phase }) => {
    if (phase === 'down') {
      commands.push(action);
    }
  };
  const remove = keyboard.install();
  const inventory = document.createElement('section');
  const field = document.createElement('input');
  field.setAttribute('role', 'combobox');
  const textInput = document.createElement('input');
  inventory.append(field, textInput);
  document.body.append(inventory);
  // A KeyG code types "g"; named keys such as Tab and ArrowDown carry their code as their key.
  const keyOf = (code: string) => (code.startsWith('Key') ? code.slice('Key'.length).toLowerCase() : code);
  const press = (target: HTMLElement, code: string) => {
    const init = { bubbles: true, cancelable: true, code, key: keyOf(code) };
    const down = new KeyboardEvent('keydown', init);
    target.dispatchEvent(down);
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    return down;
  };
  try {
    field.focus();
    const inventoryActions = [
      'ui.inventory-toggle',
      'ui.inventory-tab-items',
      'ui.inventory-tab-skills',
      'ui.inventory-tab-crafting',
      'ui.inventory-tab-actions',
    ];
    const routed = inventoryActions.map((action) => {
      const { code } = bindings.chords(action)[0]!;
      commands.length = 0;
      const down = press(field, code);
      return { action, typed: keyOf(code).length === 1, prevented: down.defaultPrevented, commands: [...commands] };
    });
    // Both kinds must be present, or the test would pass without exercising the rule.
    expect(routed.some(({ typed }) => typed)).toBe(true);
    expect(routed.some(({ typed }) => !typed)).toBe(true);
    for (const { action, typed, prevented, commands: sent } of routed) {
      expect({ action, prevented, sent }).toEqual(
        typed ? { action, prevented: false, sent: [] } : { action, prevented: true, sent: [action] },
      );
    }

    commands.length = 0;
    const listActions = ['inventory.previous', 'inventory.next', 'inventory.best-pocket'];
    const listCodes = new Set(listActions.flatMap((action) => bindings.chords(action).map(({ code }) => code)));
    expect(listCodes.size).toBeGreaterThan(0);
    for (const code of listCodes) {
      expect(press(field, code).defaultPrevented).toBe(false);
    }
    expect(commands).toEqual([]);

    textInput.focus();
    const toggleCode = bindings.chords('ui.inventory-toggle')[0]!.code;
    expect(press(textInput, toggleCode).defaultPrevented).toBe(true);
    expect(commands).toEqual(['ui.inventory-toggle']);
  } finally {
    remove();
    inventory.remove();
  }
});
