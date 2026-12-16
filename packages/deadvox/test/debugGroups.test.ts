import { BindingRegistry } from '@skelly/engine/input';
import { describe, expect, it } from 'vitest';
import {
  actionsByGroup,
  DEBUG_GROUPS,
  type GroupId,
  readClosedGroups,
  writeClosedGroups,
} from '../src/debug/groups.ts';
import { createDebugActions, dispatchDebugAction } from '../src/debug/index.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';

const storage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
};
const broken = {
  getItem(): never {
    throw new Error('storage disabled');
  },
  setItem(): never {
    throw new Error('storage disabled');
  },
};
const fixture = () => {
  const toggle = { enabled: () => false, toggle: () => undefined };
  let count = 3;
  const calls: { type: string; count: number }[] = [];
  const types = [
    { id: 'fixture_actor', name: 'Fixture actor' },
    { id: 'fixture_other', name: 'Fixture other' },
  ];
  const actions = createDebugActions({
    hooks: {
      keyboard: { registry: new BindingRegistry(INPUT_BINDINGS) },
      reviewMap: { isOpen: () => false, toggle: () => undefined },
      spectatorCamera: toggle,
      thirdPerson: toggle,
      perceptionLabels: toggle,
    },
    impactLaser: toggle,
    interactionRay: toggle,
    shadowRedraws: toggle,
    actorTypes: types,
    playPerf: { toggle: () => undefined, state: 'off' },
    driveSpike: {},
    shamblerCount: () => count,
    spawnShambler: (amount: number) => calls.push({ type: 'fixture_base', count: amount }),
    spawnActor: (type: string, amount: number) => calls.push({ type, count: amount }),
  } as unknown as Parameters<typeof createDebugActions>[0]);
  return {
    actions,
    calls,
    types,
    setCount: (value: number) => {
      count = value;
    },
  };
};

describe('debug group state', () => {
  it('distinguishes default-closed readouts from a remembered all-open choice', () => {
    const store = storage();
    expect(readClosedGroups(store).has('live-readouts')).toBe(true);
    writeClosedGroups(new Set(), store);
    expect(readClosedGroups(store)).toEqual(new Set());
  });
  it('remembers parents and children independently in panel order', () => {
    const store = storage();
    const closed = new Set<GroupId>(['post', 'rendering', 'live-readouts']);
    writeClosedGroups(closed, store);
    expect(readClosedGroups(store)).toEqual(closed);
    expect(JSON.parse([...store.values.values()][0]!)).toEqual(
      DEBUG_GROUPS.filter((def) => closed.has(def.id)).map((def) => def.id),
    );
  });
  it('uses defaults for unreadable storage and ignores unknown saved ids without migration', () => {
    const expected = readClosedGroups(storage());
    expect(readClosedGroups(broken)).toEqual(expected);
    expect(() => writeClosedGroups(new Set(['look']), broken)).not.toThrow();
    for (const text of ['', 'nonsense', '{"look":true}', '"look"']) {
      const store = storage();
      store.setItem('skelly.debug-groups-closed', text);
      expect(readClosedGroups(store)).toEqual(expected);
    }
    const store = storage();
    store.setItem('skelly.debug-groups-closed', '["gone","tools","look"]');
    expect(readClosedGroups(store)).toEqual(new Set(['look']));
  });
});

describe('debug group ownership', () => {
  it('makes every action group known and every group reachable from a root without cycles', () => {
    const { actions } = fixture();
    const definitions = new Map(DEBUG_GROUPS.map((def) => [def.id, def]));
    expect(definitions.size).toBe(DEBUG_GROUPS.length);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) {
      expect(definitions.has(action.group)).toBe(true);
    }
    for (const def of DEBUG_GROUPS) {
      const seen = new Set<GroupId>();
      let current = def;
      while (current.parent) {
        expect(seen.has(current.id)).toBe(false);
        seen.add(current.id);
        expect(definitions.has(current.parent)).toBe(true);
        current = definitions.get(current.parent)!;
      }
    }
  });
  it('shows no empty branch and includes extra-only groups and their parents', () => {
    const extras = new Set<GroupId>(['weathering']);
    const { actions } = fixture();
    const grouped = actionsByGroup(actions, extras);
    const seen: typeof actions = [];
    const visit = (groups: typeof grouped) => {
      for (const group of groups) {
        expect(group.actions.length > 0 || group.children.length > 0 || extras.has(group.def.id)).toBe(true);
        seen.push(...group.actions);
        visit(group.children);
      }
    };
    expect(grouped.length).toBeGreaterThan(0);
    visit(grouped);
    expect(new Set(seen)).toEqual(new Set(actions));
    expect(actionsByGroup([])).toEqual([]);
    const extraOnly = actionsByGroup([], extras);
    expect(extraOnly.some((group) => group.children.some((child) => child.def.id === 'weathering'))).toBe(true);
  });
  it('omits a render-free branch without eligible actions or extras but retains an extra-only child', () => {
    const { actions } = fixture();
    const withoutExtras = actionsByGroup(actions, new Set(), false);
    expect(withoutExtras.some((group) => group.def.id === 'rendering')).toBe(false);
    expect(withoutExtras.some((group) => group.def.id === 'player')).toBe(true);
    const withWeathering = actionsByGroup(actions, new Set(['weathering']), false);
    const rendering = withWeathering.find((group) => group.def.id === 'rendering');
    expect(rendering).toBeDefined();
    expect(rendering!.children.some((group) => group.def.id === 'weathering')).toBe(true);
    expect(rendering!.children.every((group) => !group.def.requiresRendering)).toBe(true);
  });
  it('reads the shared current count through every actor spawn action on each invocation', () => {
    const { actions, calls, types, setCount } = fixture();
    const rows = ['debug.spawn-actors', ...types.map((type) => `debug.spawn-actor.${type.id}`)];
    for (const count of [3, 5]) {
      setCount(count);
      calls.length = 0;
      for (const id of rows) {
        expect(dispatchDebugAction(actions, id)).toBe(true);
      }
      expect(calls).toEqual([{ type: 'fixture_base', count }, ...types.map((type) => ({ type: type.id, count }))]);
    }
  });
});
