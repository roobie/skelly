// @vitest-environment happy-dom

import type { Binding, Chord, InputContext } from '@skelly/engine/input';
import {
  BindingRegistry,
  bindingIsDebugOnly,
  bindingsFromControls,
  chordIssue,
  contextsForRun,
  controlRowIssue,
  DriveControls,
  debugSpawnActorRow,
  defaultKeySetIssues,
  REFUSED_MODIFIERS,
  type Refusal,
} from '@skelly/engine/input';
import { bindingConflict } from '@skelly/engine/internal/game/bindingRegistry.ts';
import { SETTING_MAX_PERCENT } from '@skelly/engine/internal/game/throttlePedal.ts';
import { compareCodeUnits } from '@skelly/engine/packs';
import {
  capturedChord,
  type InputCommand,
  KeyboardInput,
} from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { describe, expect, it } from 'vitest';
import { KeyTrace } from '../src/debug/keyTrace.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { LONG_HOLD_STEPS, NO_KEYS, STEERING } from './driveKeys.ts';

const fixture: readonly Binding[] = [
  {
    id: 'fixture.interact',
    description: 'Fixture interact',
    contexts: ['play'],
    commands: [{ id: 'fixture.interact', kind: 'press' }],
    defaults: [{ code: 'KeyF' }],
  },
  {
    id: 'fixture.move',
    description: 'Fixture move',
    contexts: ['play'],
    commands: [{ id: 'fixture.move', kind: 'held-state' }],
    defaults: [{ code: 'KeyW' }],
  },
  {
    id: 'fixture.sprint',
    description: 'Fixture sprint',
    contexts: ['play'],
    commands: [{ id: 'fixture.sprint', kind: 'held-state' }],
    defaults: [{ code: 'ShiftLeft' }],
  },
  {
    id: 'debug.gate',
    description: 'Fixture gate',
    contexts: ['play', 'inventory'],
    commands: [{ id: 'debug.gate', kind: 'held-state' }],
    defaults: [{ code: 'F3' }],
    debug: true,
  },
  {
    id: 'fixture.debug',
    description: 'Fixture debug',
    contexts: ['play', 'inventory'],
    commands: [{ id: 'fixture.debug', kind: 'press' }],
    defaults: [{ code: 'KeyF' }],
    gate: 'debug.gate',
    debug: true,
  },
  {
    id: 'fixture.inventory',
    description: 'Fixture inventory',
    contexts: ['inventory'],
    commands: [{ id: 'fixture.inventory', kind: 'press' }],
    defaults: [{ code: 'KeyF' }],
  },
  {
    id: 'fixture.quick',
    description: 'Fixture quick action',
    contexts: ['inventory'],
    commands: [{ id: 'fixture.quick', kind: 'held-state' }],
    defaults: [{ code: 'KeyT' }],
    plainKey: true,
  },
];
const event = (code: string, extra: Partial<KeyboardEvent & Chord> = {}) => ({
  code,
  shiftKey: extra.modifier === 'shift',
  altKey: extra.modifier === 'alt',
  ctrlKey: extra.modifier === 'ctrl',
  metaKey: extra.modifier === 'meta',
  repeat: false,
  isComposing: false,
  timeStamp: 0,
  ...extra,
});
/** The DOM modifier flags of a chord, for a native event. */
const keyInit = (chord: Chord) => ({
  code: chord.code,
  shiftKey: chord.modifier === 'shift',
  altKey: chord.modifier === 'alt',
  ctrlKey: chord.modifier === 'ctrl',
  metaKey: chord.modifier === 'meta',
});
const POINTER_CODE = /^Mouse(\d+)$/;
/** The mouse button a pointer chord names. */
const pointerButton = (chord: Chord): number => {
  const button = POINTER_CODE.exec(chord.code)?.[1];
  if (button === undefined) {
    throw new Error(`${chord.code} is not a pointer chord`);
  }
  return Number(button);
};
const NO_MODIFIERS = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
};

describe('keyboard registry', () => {
  it.each([
    { from: 'inventory', to: 'interrupted', action: 'inventory.best-pocket', next: 'compression.continue' },
    { from: 'interrupted', to: 'inventory', action: 'compression.continue', next: 'inventory.best-pocket' },
  ] as const)(
    'consumes native button activation from a held key after transfer into $to',
    ({ from, to, action, next }) => {
      const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
      const chord = bindings.chords(action)[0]!;
      // The key held across the transfer must also be the new owner's, whatever the defaults are.
      expect(bindings.rebind(next, [chord])).toBeUndefined();
      const key = keyInit(chord);
      const keyboard = new KeyboardInput(bindings);
      let context: InputContext = from;
      keyboard.context = () => ({ context, debug: false });
      const commands: InputCommand[] = [];
      keyboard.command = (command) => {
        commands.push(command);
        if (command.action === action && command.phase === 'down') {
          context = to;
        }
      };
      const remove = keyboard.install();
      const button = document.createElement('button');
      document.body.append(button);
      try {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
        button.focus();
        const repeated = new KeyboardEvent('keydown', { ...key, repeat: true, bubbles: true, cancelable: true });
        button.dispatchEvent(repeated);
        expect(repeated.defaultPrevented).toBe(true);
        expect(commands.filter(({ phase }) => phase === 'down').map((command) => command.action)).toEqual([action]);
        button.dispatchEvent(new KeyboardEvent('keyup', { ...key, bubbles: true }));
        button.blur();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
        expect(commands.at(-1)?.action).toBe(next);
      } finally {
        remove();
        button.remove();
      }
    },
  );
  it('toggles the inventory from an interruption prompt instead of leaving the key to the browser', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'interrupted', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    const remove = keyboard.install();
    try {
      const press = new KeyboardEvent('keydown', {
        ...keyInit(bindings.chords('ui.inventory-toggle')[0]!),
        bubbles: true,
        cancelable: true,
      });
      document.body.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
      expect(commands.filter(({ phase }) => phase === 'down').map(({ action }) => action)).toEqual([
        'ui.inventory-toggle',
      ]);
    } finally {
      remove();
    }
  });
  it('leaves to a focused control the Enter or Space it activates on, and binds the rest', () => {
    const activation: readonly Binding[] = ['Enter', 'Space'].map((code) => ({
      id: `fixture.${code}`,
      description: `Fixture ${code}`,
      contexts: ['inventory'],
      commands: [{ id: `fixture.${code}`, kind: 'press' }],
      defaults: [{ code }],
    }));
    const keyboard = new KeyboardInput(new BindingRegistry(activation, storage()));
    keyboard.context = () => ({ context: 'inventory', debug: false });
    const commands: string[] = [];
    keyboard.command = ({ action, phase }) => {
      commands.push(`${action}:${phase}`);
    };
    const remove = keyboard.install();
    const controls = (
      [
        ['<button type="button">', ['Enter', 'Space']],
        ['<details><summary>', ['Enter', 'Space']],
        ['<a href="#">', ['Enter']],
        ['<input type="checkbox">', ['Space']],
      ] as const
    ).map(([markup, owned]) => {
      const host = document.createElement('div');
      host.innerHTML = markup;
      document.body.append(host);
      return {
        host,
        owned: owned as readonly string[],
        control: host.querySelector<HTMLElement>('button, summary, a, input')!,
      };
    });
    const press = (target: EventTarget, code: string) => {
      const down = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
      target.dispatchEvent(down);
      target.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
      return down.defaultPrevented;
    };
    try {
      for (const { control, owned } of controls) {
        control.focus();
        for (const code of ['Enter', 'Space']) {
          commands.length = 0;
          const ownedByControl = owned.includes(code);
          expect(press(control, code), `${control.tagName} ${code}`).toBe(!ownedByControl);
          expect(commands.includes(`fixture.${code}:down`), `${control.tagName} ${code}`).toBe(!ownedByControl);
        }
        control.blur();
      }
      commands.length = 0;
      expect(press(document.body, 'Enter')).toBe(true);
      expect(press(document.body, 'Space')).toBe(true);
      expect(commands.filter((command) => command.endsWith(':down'))).toEqual([
        'fixture.Enter:down',
        'fixture.Space:down',
      ]);
    } finally {
      remove();
      for (const { host } of controls) {
        host.remove();
      }
    }
  });
  it('accepts a physical Shift down with a false Shift flag so strafe remains available', () => {
    const keyboard = new KeyboardInput(
      new BindingRegistry(
        [
          ...fixture,
          {
            id: 'fixture.strafe',
            description: 'Fixture strafe',
            contexts: ['play'],
            commands: [{ id: 'fixture.strafe', kind: 'held-state' }],
            defaults: [{ code: 'KeyD' }],
          },
        ],
        storage(),
      ),
    );
    keyboard.context = () => ({ context: 'play', debug: false });
    keyboard.press(event('KeyW'));
    keyboard.press(event('ShiftLeft', { shiftKey: true }));
    keyboard.release(event('ShiftLeft', { shiftKey: true }));
    keyboard.press(event('KeyW', { repeat: true }));
    const sprintAccepted = keyboard.press(event('ShiftLeft', { shiftKey: false }));
    keyboard.press(event('KeyW', { repeat: true, shiftKey: true }));
    const strafeAccepted = keyboard.press(event('KeyD', { shiftKey: true }));
    expect({
      sprintAccepted,
      strafeAccepted,
      forward: keyboard.held('fixture.move'),
      sprint: keyboard.held('fixture.sprint'),
      strafe: keyboard.held('fixture.strafe'),
    }).toEqual({ sprintAccepted: true, strafeAccepted: true, forward: true, sprint: true, strafe: true });
  });
  it('does not revive a held Shift with a false flag through the menu', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(fixture, storage()));
    let context: InputContext = 'play';
    keyboard.context = () => ({ context, debug: false });
    expect(keyboard.press(event('ShiftLeft', { shiftKey: true }))).toBe(true);
    context = 'menu';
    keyboard.sync();
    expect(keyboard.held('fixture.sprint')).toBe(false);
    expect(keyboard.press(event('ShiftLeft', { repeat: true, shiftKey: false }))).toBe(false);
    context = 'play';
    keyboard.sync();
    expect(keyboard.press(event('ShiftLeft', { repeat: true, shiftKey: false }))).toBe(false);
    expect(keyboard.held('fixture.sprint')).toBe(false);
    keyboard.release(event('ShiftLeft'));
    expect(keyboard.press(event('ShiftLeft', { shiftKey: true }))).toBe(true);
    expect(keyboard.held('fixture.sprint')).toBe(true);
  });
  it('redacts movement codes from the debug trace while text entry has focus', () => {
    const bindings = new BindingRegistry(
      [
        {
          id: 'movement.fixture',
          description: 'Fixture movement',
          contexts: ['play'],
          commands: [{ id: 'movement.fixture', kind: 'held-state' }],
          defaults: [{ code: 'KeyW' }],
        },
      ],
      storage(),
    );
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'play', debug: true });
    const trace = new KeyTrace();
    keyboard.trace = trace.record;
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    try {
      expect(keyboard.press(event('KeyW'), true)).toBe(false);
      keyboard.release(event('KeyW'));
      const { entries } = JSON.parse(trace.export());
      expect(entries.find((entry: { kind: string }) => entry.kind === 'down')).toMatchObject({
        focus: 'editable',
        accepted: false,
        reason: 'editing',
      });
      for (const entry of entries) {
        expect(entry).not.toHaveProperty('code');
        expect(entry.down).toEqual([]);
        expect(entry.blocked).toEqual([]);
        expect(entry.active).toEqual([]);
      }
    } finally {
      field.remove();
    }
  });
  it('records the modifier refusal for a movement down in the debug key trace', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    keyboard.context = () => ({ context: 'play', debug: true });
    const trace = new KeyTrace();
    keyboard.trace = trace.record;
    const left = keyboard.registry.chords('movement.left')[0]!;
    expect(left.modifier).toBeUndefined();
    expect(keyboard.press(new KeyboardEvent('keydown', { code: left.code, shiftKey: true }))).toBe(false);
    expect(JSON.parse(trace.export()).entries.at(-1)).toMatchObject({
      kind: 'down',
      code: left.code,
      context: 'play',
      shiftKey: true,
      accepted: false,
      reason: 'modifiers',
      active: [],
    });
  });
  it('declares conflict-free defaults with valid physical keys and unique semantic commands', () => {
    expect(INPUT_BINDINGS.length).toBeGreaterThan(0);
    for (const debugRun of [false, true]) {
      expect(bindingConflict(INPUT_BINDINGS, new Map(), debugRun)).toBeUndefined();
    }
    // The drive camera stays ungated: pressing the gate would cancel the keys a driver is holding.
    const ungatedDebug = ['debug.gate', 'spawn.confirm', 'debug.drive-camera'];
    expect(
      INPUT_BINDINGS.filter((binding) => binding.debug && !ungatedDebug.includes(binding.id)).every(
        (binding) => binding.gate === 'debug.gate',
      ),
    ).toBe(true);
    expect(INPUT_BINDINGS.find(({ id }) => id === 'spawn.confirm')?.debug).toBe(true);
    expect(INPUT_BINDINGS.find(({ id }) => id === 'spawn.confirm')?.gate).toBeUndefined();
    const commands = INPUT_BINDINGS.flatMap((binding) => binding.commands.map(({ id }) => id));
    expect(new Set(commands).size).toBe(commands.length);
    for (const binding of INPUT_BINDINGS) {
      expect(binding.contexts.length).toBeGreaterThan(0);
      expect(binding.defaults.length).toBeGreaterThan(0);
      for (const chord of binding.defaults) {
        expect(chordIssue(chord)).toBeUndefined();
      }
    }
  });
  it('dispatches the crouch action in play but not in menus or text entry', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    expect(bindings.rebind('player.crouch-toggle', [{ code: 'KeyU' }])).toBeUndefined();
    const keyboard = new KeyboardInput(bindings);
    let context: InputContext = 'play';
    keyboard.context = () => ({ context, debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);

    expect(keyboard.press(event('KeyU'))).toBe(true);
    expect(commands).toEqual([{ action: 'player.crouch-toggle', phase: 'down', at: 0 }]);
    keyboard.release(event('KeyU'));
    commands.length = 0;
    expect(keyboard.press(event('KeyU'), true)).toBe(false);
    expect(commands).toEqual([]);
    let captured: Chord | Refusal | undefined;
    keyboard.capture = (chord) => {
      captured = chord;
    };
    expect(keyboard.press(event('KeyU'))).toBe(true);
    expect(captured).toEqual({ code: 'KeyU' });
    expect(commands).toEqual([]);
    keyboard.release(event('KeyU'));
    keyboard.capture = undefined;

    context = 'menu';
    keyboard.sync();
    expect(keyboard.press(event('KeyU'))).toBe(false);
    context = 'noclip';
    keyboard.sync();
    expect(keyboard.press(event('KeyU'))).toBe(false);
    expect(commands).toEqual([]);
  });
  it('routes the rebound emote key down and up in play, so a release confirms the ring', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    expect(bindings.rebind('emote.menu', [{ code: 'KeyJ' }])).toBeUndefined();
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'play', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    expect(keyboard.press(event('KeyJ'))).toBe(true);
    keyboard.release(event('KeyJ'));
    expect(commands.map(({ action, phase }) => `${action}:${phase}`)).toEqual(['emote.menu:down', 'emote.menu:up']);
  });
  it('passes held movement through the reading-to-play context change', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    let context: InputContext = 'reading';
    keyboard.context = () => ({ context, debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    const forward = keyboard.registry.chords('movement.forward')[0]!;

    expect(keyboard.press(event(forward.code, forward))).toBe(true);
    expect(keyboard.held('movement.forward')).toBe(true);
    context = 'play';
    keyboard.sync();
    expect(keyboard.held('movement.forward')).toBe(true);
    keyboard.release(event(forward.code, forward));
    expect(commands.map(({ action, phase }) => [action, phase])).toEqual([
      ['movement.forward', 'down'],
      ['movement.forward', 'up'],
    ]);
  });
  it.each([
    ['window blur', (keyboard: KeyboardInput) => keyboard.windowBlurred()],
    [
      'hidden document',
      (keyboard: KeyboardInput) => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        try {
          keyboard.visibilityChanged();
        } finally {
          Reflect.deleteProperty(document, 'hidden');
        }
      },
    ],
  ])('accepts the first press of a key held when focus was lost to a %s', (_name, loseFocus) => {
    const keyboard = new KeyboardInput(new BindingRegistry(fixture, storage()));
    keyboard.context = () => ({ context: 'play', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);

    expect(keyboard.press(event('KeyW'))).toBe(true);
    loseFocus(keyboard);
    expect(keyboard.held('fixture.move')).toBe(false);
    commands.length = 0;
    // The keyup went to another window, so the next press arrives with no release before it.
    expect(keyboard.press(event('KeyW'))).toBe(true);
    expect(commands).toEqual([{ action: 'fixture.move', phase: 'down', at: 0 }]);
  });
  it('captures a modifier chord, and a lone modifier on its release', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(fixture, storage()));
    keyboard.context = () => ({ context: 'menu', debug: false });
    const captured: (Chord | Refusal | undefined)[] = [];
    keyboard.capture = (chord) => captured.push(chord);

    keyboard.press(event('ShiftLeft', { shiftKey: true }));
    keyboard.press(event('ShiftLeft', { shiftKey: true, repeat: true }));
    keyboard.press(event('KeyK', { modifier: 'shift' }));
    keyboard.release(event('KeyK', { modifier: 'shift' }));
    keyboard.release(event('ShiftLeft'));
    expect(captured).toEqual([{ code: 'KeyK', modifier: 'shift' }]);

    captured.length = 0;
    keyboard.press(event('ShiftLeft', { shiftKey: true }));
    expect(captured).toEqual([]);
    keyboard.release(event('ShiftLeft'));
    expect(captured).toEqual([{ code: 'ShiftLeft' }]);
    keyboard.capture = undefined;
  });
  it.each([
    { why: 'the left button is fixed', action: 'movement.jump', code: 'Mouse0' },
    { why: 'Mouse 5 is fixed during play', action: 'movement.jump', code: 'Mouse4' },
    { why: 'the right button also drops a held throw', action: 'movement.jump', code: 'Mouse2' },
    { why: 'the left button drags rows in the inventory', action: 'inventory.view-item', code: 'Mouse0' },
    { why: 'a screen action never receives the mouse', action: 'inventory.drop', code: 'Mouse3' },
  ])('refuses a mouse button where $why', ({ action, code }) => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    // Free the right button, so only its fixed use can refuse it.
    expect(bindings.rebind('stance.ready', [{ code: 'KeyJ' }])).toBeUndefined();
    const before = bindings.chords(action);
    expect(bindings.rebind(action, [{ code }])).toBeDefined();
    expect(bindings.chords(action)).toEqual(before);
  });
  it.each(['movement.jump', 'inventory.view-item'])('takes a free mouse button for %s', (action) => {
    expect(new BindingRegistry(INPUT_BINDINGS, storage()).rebind(action, [{ code: 'Mouse3' }])).toBeUndefined();
  });
  it('refuses a mouse button to an action used both in play and on a screen, which it could not close', () => {
    const both = INPUT_BINDINGS.filter((binding) => {
      const contexts = contextsForRun(binding, false);
      const player = !(bindingIsDebugOnly(binding) || binding.readsMouse);
      return player && contexts.includes('play') && contexts.includes('inventory');
    });
    expect(both).not.toEqual([]);
    for (const { id } of both) {
      for (const debugRun of [false, true]) {
        const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
        expect(bindings.rebind(id, [{ code: 'Mouse3' }], debugRun)).toEqual({ why: 'screenOnly', action: id });
      }
    }
  });
  it('counts a debug-only screen against a mouse button only in a debug run', () => {
    const action: Binding = { ...fixture[0]!, contexts: ['play', 'debug-panel'] };
    const rebind = (debugRun: boolean) =>
      new BindingRegistry([action], storage()).rebind(action.id, [{ code: 'Mouse3' }], debugRun);
    expect(rebind(false)).toBeUndefined();
    expect(rebind(true)).toEqual({ why: 'screenOnly', action: action.id });
  });
  it('lets every shipped mouse default stand', () => {
    const shipped = INPUT_BINDINGS.filter(({ defaults }) => defaults.some(({ code }) => POINTER_CODE.test(code)));
    expect(shipped).not.toEqual([]);
    for (const { id, defaults } of shipped) {
      for (const debugRun of [false, true]) {
        expect(new BindingRegistry(INPUT_BINDINGS, storage()).rebind(id, defaults, debugRun)).toBeUndefined();
      }
    }
  });
  it('rebinds the ADS pointer action to another mouse button or a key', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'play', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);

    const shipped = pointerButton(bindings.chords('aim.ads-toggle')[0]!);
    expect(bindings.rebind('aim.ads-toggle', [{ code: 'Mouse3' }])).toBeUndefined();
    expect(bindings.label('aim.ads-toggle')).toBe('Mouse 4');
    expect(keyboard.pressPointer(shipped, { ...NO_MODIFIERS, timeStamp: 1 })).toBe(false);
    expect(
      keyboard.pressPointer(3, { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, timeStamp: 2 }),
    ).toBe(true);
    expect(commands).toEqual([{ action: 'aim.ads-toggle', phase: 'down', at: 2 }]);
    keyboard.releasePointer(3, 3);
    commands.length = 0;

    expect(bindings.rebind('aim.ads-toggle', [{ code: 'KeyU' }])).toBeUndefined();
    expect(keyboard.press(event('KeyU'))).toBe(true);
    expect(commands).toEqual([{ action: 'aim.ads-toggle', phase: 'down', at: 0 }]);
  });
  it('keeps the time and modifiers of a native mouse event, which the event only inherits', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    keyboard.context = () => ({ context: 'play', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    const captured: (Chord | Refusal | undefined)[] = [];
    // As on a MouseEvent, every field is a getter on the prototype.
    class Native {
      readonly shift: boolean;
      constructor(shift: boolean) {
        this.shift = shift;
      }
      get shiftKey() {
        return this.shift;
      }
      get altKey() {
        return false;
      }
      get ctrlKey() {
        return false;
      }
      get metaKey() {
        return false;
      }
      get timeStamp() {
        return 7;
      }
    }

    const ready = pointerButton(keyboard.registry.chords('stance.ready')[0]!);
    keyboard.pressPointer(ready, new Native(false));
    expect(commands).toEqual([{ action: 'stance.ready', phase: 'down', at: 7 }]);
    keyboard.releasePointer(ready, 8);

    keyboard.context = () => ({ context: 'menu', debug: false });
    keyboard.capture = (chord) => captured.push(chord);
    keyboard.pressPointer(4, new Native(true));
    expect(captured).toEqual([{ code: 'Mouse4', modifier: 'shift' }]);
  });
  it('routes ready stance through a rebindable held pointer action', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    keyboard.context = () => ({ context: 'play', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    const ready = pointerButton(keyboard.registry.chords('stance.ready')[0]!);
    expect(keyboard.pressPointer(ready, { ...NO_MODIFIERS, timeStamp: 1 })).toBe(true);
    expect(keyboard.held('stance.ready')).toBe(true);
    keyboard.releasePointer(ready, 2);
    expect(commands.map(({ action, phase }) => [action, phase])).toEqual([
      ['stance.ready', 'down'],
      ['stance.ready', 'up'],
    ]);
  });
  it('keeps ready and ADS held when debug controls enable', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const gate = bindings.chords('debug.gate')[0]!;
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'play', debug: true });
    let ready = false;
    let ads = false;
    keyboard.command = ({ action, phase }) => {
      if (action === 'stance.ready') {
        ready = phase === 'down';
        if (!ready) {
          ads = false;
        }
      }
      if (action === 'aim.ads-toggle' && phase === 'down' && ready) {
        ads = !ads;
      }
    };
    keyboard.cancelled = (preservePointer) => {
      if (!preservePointer) {
        ready = false;
        ads = false;
      }
    };

    const readyButton = pointerButton(bindings.chords('stance.ready')[0]!);
    const adsButton = pointerButton(bindings.chords('aim.ads-toggle')[0]!);
    expect(keyboard.pressPointer(readyButton, { ...NO_MODIFIERS, timeStamp: 1 })).toBe(true);
    expect(keyboard.pressPointer(adsButton, { ...NO_MODIFIERS, timeStamp: 2 })).toBe(true);
    keyboard.releasePointer(adsButton, 3);
    expect([ready, ads]).toEqual([true, true]);
    expect(keyboard.press(event(gate.code, gate))).toBe(true);
    expect([ready, ads, keyboard.held('stance.ready')]).toEqual([true, true, true]);
  });
  it('keeps both continue paths in their separate owners', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const craft = bindings.binding('craft.continue')!;
    const interruption = bindings.binding('compression.continue')!;
    expect(craft.contexts.filter((context) => interruption.contexts.includes(context))).toEqual([]);
  });
  it('gives the reload and throw keys to the carry actions while carrying', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const keyboard = new KeyboardInput(bindings);
    let context: InputContext = 'carrying';
    keyboard.context = () => ({ context, debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    const press = (action: string) => {
      const { code } = bindings.chords(action)[0]!;
      keyboard.press(event(code));
      keyboard.release(event(code));
    };

    press('firearm.reload');
    press('player.throw');
    expect(
      commands
        .filter(({ phase }) => phase === 'down')
        .map(({ action }) => action)
        .sort(compareCodeUnits),
    ).toEqual(['carry.tip', 'carry.turn']);
    commands.length = 0;
    context = 'play';
    keyboard.sync();
    press('carry.turn');
    press('carry.tip');
    expect(commands.map(({ action }) => action)).not.toContain('carry.turn');
    expect(commands.map(({ action }) => action)).not.toContain('carry.tip');
  });
  it('keeps reload and emotes while picking, replacing only throw with turn', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'picking', debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    for (const action of ['firearm.reload', 'player.throw', 'emote.menu']) {
      const { code } = bindings.chords(action)[0]!;
      keyboard.press(event(code));
      keyboard.release(event(code));
    }
    expect(commands.filter(({ phase }) => phase === 'down').map(({ action }) => action)).toEqual([
      'firearm.reload',
      'carry.turn',
      'emote.menu',
    ]);
    const play = INPUT_BINDINGS.filter(({ contexts }) => contexts.includes('play')).map(({ id }) => id);
    const picking = INPUT_BINDINGS.filter(({ contexts }) => contexts.includes('picking')).map(({ id }) => id);
    expect(picking.toSorted(compareCodeUnits)).toEqual(
      play
        .filter((id) => id !== 'player.throw')
        .concat('carry.turn')
        .toSorted(compareCodeUnits),
    );
  });
  it('takes default keys from content and lets a stored rebind win by action id', () => {
    const fromContent = new BindingRegistry(INPUT_BINDINGS, storage()).chords('world.interact');
    expect(fromContent.length).toBeGreaterThan(0);
    const chosen = { code: 'Digit9' };
    expect(fromContent).not.toContainEqual(chosen);
    const stored = storage();
    stored.setItem('skelly.input-bindings', JSON.stringify({ 'world.interact': [chosen] }));
    const rebound = new BindingRegistry(INPUT_BINDINGS, stored);
    expect(rebound.chords('world.interact')).toEqual([chosen]);
    expect(rebound.chords('movement.forward')).toEqual(
      new BindingRegistry(INPUT_BINDINGS, storage()).chords('movement.forward'),
    );
  });
  it('routes the inventory tab chords in play and inventory contexts', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    let context: InputContext = 'play';
    keyboard.context = () => ({ context, debug: false });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    const registry = new BindingRegistry(INPUT_BINDINGS, storage());
    const tabs = [
      'ui.inventory-tab-items',
      'ui.inventory-tab-skills',
      'ui.inventory-tab-crafting',
      'ui.inventory-tab-actions',
    ].map((action) => ({ action, chord: registry.chords(action)[0]! }));

    for (const tab of tabs) {
      expect(keyboard.press(event(tab.chord.code, tab.chord))).toBe(true);
      expect(commands.at(-1)?.action).toBe(tab.action);
      keyboard.release(event(tab.chord.code, tab.chord));
    }
    context = 'inventory';
    keyboard.sync();
    for (const tab of tabs) {
      expect(keyboard.press(event(tab.chord.code, tab.chord))).toBe(true);
      expect(commands.at(-1)?.action).toBe(tab.action);
      keyboard.release(event(tab.chord.code, tab.chord));
    }
    for (const [index, tab] of tabs.entries()) {
      const rebindRegistry = new BindingRegistry(INPUT_BINDINGS, storage());
      expect(rebindRegistry.binding(tab.action)?.contexts).toEqual(expect.arrayContaining(['play', 'inventory']));
      expect(rebindRegistry.rebind(tab.action, [{ code: `Numpad${4 + index}` }])).toBeUndefined();
    }
    expect(registry.binding('inventory.hands')?.contexts).toEqual(['inventory']);
  });
  it('routes a fixture-owned shared ordinary and gated debug chord without a clash', () => {
    const bindings = new BindingRegistry(fixture, storage());
    const ordinary = bindings.chords('fixture.interact')[0]!;
    const gate = bindings.chords('debug.gate')[0]!;
    const debug = bindings.chords('fixture.debug')[0]!;
    const keyboard = new KeyboardInput(bindings);
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    keyboard.context = () => ({ context: 'play', debug: true });
    const downs = () => commands.filter(({ phase }) => phase === 'down').map(({ action }) => action);

    expect(keyboard.press(event(ordinary.code, ordinary))).toBe(true);
    keyboard.release(event(ordinary.code, ordinary));
    expect(downs()).toContain('fixture.interact');
    expect(downs()).not.toContain('fixture.debug');

    commands.length = 0;
    expect(keyboard.press(event(gate.code, gate))).toBe(true);
    expect(keyboard.press(event(debug.code, debug))).toBe(true);
    expect(downs()).toContain('fixture.debug');
    expect(downs()).not.toContain('fixture.interact');
  });
  it('lets the review-map toggle close the map without exposing other debug bindings', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const gate = bindings.chords('debug.gate')[0]!;
    const reviewMap = bindings.chords('debug.review-map-toggle')[0]!;
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'review-map', debug: true });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);

    expect(keyboard.press(event(gate.code, gate))).toBe(true);
    expect(keyboard.held('debug.gate')).toBe(true);
    expect(keyboard.press(event(reviewMap.code, reviewMap))).toBe(true);
    expect(commands.map(({ action, phase }) => [action, phase])).toEqual([
      ['debug.gate', 'down'],
      ['debug.review-map-toggle', 'down'],
    ]);
    const reachable = INPUT_BINDINGS.filter(({ contexts }) => contexts.includes('review-map'));
    expect(reachable.filter(({ debug, id }) => debug && id !== 'debug.gate').map(({ id }) => id)).toEqual([
      'debug.review-map-toggle',
    ]);
  });
  it('keeps noclip flight ungated and concurrent with ordinary movement', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    let context: InputContext = 'noclip';
    keyboard.context = () => ({ context, debug: true });
    expect(keyboard.registry.binding('noclip.ascend')?.gate).toBeUndefined();
    expect(keyboard.registry.binding('noclip.descend')?.gate).toBeUndefined();
    const [ascend, forward, descend, jump] = [
      'noclip.ascend',
      'movement.forward',
      'noclip.descend',
      'movement.jump',
    ].map((action) => keyboard.registry.chords(action)[0]!) as [Chord, Chord, Chord, Chord];
    expect(keyboard.press(event(ascend.code, ascend))).toBe(true);
    expect(keyboard.press(event(forward.code, forward))).toBe(true);
    expect(keyboard.press(event(descend.code, descend))).toBe(true);
    expect(keyboard.held('noclip.ascend')).toBe(true);
    expect(keyboard.held('movement.forward')).toBe(true);
    expect(keyboard.held('noclip.descend')).toBe(true);
    keyboard.release(event(ascend.code, ascend));
    keyboard.release(event(forward.code, forward));
    keyboard.release(event(descend.code, descend));

    context = 'play';
    keyboard.sync();
    expect(keyboard.press(event(jump.code, jump))).toBe(true);
    expect(keyboard.held('movement.jump')).toBe(true);
    expect(keyboard.held('noclip.ascend')).toBe(false);
    keyboard.release(event(jump.code, jump));
    keyboard.press(event(ascend.code, ascend));
    keyboard.press(event(descend.code, descend));
    expect(keyboard.held('noclip.ascend')).toBe(false);
    expect(keyboard.held('noclip.descend')).toBe(false);
  });
  it('admits Alt held keys and alternate bindings without admitting Alt chords or hiding held-gate conflicts', () => {
    const alternatives = INPUT_BINDINGS.map((binding) =>
      binding.id === 'view.free-look' ? { ...binding, defaults: [{ code: 'AltLeft' }, { code: 'AltRight' }] } : binding,
    );
    const bindings = new BindingRegistry(alternatives, storage());
    expect(bindings.rebind('view.free-look', [{ code: 'AltLeft' }, { code: 'AltRight' }])).toBeUndefined();
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'play', debug: false });
    expect(keyboard.press(event('AltRight', { altKey: true }))).toBe(true);
    expect(keyboard.held('view.free-look')).toBe(true);
    const forward = bindings.chords('movement.forward')[0]!;
    expect(forward.modifier).toBeUndefined();
    expect(keyboard.press(event(forward.code, { altKey: true }))).toBe(true);
    expect(keyboard.held('movement.forward')).toBe(true);
    keyboard.release(event('AltRight'));
    keyboard.release(event(forward.code));
    expect(bindings.rebind('movement.sprint', [{ code: 'AltRight' }])).toBeDefined();
    expect(bindings.rebind('view.free-look', [{ code: 'KeyJ' }, { code: 'AltRight' }])).toBeUndefined();
    expect(keyboard.press(event('KeyJ'))).toBe(true);
    expect(keyboard.held('view.free-look')).toBe(true);
    keyboard.release(event('KeyJ'));
    expect(chordIssue({ code: 'KeyJ', modifier: 'alt' })).toBeDefined();
    const defaults = new Map(INPUT_BINDINGS.map((binding) => [binding.id, binding.defaults]));
    defaults.set('view.free-look', [{ code: 'AltRight' }]);
    expect(defaultKeySetIssues(defaults)).toEqual([]);
    expect(controlRowIssue('view.free-look', [{ code: 'AltLeft' }], new Map())).toBeUndefined();
    expect(controlRowIssue('view.free-look', [{ code: 'KeyJ', modifier: 'alt' }], new Map())).toBeDefined();

    const gate: Binding = { ...fixture[3]!, defaults: [{ code: 'AltLeft' }] };
    const gated: Binding = { ...fixture[4]!, defaults: [{ code: 'KeyJ' }] };
    const held: Binding = { ...fixture[1]!, defaults: [{ code: 'KeyJ' }, { code: 'AltLeft' }] };
    expect(bindingConflict([gate, gated, held], new Map())).toBeDefined();
  });
  it('binds a debug spawn action only through a controls row naming a loaded actor', () => {
    const { id } = debugSpawnActorRow('fixture_roamer', 'Fixture roamer');
    const keys = [{ code: 'Numpad1' }];
    const gate = { id: 'debug.gate', keys: [{ code: 'F2' }] };
    expect(bindingsFromControls({ controls: [gate] }).some((binding) => binding.id === id)).toBe(false);
    const keyed = bindingsFromControls({ controls: [gate, { id, keys }] }).find((binding) => binding.id === id);
    expect(keyed).toMatchObject({ debug: true, gate: 'debug.gate', defaults: keys });
    expect(controlRowIssue(id, keys, new Map([['fixture_roamer', {}]]))).toBeUndefined();
    expect(controlRowIssue(id, keys, new Map())).toBeDefined();
  });
  it('reports a key conflict between a keyed debug spawn row and a catalogue action', () => {
    const { id } = debugSpawnActorRow('fixture_roamer', 'Fixture roamer');
    const defaults = new Map(INPUT_BINDINGS.map((binding) => [binding.id, binding.defaults]));
    const taken = defaults.get('debug.god-toggle')!;
    expect(defaultKeySetIssues(defaults)).toEqual([]);
    expect(defaultKeySetIssues(defaults.set(id, taken))).not.toEqual([]);
  });
  it('keeps modifier admission consistent across capture, captured press, live press, storage and content', () => {
    const binding: Binding = { ...fixture[1]!, defaults: [{ code: 'KeyJ' }] };
    const callers: readonly { name: string; accepts: (chord: Chord) => boolean }[] = [
      { name: 'capture', accepts: (chord) => !('why' in capturedChord(event(chord.code, chord))) },
      {
        name: 'captured press',
        accepts: (chord) => {
          const keyboard = new KeyboardInput(new BindingRegistry([binding], storage()));
          keyboard.capture = () => undefined;
          return keyboard.press(event(chord.code, chord));
        },
      },
      {
        name: 'live press',
        accepts: (chord) => {
          const keyboard = new KeyboardInput(new BindingRegistry([{ ...binding, defaults: [chord] }], storage()));
          keyboard.context = () => ({ context: 'play', debug: false });
          return keyboard.press(event(chord.code, chord));
        },
      },
      {
        name: 'storage',
        accepts: (chord) => {
          const preferences = storage();
          preferences.setItem('skelly.input-bindings', JSON.stringify({ [binding.id]: [chord] }));
          return new BindingRegistry([binding], preferences).diagnostics.length === 0;
        },
      },
      { name: 'content', accepts: (chord) => controlRowIssue('view.free-look', [chord], new Map()) === undefined },
    ];
    const cases: readonly { chord: Chord; allowed: boolean }[] = [
      { chord: { code: 'KeyJ' }, allowed: true },
      { chord: { code: 'KeyJ', modifier: 'shift' }, allowed: true },
      { chord: { code: 'AltLeft' }, allowed: true },
      { chord: { code: 'KeyJ', modifier: 'alt' }, allowed: false },
      { chord: { code: 'KeyJ', modifier: 'ctrl' }, allowed: false },
      { chord: { code: 'KeyJ', modifier: 'meta' }, allowed: false },
      { chord: { code: 'ControlLeft' }, allowed: false },
      { chord: { code: 'MetaLeft' }, allowed: false },
    ];
    for (const { name, accepts } of callers) {
      for (const { chord, allowed } of cases) {
        expect(accepts(chord), `${name}: ${JSON.stringify(chord)}`).toBe(allowed);
      }
    }
  });
  it('rejects browser-owned modifiers for every game binding', () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    for (const binding of INPUT_BINDINGS) {
      for (const modifier of REFUSED_MODIFIERS) {
        expect(bindings.rebind(binding.id, [{ code: 'KeyJ', modifier }])).toBeDefined();
      }
    }
  });
  it('rejects an ungated debug action sharing a game action chord', () => {
    const game: Binding = {
      id: 'fixture.game',
      description: 'Fixture game action',
      contexts: ['play'],
      commands: [{ id: 'fixture.game', kind: 'press' }],
      defaults: [{ code: 'KeyJ' }],
    };
    const debug: Binding = {
      id: 'fixture.ungated-debug',
      description: 'Fixture ungated debug action',
      contexts: ['play'],
      commands: [{ id: 'fixture.ungated-debug', kind: 'press' }],
      defaults: [{ code: 'KeyJ' }],
      debug: true,
    };
    expect(bindingConflict([game, debug], new Map())).toEqual(expect.any(String));
  });
  it('persists accepted rebinds, refuses overlapping modifiers atomically, drops invalid preferences and resets labels', () => {
    const prefs = storage();
    const bindings = new BindingRegistry(fixture, prefs);
    const clashWith = (chord: Chord) => {
      const refusal = bindings.rebind('fixture.interact', [chord]);
      return refusal?.why === 'conflict' ? [refusal.action, refusal.other] : [];
    };
    expect(clashWith({ code: 'KeyW' })).toContain('fixture.move');
    expect(clashWith({ code: 'KeyJ', modifier: 'shift' })).toContain('fixture.sprint');
    expect(bindings.label('fixture.interact')).toBe('F');
    expect(bindings.rebind('fixture.interact', [{ code: 'KeyJ' }])).toBeUndefined();
    const restored = new BindingRegistry(fixture, prefs);
    expect(restored.label('fixture.interact')).toBe('J');
    expect(restored.rebind('debug.gate', [{ code: 'KeyF' }])).toBeDefined();
    expect(restored.rebind('fixture.debug', [{ code: 'KeyJ' }])).toBeUndefined();
    restored.setLayout(new Map([['KeyJ', 'Fixture key']]));
    const chordLabel = restored.alternativeLabel('fixture.debug', 0);
    expect(chordLabel.indexOf(restored.label('debug.gate'))).toBeLessThan(chordLabel.indexOf('Fixture key'));
    expect(restored.rebind('fixture.quick', [{ code: 'ShiftLeft' }])).toBeDefined();
    expect(restored.rebind('fixture.quick', [{ code: 'KeyJ', modifier: 'alt' }])).toBeDefined();
    expect(restored.label('fixture.quick')).toBe('T');
    prefs.setItem(
      'skelly.input-bindings',
      JSON.stringify({
        unknown: [{ code: 'KeyJ' }],
        'fixture.interact': [{ code: 'Unidentified' }],
        'fixture.move': [{ code: 'KeyF' }],
        'fixture.inventory': [{ code: 'KeyJ' }],
        'fixture.quick': [{ code: 'ShiftLeft' }],
      }),
    );
    const validated = new BindingRegistry(fixture, prefs);
    expect(validated.label('fixture.interact')).toBe('F');
    expect(validated.label('fixture.move')).toBe('W');
    expect(validated.label('fixture.inventory')).toBe('J');
    expect(validated.label('fixture.quick')).toBe('T');
    expect(validated.diagnostics).toHaveLength(3);
    validated.reset();
    expect(new BindingRegistry(fixture, prefs).label('fixture.inventory')).toBe('F');
    validated.setLayout(new Map([['KeyF', 'φ']]));
    expect(validated.label('fixture.inventory')).toBe('φ');
  });
  it('cancels Chrome DevTools shortcuts except in editable targets or while reporting binding refusal', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    keyboard.context = () => ({ context: 'play', debug: false });
    const remove = keyboard.install();
    const dispatch = (target: EventTarget, code: string, modifiers: KeyboardEventInit = {}, cancelable = true) => {
      const key = new KeyboardEvent('keydown', { code, bubbles: true, cancelable, ...modifiers });
      target.dispatchEvent(key);
      return key;
    };

    try {
      for (const code of ['KeyC', 'KeyI', 'KeyJ']) {
        expect(dispatch(globalThis, code, { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true);
      }
      expect(dispatch(globalThis, 'F12').defaultPrevented).toBe(true);
      expect(dispatch(globalThis, 'KeyC', { metaKey: true, shiftKey: true }).defaultPrevented).toBe(true);
      for (const code of ['KeyI', 'KeyJ']) {
        expect(dispatch(globalThis, code, { metaKey: true, altKey: true }).defaultPrevented).toBe(true);
      }

      const input = document.createElement('input');
      document.body.append(input);
      expect(dispatch(input, 'KeyI', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(dispatch(globalThis, 'KeyI', { ctrlKey: true, shiftKey: true }, false).defaultPrevented).toBe(false);
      expect(dispatch(globalThis, 'KeyK', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);

      let refusal: Chord | Refusal | undefined;
      keyboard.capture = (value) => {
        refusal = value;
      };
      expect(dispatch(globalThis, 'KeyI', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(refusal).toHaveProperty('why');
    } finally {
      remove();
    }
  });
  it.each(['mousemove', 'keydown', 'focus'] as const)('reconciles lost Alt and movement on %s', (type) => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    keyboard.context = () => ({ context: 'play', debug: false });
    const forward = keyInit(keyboard.registry.chords('movement.forward')[0]!);
    const freeLook = keyboard.registry.chords('view.free-look')[0]!.code;
    // Another key the player can press: the first shipped key bound to neither action.
    const other = INPUT_BINDINGS.flatMap(({ defaults }) => defaults).find(
      ({ code, modifier }) => !modifier && code !== forward.code && code !== freeLook && !code.startsWith('Mouse'),
    )!.code;
    const remove = keyboard.install();
    try {
      globalThis.dispatchEvent(new KeyboardEvent('keydown', forward));
      globalThis.dispatchEvent(new KeyboardEvent('keydown', { code: freeLook, altKey: false }));
      expect(keyboard.held('movement.forward')).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(true);
      globalThis.dispatchEvent(new MouseEvent('mousemove', { altKey: true }));
      expect(keyboard.held('movement.forward')).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(true);
      // The releases and blur never reach this owner; recovery must use independent browser evidence.
      const evidence = {
        keydown: new KeyboardEvent('keydown', { code: other, altKey: false }),
        focus: new Event('focus'),
        mousemove: new MouseEvent('mousemove', { altKey: false }),
      }[type];
      globalThis.dispatchEvent(evidence);
      expect(keyboard.held('view.free-look')).toBe(false);
      expect(keyboard.held('movement.forward')).toBe(false);
      globalThis.dispatchEvent(new KeyboardEvent('keydown', forward));
      globalThis.dispatchEvent(new KeyboardEvent('keydown', { code: freeLook, altKey: true }));
      expect(keyboard.held('movement.forward')).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(true);
    } finally {
      remove();
    }
  });
  it.each(['focus', 'visibility', 'pointer-lock'] as const)('clears held keys on sampled %s loss', (lost) => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    keyboard.context = () => ({ context: 'play', debug: false });
    let focused = true;
    let hidden = false;
    let locked = true;
    const properties = ['hasFocus', 'hidden', 'pointerLockElement'] as const;
    const originals = properties.map((name) => Object.getOwnPropertyDescriptor(document, name));
    Object.defineProperties(document, {
      hasFocus: { configurable: true, value: () => focused },
      hidden: { configurable: true, get: () => hidden },
      pointerLockElement: { configurable: true, get: () => (locked ? document.body : null) },
    });
    const forward = keyboard.registry.chords('movement.forward')[0]!;
    const freeLook = keyboard.registry.chords('view.free-look')[0]!;
    try {
      keyboard.press(event(forward.code, forward));
      keyboard.press(event(freeLook.code, { altKey: true }));
      keyboard.reconcileFocus();
      expect(keyboard.held('movement.forward')).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(true);
      focused = lost !== 'focus';
      hidden = lost === 'visibility';
      locked = lost !== 'pointer-lock';
      keyboard.reconcileFocus();
      expect(keyboard.held('view.free-look')).toBe(false);
      expect(keyboard.held('movement.forward')).toBe(false);
      focused = true;
      hidden = false;
      locked = true;
      keyboard.press(event(forward.code, forward));
      expect(keyboard.held('movement.forward')).toBe(true);
    } finally {
      for (const [index, name] of properties.entries()) {
        const original = originals[index];
        if (original) {
          Object.defineProperty(document, name, original);
        } else {
          Reflect.deleteProperty(document, name);
        }
      }
    }
  });
  it('cancels browser chords only while playing with pointer lock and outside text fields', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(INPUT_BINDINGS, storage()));
    let context: InputContext = 'play';
    keyboard.context = () => ({ context, debug: false });
    const remove = keyboard.install();
    let locked: Element | null = document.body;
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => locked });
    const freeLook = keyboard.registry.chords('view.free-look')[0]!.code;
    const prevented = (target: EventTarget, code: string, modifiers: KeyboardEventInit) => {
      const key = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...modifiers });
      target.dispatchEvent(key);
      return key.defaultPrevented;
    };

    try {
      expect(prevented(globalThis, 'KeyU', { ctrlKey: true })).toBe(true);
      expect(prevented(globalThis, 'KeyS', { metaKey: true })).toBe(true);
      expect(prevented(globalThis, 'ArrowLeft', { altKey: true })).toBe(true);
      expect(prevented(globalThis, 'ControlLeft', { ctrlKey: true })).toBe(false);
      expect(prevented(globalThis, freeLook, { altKey: true })).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(true);
      const altUp = new KeyboardEvent('keyup', { code: freeLook, bubbles: true, cancelable: true });
      globalThis.dispatchEvent(altUp);
      expect(altUp.defaultPrevented).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(false);
      prevented(globalThis, freeLook, { altKey: true });
      locked = null;
      document.dispatchEvent(new Event('pointerlockchange'));
      expect(keyboard.held('view.free-look')).toBe(false);
      locked = document.body;
      expect(prevented(globalThis, freeLook, { altKey: true })).toBe(true);
      expect(keyboard.held('view.free-look')).toBe(true);
      keyboard.release(event(freeLook));

      context = 'picking';
      expect(prevented(globalThis, 'KeyU', { ctrlKey: true })).toBe(true);
      prevented(globalThis, freeLook, { altKey: true });
      expect(keyboard.held('view.free-look')).toBe(true);
      locked = null;
      keyboard.reconcileFocus();
      expect(keyboard.held('view.free-look')).toBe(false);
      locked = document.body;

      const input = document.createElement('input');
      document.body.append(input);
      expect(prevented(input, 'KeyU', { ctrlKey: true })).toBe(false);
      context = 'menu';
      expect(prevented(globalThis, 'KeyU', { ctrlKey: true })).toBe(false);
      context = 'play';
      locked = null;
      expect(prevented(globalThis, 'KeyU', { ctrlKey: true })).toBe(false);
    } finally {
      remove();
      Reflect.deleteProperty(document, 'pointerLockElement');
    }
  });
  it('routes a gate chord exclusively, suppresses repeats, and requires release after an owner transition', () => {
    const keyboard = new KeyboardInput(new BindingRegistry(fixture, storage()));
    let context: InputContext = 'play';
    keyboard.context = () => ({ context, debug: true });
    const commands: InputCommand[] = [];
    keyboard.command = (command) => commands.push(command);
    keyboard.press(event('KeyF'));
    expect(commands.at(-1)?.action).toBe('fixture.interact');
    keyboard.release(event('KeyF'));
    keyboard.press(event('ShiftLeft', { shiftKey: true }));
    keyboard.press(event('KeyW', { shiftKey: true }));
    expect(keyboard.held('fixture.move')).toBe(true);
    keyboard.release(event('KeyW'));
    keyboard.release(event('ShiftLeft'));
    keyboard.press(event('F3'));
    expect(keyboard.press(event('F3', { repeat: true }))).toBe(true);
    expect(keyboard.held('debug.gate')).toBe(true);
    commands.length = 0;
    keyboard.press(event('KeyF'));
    keyboard.press(event('KeyF', { repeat: true }));
    expect(commands).toEqual([{ action: 'fixture.debug', phase: 'down', at: 0 }]);
    context = 'inventory';
    keyboard.sync();
    expect(keyboard.press(event('KeyF', { repeat: true }))).toBe(false);
    keyboard.release(event('KeyF'));
    keyboard.release(event('F3'));
    commands.length = 0;
    keyboard.press(event('KeyF'));
    expect(commands[0]?.action).toBe('fixture.inventory');
    keyboard.cancel();
    expect(keyboard.held('fixture.inventory')).toBe(false);
    keyboard.release(event('KeyF'));
    commands.length = 0;
    keyboard.press(event('KeyF'), true);
    expect(commands).toEqual([]);
    keyboard.release(event('KeyF'));
    expect(keyboard.registry.rebind('debug.gate', [{ code: 'F2' }])).toBeUndefined();
    expect(keyboard.registry.rebind('fixture.debug', [{ code: 'KeyJ' }])).toBeUndefined();
    keyboard.registry.setLayout(new Map([['KeyJ', 'Fixture key']]));
    const chordLabel = keyboard.registry.alternativeLabel('fixture.debug', 0);
    expect(chordLabel.indexOf(keyboard.registry.label('debug.gate'))).toBeLessThan(chordLabel.indexOf('Fixture key'));
    expect(keyboard.registry.rebind('fixture.debug', [{ code: 'KeyF' }])).toBeUndefined();
    expect(keyboard.press(event('F3'))).toBe(false);
    keyboard.release(event('F3'));
    expect(keyboard.press(event('F2'))).toBe(true);
    commands.length = 0;
    keyboard.press(event('KeyF'));
    expect(commands).toEqual([{ action: 'fixture.debug', phase: 'down', at: 0 }]);
    keyboard.release(event('KeyF'));
    keyboard.release(event('F2'));
    commands.length = 0;
    keyboard.context = () => ({ context: 'inventory', debug: false });
    expect(keyboard.press(event('F2'))).toBe(false);
    expect(commands).toEqual([]);
  });
});

describe('driving throttle keys', () => {
  /** The shipped keys in the driving context, each press and release routed to the drive controls as play routes them. */
  const driving = () => {
    const bindings = new BindingRegistry(INPUT_BINDINGS, storage());
    const keyboard = new KeyboardInput(bindings);
    keyboard.context = () => ({ context: 'driving', debug: true });
    const controls = new DriveControls(STEERING);
    const commands: InputCommand[] = [];
    keyboard.command = (command) => {
      commands.push(command);
      if (command.phase === 'down') {
        controls.press(command.action);
      } else {
        controls.release(command.action);
      }
    };
    return { bindings, keyboard, controls, commands };
  };
  const tap = (keyboard: KeyboardInput, chord: Chord): void => {
    keyboard.press(event(chord.code, chord));
    keyboard.release(event(chord.code, chord));
  };

  it('steps the setting up on a lone raise-key release, never on a gated Shift chord, and steers under Shift', () => {
    const { bindings, keyboard, controls, commands } = driving();
    const [lower] = bindings.chords('drive.throttle-down');
    // The raise key is a Shift key by design, whichever the shipped default is.
    const [raise] = bindings.chords('drive.throttle-up');
    const shiftDown = event(raise!.code, { shiftKey: true });
    tap(keyboard, lower!);
    tap(keyboard, lower!);
    const lowered = controls.throttleSettingPercent;
    keyboard.press(shiftDown);
    keyboard.release(event(raise!.code));
    const raised = controls.throttleSettingPercent;

    const gated = bindings.bindings.find(
      ({ id, gate, contexts }) =>
        gate !== undefined &&
        contexts.includes('driving') &&
        bindings.chords(id).some(({ modifier }) => modifier === 'shift'),
    );
    expect(gated).toBeDefined();
    const [gateChord] = bindings.chords('debug.gate');
    const chord = bindings.chords(gated!.id).find(({ modifier }) => modifier === 'shift')!;
    const gatedChordOrders = [
      [shiftDown, event(gateChord!.code, { shiftKey: true })],
      [event(gateChord!.code), shiftDown],
    ];
    for (const [first, second] of gatedChordOrders) {
      commands.length = 0;
      keyboard.press(first!);
      keyboard.press(second!);
      keyboard.press(event(chord.code, chord));
      keyboard.release(event(chord.code, chord));
      keyboard.release(event(gateChord!.code));
      keyboard.release(event(raise!.code));
      expect(commands).toContainEqual({ action: gated!.id, phase: 'down', at: 0 });
      expect(controls.throttleSettingPercent).toBe(raised);
    }
    keyboard.press(shiftDown);
    keyboard.press(event(bindings.chords('drive.steer-left')[0]!.code, { shiftKey: true }));

    // Raised below the top, so a gated chord that also raised the setting would show.
    expect(raised).toBeGreaterThan(lowered);
    expect(raised).toBeLessThan(SETTING_MAX_PERCENT);
    expect(keyboard.held('drive.steer-left')).toBe(true);
  });

  // General repeat suppression is tested on fixture bindings; this catches the shipped throttle binding admitting
  // repeats, which would read a held key as a double press.
  it('never opens the pedal fully from the throttle key held through its repeats', () => {
    const { bindings, keyboard, controls } = driving();
    tap(keyboard, bindings.chords('drive.throttle-down')[0]!);
    const [throttle] = bindings.chords('drive.throttle');
    const step = () => controls.step({ ...NO_KEYS, throttle: keyboard.held('drive.throttle') });
    keyboard.press(event(throttle!.code));
    step();
    for (let i = 0; i < 4; i++) {
      keyboard.press(event(throttle!.code, { repeat: true }));
      step();
    }
    const settled = Array.from({ length: LONG_HOLD_STEPS }, step);

    expect(settled.at(-1)?.throttle).toBe(controls.throttleSettingPercent / 100);
  });
});
