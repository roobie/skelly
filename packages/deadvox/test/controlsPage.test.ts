import {
  BINDINGS_STORAGE_KEY,
  BindingRegistry,
  bindingIsDebugOnly,
  bindingsFromControls,
  contextsForRun,
  debugSpawnActorRow,
  type InputContext,
  isTimed,
  type PreferenceStorage,
} from '@skelly/engine/input';
import { DEBUG_ONLY_CONTEXTS } from '@skelly/engine/internal/core/inputActions.ts';
import { bindingConflict } from '@skelly/engine/internal/game/bindingRegistry.ts';
import { compareCodeUnits } from '@skelly/engine/packs';
import {
  controlKeyUses,
  controlRows,
  controlsPageAddress,
  controlsPageHref,
  searchControlRows,
} from '@skelly/presentation/internal/presentation/controls.ts';
import { createKeyboardInput, KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { Window } from 'happy-dom';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseRegistry, baseScreenText } from './baseRegistry.ts';

const contextWordSeparator = /[^a-z0-9-]+/;
const dom = new Window();
for (const key of [
  'document',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'KeyboardEvent',
  'Document',
  'DocumentFragment',
] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
}
Object.defineProperty(globalThis, 'window', { configurable: true, value: dom });
// The page and `KeyboardInput.install` listen on the global object, which is the DOM window in a browser.
for (const key of ['addEventListener', 'removeEventListener'] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom[key].bind(dom) });
}
const { mountControlsPage } = await import('@skelly/presentation/internal/ui/controlsPage.ts');
const text = baseScreenText().controlsPage;
const groupTitle = (group: string): string => `group ${group}`;
const rowsOf = (registry: BindingRegistry, debugRun = false) => controlRows(registry, text.browserCap, debugRun);

afterAll(() => dom.happyDOM.abort());
afterEach(() => {
  // The page's own listeners go with a reload; here they only need their capture ended.
  dom.dispatchEvent(new dom.Event('blur'));
  document.body.replaceChildren();
});

const memoryStorage = () => {
  let saved: string | null = null;
  return {
    getItem: () => saved,
    setItem: (_key: string, value: string) => {
      saved = value;
    },
    removeItem: () => {
      saved = null;
    },
  };
};

const open = ({
  registry = new BindingRegistry(INPUT_BINDINGS),
  debug = false,
  actions = [] as readonly string[],
  words = text,
} = {}) => {
  const root = document.createElement('main');
  document.body.append(root);
  const keyboard = new KeyboardInput(registry);
  if (debug) {
    registry.setDebugRun();
  }
  mountControlsPage({ root, text: words, keyboard, address: { fromGame: true, debug, actions } });
  const row = (id: string) => root.querySelector<HTMLElement>(`[data-input-action="${id}"]`);
  const listed = () =>
    [...root.querySelectorAll<HTMLElement>('[data-input-action]')].map(({ dataset }) => dataset.inputAction!);
  const notice = (id: string) => row(id)?.querySelector('[role="status"]')?.textContent?.trim() ?? '';
  const change = (id: string) => row(id)!.querySelector<HTMLButtonElement>('[data-alternative="0"]')!.click();
  return { root, registry, keyboard, row, listed, notice, change };
};

const pair = () =>
  INPUT_BINDINGS.flatMap((first, index) => INPUT_BINDINGS.slice(index + 1).map((second) => ({ first, second }))).find(
    ({ first, second }) => {
      const [firstChord] = first.defaults;
      const [secondChord] = second.defaults;
      return (
        !(bindingIsDebugOnly(first) || bindingIsDebugOnly(second)) &&
        first.gate === second.gate &&
        first.contexts.some((context) => second.contexts.includes(context) && !DEBUG_ONLY_CONTEXTS.has(context)) &&
        firstChord !== undefined &&
        secondChord !== undefined &&
        (firstChord.code !== secondChord.code || firstChord.modifier !== secondChord.modifier)
      );
    },
  )!;

const debugKeyCollision = () => {
  const debugGate = INPUT_BINDINGS.find(
    (binding) => bindingIsDebugOnly(binding) && INPUT_BINDINGS.some((candidate) => candidate.gate === binding.id),
  )!;
  const debugChord = debugGate.defaults[0]!;
  const ordinary = INPUT_BINDINGS.filter((binding) => !bindingIsDebugOnly(binding)).find((binding) => {
    const [chord] = binding.defaults;
    if (
      !chord ||
      (chord.code === debugChord.code && chord.modifier === debugChord.modifier) ||
      !binding.contexts.some((context) => debugGate.contexts.includes(context))
    ) {
      return false;
    }
    const candidate = new Map([[binding.id, [debugChord, ...binding.defaults.slice(1)]]]);
    const issue = bindingConflict(INPUT_BINDINGS, candidate);
    return (
      issue?.includes(binding.description) &&
      issue.includes(debugGate.description) &&
      bindingConflict(INPUT_BINDINGS, candidate, false) === undefined
    );
  });
  return { ordinary: ordinary!, debug: debugGate };
};

const fixture = (id: string, description: string, code: string) => ({
  id,
  description,
  contexts: ['play'] as const,
  commands: [{ id, kind: 'press' }] as const,
  defaults: [{ code }],
});

describe('control rows', () => {
  it('gives every action outside the development tools a name and task, and every timed one a gesture', () => {
    const player = INPUT_BINDINGS.filter((binding) => !(binding.debug || bindingIsDebugOnly(binding)));

    expect(player.filter(({ listing }) => !listing).map(({ id }) => id)).toEqual([]);
    expect(player.filter((binding) => isTimed(binding) && !binding.listing?.gesture).map(({ id }) => id)).toEqual([]);
  });

  it('derives keys from the effective registry, with one row per action', () => {
    const registry = new BindingRegistry([fixture('fixture.action', 'Fixture action', 'KeyJ')]);
    const keysOf = () => rowsOf(registry).find(({ id }) => id === 'fixture.action')?.keys;

    expect(keysOf()).toEqual(['J']);
    expect(registry.rebind('fixture.action', [{ code: 'KeyK' }])).toBeUndefined();
    expect(keysOf()).toEqual(['K']);
    const ids = rowsOf(new BindingRegistry(INPUT_BINDINGS)).map(({ id }) => id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it('keeps debug-only actions and contexts out of an ordinary run', () => {
    const registry = new BindingRegistry(INPUT_BINDINGS);
    const debugOnly = INPUT_BINDINGS.filter(bindingIsDebugOnly);
    const ordinary = rowsOf(registry);
    const debug = rowsOf(registry, true);

    expect(debugOnly.length).toBeGreaterThan(0);
    expect(ordinary.filter(({ id }) => debugOnly.some((binding) => binding.id === id))).toEqual([]);
    expect(debugOnly.filter(({ id }) => !debug.some((row) => row.id === id))).toEqual([]);
    expect(ordinary.flatMap(({ contexts }) => contexts).filter((context) => DEBUG_ONLY_CONTEXTS.has(context))).toEqual(
      [],
    );
  });

  it('finds by name, group, gesture and key, by case-insensitive substring only', () => {
    const rows = rowsOf(
      new BindingRegistry([
        {
          ...fixture('fixture.load', 'Load the magazine', 'KeyR'),
          listing: { group: 'fight', name: 'Loading', cap: 'Load', gesture: 'Double press: cycle' },
        },
        fixture('fixture.ready', 'Ready to aim', 'KeyQ'),
      ]),
    );
    const found = (query: string) => searchControlRows(rows, query, groupTitle).map(({ id }) => id);

    expect(found('THE MAG')).toContain('fixture.load');
    expect(found('loading')).toContain('fixture.load');
    expect(found('cycle')).toContain('fixture.load');
    expect(found('group fight')).toContain('fixture.load');
    expect(found('q')).toContain('fixture.ready');
    expect(found('relad')).toEqual([]);
    expect(found('   ')).toHaveLength(rows.length);
  });

  it('resolves authored guidance topics to game controls rather than browser rows', () => {
    const guides = [...baseRegistry().layouts.values()].flatMap((layout) => (layout.guidance ? [layout.guidance] : []));
    expect(guides.length).toBeGreaterThan(0);
    const ids = new Set(rowsOf(new BindingRegistry(INPUT_BINDINGS)).map(({ id }) => id));
    for (const step of guides.flatMap((guide) => guide.steps)) {
      expect(step.topics.length).toBeGreaterThan(0);
      expect(step.topics.filter((id) => !ids.has(id) || id.startsWith('browser.'))).toEqual([]);
    }
  });

  it('draws each key of each action on the tabs of the places it works in, and on no other', () => {
    // Which tab shows what is reached in each place; a new context has to be given one here.
    const tabOf: Readonly<Record<InputContext, 'foot' | 'driving' | 'menus'>> = {
      play: 'foot',
      carrying: 'foot',
      picking: 'foot',
      noclip: 'foot',
      build: 'foot',
      driving: 'driving',
      seated: 'driving',
      title: 'menus',
      menu: 'menus',
      inventory: 'menus',
      reading: 'menus',
      interrupted: 'menus',
      spawn: 'menus',
      'debug-panel': 'menus',
      'review-map': 'menus',
    };
    const registry = new BindingRegistry(INPUT_BINDINGS);
    const rows = rowsOf(registry);
    const tabs = ['foot', 'driving', 'menus'] as const;
    const uses = new Map(tabs.map((tab) => [tab, controlKeyUses(registry, rows, tab)]));
    const wrong = INPUT_BINDINGS.filter((candidate) => !(bindingIsDebugOnly(candidate) || candidate.debug)).flatMap(
      (binding) => {
        const places = contextsForRun(binding, false);
        return registry.chords(binding.id).flatMap((chord, alternative) =>
          tabs
            .filter((tab) => {
              const drawn = (uses.get(tab)!.get(chord.code) ?? []).some(
                (use) => use.row.id === binding.id && use.alternative === alternative,
              );
              return drawn !== places.some((context) => tabOf[context] === tab);
            })
            .map((tab) => `${binding.id} ${alternative} ${tab}`),
        );
      },
    );

    expect(wrong).toEqual([]);
  });
});

describe('controls page', () => {
  it('labels a keyed debug spawn row by its actor content name after load', () => {
    const typeId = 'fixture_roamer';
    const { id } = debugSpawnActorRow(typeId, typeId);
    const controls = [
      { id: 'debug.gate', keys: [{ code: 'F2' }] },
      { id, keys: [{ code: 'Numpad1' }] },
    ];
    const registry = new BindingRegistry(bindingsFromControls({ controls }));
    const { row } = open({ registry, debug: true });
    for (const name of ['Fixture first name', 'Fixture second name']) {
      registry.setSpawnActorNames([{ id: typeId, name }]);
      expect(row(id)?.textContent).toContain(name);
    }
  });

  it('has a development tools tab and rows only for a debug run', () => {
    const debugOnly = INPUT_BINDINGS.filter(bindingIsDebugOnly);
    const ordinary = open();
    const debug = open({ debug: true });

    expect(ordinary.root.querySelector('[data-tab="debug"]')).toBeNull();
    expect(debugOnly.filter(({ id }) => ordinary.row(id))).toEqual([]);
    expect(debug.root.querySelector('[data-tab="debug"]')).not.toBeNull();
    expect(debugOnly.filter(({ id }) => !debug.row(id))).toEqual([]);
  });

  it('shows every row of the run once, each with its name and all its keys', () => {
    const { root, registry, row, listed } = open();
    const rows = rowsOf(registry);

    expect(rows.length).toBeGreaterThan(0);
    expect(listed().toSorted(compareCodeUnits)).toEqual(rows.map(({ id }) => id).toSorted(compareCodeUnits));
    for (const { id, name, keys } of rows) {
      expect(row(id)!.querySelector('.control-name')!.textContent!.trim().startsWith(name), id).toBe(true);
      expect(
        [...row(id)!.querySelector('.control-keys')!.children].map((key) => key.textContent),
        id,
      ).toEqual(keys);
    }
    expect(root.querySelector('#controls-search')).not.toBe(document.activeElement);
  });

  it('puts focus on the search when it arrives on a tutorial topic', () => {
    const { root } = open({ actions: ['world.interact'] });

    expect(root.querySelector('#controls-search')).toBe(document.activeElement);
  });

  it('opens a tutorial topic on its own actions, with the whole list one click away', () => {
    const topic = ['movement.forward', 'world.interact'];
    const address = controlsPageAddress(new URL(controlsPageHref({ actions: topic }), 'https://example.test/').search);
    expect(address).toEqual({ fromGame: true, debug: false, actions: topic });

    const { root, listed } = open({ actions: address.actions });
    expect(new Set(listed())).toEqual(new Set(topic));
    root.querySelector<HTMLButtonElement>('[data-show-all]')!.click();
    expect(listed().length).toBeGreaterThan(topic.length);
  });

  it('leaves the binding unchanged when a capture is cancelled, and takes a mouse button pressed elsewhere', () => {
    const { root, registry, keyboard, change } = open();
    const binding = pair().first;
    const free = [1, 2, 3, 4].find(
      (button) => !INPUT_BINDINGS.some((candidate) => candidate.defaults.some(({ code }) => code === `Mouse${button}`)),
    )!;
    const press = (target: Element, button: number) =>
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button }));

    change(binding.id);
    const cancel = root.querySelector<HTMLButtonElement>('[data-cancel]')!;
    press(cancel, 0);
    cancel.click();
    expect(keyboard.capture).toBeUndefined();
    expect(registry.chords(binding.id)[0]).toEqual(binding.defaults[0]);

    change(binding.id);
    press(root.querySelector('header')!, 0);
    expect(registry.chords(binding.id)[0]).toEqual(binding.defaults[0]);
    press(root.querySelector('header')!, free);
    expect(registry.chords(binding.id)[0]).toEqual({ code: `Mouse${free}` });
  });

  it('says a clash beside the row, keeps capturing and names no debug-only context', () => {
    const { first, second } = pair();
    const { registry, keyboard, notice, change } = open();

    change(first.id);
    keyboard.capture?.(second.defaults[0]!);

    expect(registry.chords(first.id)[0]).toEqual(first.defaults[0]);
    expect(keyboard.capture).toBeDefined();
    const words = notice(first.id).toLowerCase().split(contextWordSeparator);
    expect(notice(first.id)).not.toBe('');
    expect([...DEBUG_ONLY_CONTEXTS].filter((context: InputContext) => words.includes(context))).toEqual([]);
  });

  it("words a refusal from the pack, naming actions as the rows do and not by the action's rule", () => {
    const listedAs = (id: string, name: string, code: string) => ({
      ...fixture(id, `Rule of ${name}`, code),
      listing: { group: 'use', name, cap: name } as const,
    });
    const registry = new BindingRegistry([
      listedAs('fixture.first', 'First', 'KeyJ'),
      listedAs('fixture.second', 'Second', 'KeyK'),
    ]);
    const words = { ...text, refusedConflict: 'pack words {action}|{other}', refusedBrowserKey: 'pack words {use}' };
    const { keyboard, notice, change } = open({ registry, words });

    change('fixture.first');
    keyboard.capture?.({ code: 'KeyK' });
    expect(notice('fixture.first')).toBe('pack words First|Second');
  });

  it('says a change that could not be stored, and does not make it', () => {
    const storage: PreferenceStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {
        throw new Error('full');
      },
    };
    const registry = new BindingRegistry([fixture('fixture.action', 'Fixture action', 'KeyJ')], storage);
    const { keyboard, notice, change } = open({ registry });

    change('fixture.action');
    keyboard.capture?.({ code: 'KeyK' });

    expect(registry.chords('fixture.action')).toEqual([{ code: 'KeyJ' }]);
    expect(notice('fixture.action')).not.toBe('');
    expect(notice('fixture.action')).not.toBe(text.saved);
    expect(registry.reset()).toBeDefined();
  });

  it('lets an ordinary action take a debug-only key without naming the debug control', () => {
    const { ordinary, debug } = debugKeyCollision();
    const { registry, keyboard, notice, change } = open();

    change(ordinary.id);
    keyboard.capture?.(debug.defaults[0]!);

    expect(registry.chords(ordinary.id)[0]).toEqual(debug.defaults[0]);
    expect(notice(ordinary.id)).not.toBe('');
    expect(notice(ordinary.id)).not.toContain(debug.description);
  });
});

describe('a capture and another page', () => {
  const two = [fixture('fixture.first', 'First', 'KeyJ'), fixture('fixture.second', 'Second', 'KeyK')];
  /** The page over the browser's store, and another page writing to the same store. */
  const shared = () => {
    dom.localStorage.clear();
    const elsewhere = new BindingRegistry(two, dom.localStorage);
    const page = open({ registry: createKeyboardInput(two).registry });
    const heard = () => dom.dispatchEvent(new dom.StorageEvent('storage', { key: BINDINGS_STORAGE_KEY }));
    const press = (code: string) => dom.dispatchEvent(new dom.KeyboardEvent('keydown', { code }));
    const capturing = () => page.root.querySelector('[data-capture-target]') !== null;
    return { ...page, elsewhere, heard, press, capturing };
  };

  it('ends the capture of an action another page changed, so the next key changes nothing', () => {
    const { registry, keyboard, elsewhere, heard, press, capturing, change } = shared();
    change('fixture.first');
    expect(elsewhere.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    heard();
    expect(capturing()).toBe(false);
    expect(keyboard.capture).toBeUndefined();

    press('KeyM');
    expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyL' }]);
  });

  it('ends the capture when a refused key finds the action changed before the page heard of it', () => {
    const { registry, elsewhere, heard, press, capturing, change, notice } = shared();
    change('fixture.first');
    expect(elsewhere.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    press('KeyK');
    heard();
    expect(capturing()).toBe(false);
    expect(notice('fixture.first')).not.toBe('');

    press('KeyM');
    expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyL' }]);
  });

  it('ends the capture of an action another page reset', () => {
    const { keyboard, elsewhere, heard, capturing, change } = shared();
    expect(elsewhere.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    heard();
    change('fixture.first');
    expect(capturing()).toBe(true);
    expect(elsewhere.reset()).toBeUndefined();
    heard();

    expect(keyboard.capture).toBeUndefined();
  });

  it("keeps a capture through a redraw and another action's change, and drops the old notice", () => {
    const { registry, elsewhere, heard, press, capturing, change, notice } = shared();
    change('fixture.first');
    press('KeyK');
    expect(notice('fixture.first')).not.toBe('');

    registry.setLayout(new Map([['KeyJ', 'y']]));
    expect(capturing()).toBe(true);
    expect(notice('fixture.first')).not.toBe('');
    expect(elsewhere.rebind('fixture.second', [{ code: 'KeyL' }])).toBeUndefined();
    heard();
    expect(capturing()).toBe(true);
    expect(notice('fixture.first')).toBe('');

    press('KeyM');
    expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyM' }]);
    expect(notice('fixture.first')).not.toBe('');
  });
});

describe('stored bindings', () => {
  const two = [fixture('fixture.first', 'First', 'KeyJ'), fixture('fixture.second', 'Second', 'KeyK')];

  it('takes a change and a reset made by another page into a live registry', () => {
    dom.localStorage.clear();
    const live = createKeyboardInput(two).registry;
    const elsewhere = new BindingRegistry(two, dom.localStorage);
    const announced: boolean[] = [];
    live.subscribe((bindingsChanged) => announced.push(bindingsChanged));
    const heard = () => dom.dispatchEvent(new dom.StorageEvent('storage', { key: BINDINGS_STORAGE_KEY }));

    expect(elsewhere.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    heard();
    expect(live.chords('fixture.first')).toEqual([{ code: 'KeyL' }]);
    expect(live.label('fixture.first')).toBe('L');
    // The same keys written again cancel no held input.
    heard();
    expect(elsewhere.reset()).toBeUndefined();
    heard();
    expect(live.chords('fixture.first')).toEqual([{ code: 'KeyJ' }]);
    expect(announced).toEqual([true, false, true]);
  });

  it('adds a change to what another page stored before this one heard of it', () => {
    const storage = memoryStorage();
    const first = new BindingRegistry(two, storage);
    const stale = new BindingRegistry(two, storage);
    expect(first.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    expect(stale.rebind('fixture.second', [{ code: 'KeyM' }])).toBeUndefined();

    for (const registry of [stale, new BindingRegistry(two, storage)]) {
      expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyL' }]);
      expect(registry.chords('fixture.second')).toEqual([{ code: 'KeyM' }]);
    }
  });

  it('changes one alternative and keeps what another page stored for the other', () => {
    const twoKeys = [{ ...fixture('fixture.first', 'First', 'KeyJ'), defaults: [{ code: 'KeyJ' }, { code: 'KeyK' }] }];
    const storage = memoryStorage();
    const stale = new BindingRegistry(twoKeys, storage);
    expect(new BindingRegistry(twoKeys, storage).rebindAlternative('fixture.first', 1, { code: 'KeyL' })).toBe(
      undefined,
    );
    expect(stale.rebindAlternative('fixture.first', 0, { code: 'KeyM' })).toBeUndefined();

    expect(new BindingRegistry(twoKeys, storage).chords('fixture.first')).toEqual([{ code: 'KeyM' }, { code: 'KeyL' }]);
  });

  it('does not bring back what another page reset', () => {
    const storage = memoryStorage();
    expect(new BindingRegistry(two, storage).rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    const stale = new BindingRegistry(two, storage);
    expect(new BindingRegistry(two, storage).reset()).toBeUndefined();
    expect(stale.rebind('fixture.second', [{ code: 'KeyM' }])).toBeUndefined();

    expect(new BindingRegistry(two, storage).chords('fixture.first')).toEqual([{ code: 'KeyJ' }]);
  });

  it('checks a change for clashes against what another page stored', () => {
    const storage = memoryStorage();
    const stale = new BindingRegistry(two, storage);
    expect(new BindingRegistry(two, storage).rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();

    expect(stale.rebind('fixture.second', [{ code: 'KeyL' }])).toBeDefined();
    expect(new BindingRegistry(two, storage).chords('fixture.second')).toEqual([{ code: 'KeyK' }]);
  });

  it('writes nothing over a store it cannot read', () => {
    const storage = memoryStorage();
    const registry = new BindingRegistry(two, storage);
    expect(registry.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    const saved = storage.getItem();
    const readable = storage.getItem;
    storage.getItem = () => {
      throw new Error('denied');
    };

    expect(registry.rebind('fixture.second', [{ code: 'KeyM' }])).toBeDefined();
    expect(registry.reset()).toBeDefined();
    expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyL' }]);
    expect(readable()).toBe(saved);
  });

  it('keeps two actions that traded keys, however the page loads them', () => {
    const storage = memoryStorage();
    const page = new BindingRegistry(two, storage);
    const live = new BindingRegistry(two, storage);
    expect(page.rebind('fixture.first', [{ code: 'KeyL' }])).toBeUndefined();
    expect(page.rebind('fixture.second', [{ code: 'KeyJ' }])).toBeUndefined();
    expect(page.rebind('fixture.first', [{ code: 'KeyK' }])).toBeUndefined();

    live.reload();
    for (const registry of [live, new BindingRegistry(two, storage)]) {
      expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyK' }]);
      expect(registry.chords('fixture.second')).toEqual([{ code: 'KeyJ' }]);
      expect(registry.diagnostics).toEqual([]);
    }
  });

  it('sets aside only the row that clashes, keeping a trade made beside it', () => {
    const rows = [
      ...two,
      fixture('fixture.third', 'Third', 'KeyL'),
      { ...fixture('fixture.tool', 'Tool', 'KeyM'), debug: true },
    ];
    const storage = memoryStorage();
    storage.setItem(
      BINDINGS_STORAGE_KEY,
      JSON.stringify({
        'fixture.first': [{ code: 'KeyK' }],
        'fixture.second': [{ code: 'KeyJ' }],
        'fixture.third': [{ code: 'KeyM' }],
      }),
    );
    const registry = new BindingRegistry(rows, storage);
    registry.setDebugRun();

    expect(registry.chords('fixture.first')).toEqual([{ code: 'KeyK' }]);
    expect(registry.chords('fixture.second')).toEqual([{ code: 'KeyJ' }]);
    expect(registry.chords('fixture.third')).toEqual([{ code: 'KeyL' }]);
  });

  it('drops its warnings about stored keys once a reset has removed them', () => {
    const storage = memoryStorage();
    storage.setItem(BINDINGS_STORAGE_KEY, 'not preferences');
    const registry = new BindingRegistry(two, storage);
    expect(registry.diagnostics).not.toEqual([]);

    expect(registry.reset()).toBeUndefined();
    expect(registry.diagnostics).toEqual([]);
  });

  it('reports an ordinary binding that takes a debug-only key when a debug run loads preferences', () => {
    const { ordinary, debug } = debugKeyCollision();
    const storage = memoryStorage();
    const chords = [debug.defaults[0]!, ...ordinary.defaults.slice(1)];
    expect(new BindingRegistry(INPUT_BINDINGS, storage).rebind(ordinary.id, chords, false)).toBeUndefined();

    const debugRun = new BindingRegistry(INPUT_BINDINGS, storage);
    debugRun.setDebugRun();

    expect(debugRun.chords(ordinary.id)).toEqual(ordinary.defaults);
    const clashing = debugRun.diagnostics.flatMap((refusal) =>
      refusal.why === 'conflict' ? [refusal.action, refusal.other] : [],
    );
    expect(clashing).toEqual(expect.arrayContaining([ordinary.id, debug.id]));
  });

  it('keeps a set-aside ordinary binding through an unrelated debug-run rebind, and clears it on reset', () => {
    const { ordinary, debug } = debugKeyCollision();
    const storage = memoryStorage();
    const chords = [debug.defaults[0]!, ...ordinary.defaults.slice(1)];
    expect(new BindingRegistry(INPUT_BINDINGS, storage).rebind(ordinary.id, chords, false)).toBeUndefined();
    const debugRun = new BindingRegistry(INPUT_BINDINGS, storage);
    debugRun.setDebugRun();
    const unrelated = INPUT_BINDINGS.find((binding) => binding.id !== ordinary.id && binding.defaults[0])!;
    expect(debugRun.rebind(unrelated.id, debugRun.chords(unrelated.id))).toBeUndefined();

    expect(new BindingRegistry(INPUT_BINDINGS, storage).chords(ordinary.id)).toEqual(chords);

    expect(debugRun.reset()).toBeUndefined();
    expect(new BindingRegistry(INPUT_BINDINGS, storage).chords(ordinary.id)).toEqual(ordinary.defaults);
  });
});
