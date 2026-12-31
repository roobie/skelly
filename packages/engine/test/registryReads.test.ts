import { describe, expect, it } from 'vitest';
import type { Registry } from '../src/core/content.ts';
import { RegistryReadMemo } from '../src/core/registryReads.ts';

// The memo reads a registry only through the fields a computation touches, so a registry of one field serves.
const registryWith = (loot: [string, unknown][]) => ({ loot: new Map(loot) }) as unknown as Registry;

describe('registry read memo', () => {
  it('reuses a lookup for existence across a changed entry, and walks again when the entry appears', () => {
    const memo = new RegistryReadMemo();
    let walks = 0;
    const hasDesk = (registry: Registry) => {
      walks += 1;
      return registry.loot.has('fixture_desk');
    };
    expect(memo.run(registryWith([]), 'id', hasDesk)).toBe(false);
    expect(memo.run(registryWith([['fixture_other', { entries: [] }]]), 'id', hasDesk)).toBe(false);
    expect(walks).toBe(1);
    expect(memo.run(registryWith([['fixture_desk', { entries: [] }]]), 'id', hasDesk)).toBe(true);
    expect(memo.run(registryWith([['fixture_desk', { entries: [{ item: 'fixture_lamp' }] }]]), 'id', hasDesk)).toBe(
      true,
    );
    expect(walks).toBe(2);
  });

  it('reuses a read entry that holds equal data, and walks again when anything in it or its order differs', () => {
    interface Row {
      rolls?: number[];
      tags?: string[];
      weights?: [string, number][];
    }
    const equalWeights: [string, number][] = [
      ['a', 1],
      ['b', 2],
    ];
    const row = ({ rolls = [1, 2], tags = ['a', 'b'], weights = equalWeights }: Row = {}) => ({
      rolls,
      tags: new Set(tags),
      weights: new Map(weights),
    });
    const walksOver = (...rows: object[]) => {
      const memo = new RegistryReadMemo();
      let walks = 0;
      for (const held of rows) {
        memo.run(registryWith([['fixture_desk', held]]), 'id', (registry) => {
          walks += 1;
          return registry.loot.get('fixture_desk') !== undefined;
        });
      }
      return walks;
    };
    expect(walksOver(row(), row())).toBe(1);
    const same = row();
    for (const changed of [
      row({ rolls: [1, 3] }),
      row({ rolls: [2, 1] }),
      row({ tags: ['a', 'c'] }),
      row({ tags: ['b', 'a'] }),
      row({ weights: [equalWeights[0]!, ['b', 3]] }),
      row({ weights: equalWeights.toReversed() }),
      { tags: same.tags, weights: same.weights, rolls: same.rolls },
      { ...same, name: 'fixture' },
    ]) {
      expect(walksOver(row(), changed), JSON.stringify(changed)).toBe(2);
    }
  });

  it('retains a baseline entry across an intervening differing registry', () => {
    const memo = new RegistryReadMemo();
    let walks = 0;
    const read = (registry: Registry) => {
      walks += 1;
      return registry.loot.get('fixture_desk');
    };
    const baseline = registryWith([['fixture_desk', { entries: [{ item: 'fixture_a' }] }]]);
    const override = registryWith([['fixture_desk', { entries: [{ item: 'fixture_b' }] }]]);
    expect(memo.run(baseline, 'id', read)).toEqual({ entries: [{ item: 'fixture_a' }] });
    expect(memo.run(override, 'id', read)).toEqual({ entries: [{ item: 'fixture_b' }] });
    expect(memo.run(baseline, 'id', read)).toEqual({ entries: [{ item: 'fixture_a' }] });
    expect(walks).toBe(2);
  });

  it('never reuses a computation that read something other than data', () => {
    const memo = new RegistryReadMemo();
    let walks = 0;
    const read = (registry: Registry) => {
      walks += 1;
      return registry.loot.get('fixture_desk') !== undefined;
    };
    class Held {
      readonly id = 'fixture';
    }
    for (const row of [{ make: () => 1 }, new Held()]) {
      walks = 0;
      const registry = registryWith([['fixture_desk', row]]);
      memo.run(registry, 'id', read);
      memo.run(registry, 'id', read);
      expect(walks).toBe(2);
    }
  });

  it('replays a whole-map read from a hitting child so an added row invalidates the outer entry', () => {
    const memo = new RegistryReadMemo();
    let outerWalks = 0;
    const child = (registry: Registry) => [...registry.loot.keys()];
    const outer = (registry: Registry) => {
      outerWalks += 1;
      return memo.run(registry, 'child', child).length;
    };

    const base = registryWith([['fixture_a', { n: 1 }]]);
    // Prime the child first so the outer call hits the child entry on its own miss.
    expect(memo.run(base, 'child', child)).toEqual(['fixture_a']);
    expect(memo.run(base, 'outer', outer)).toBe(1);
    expect(outerWalks).toBe(1);

    const added = registryWith([
      ['fixture_a', { n: 1 }],
      ['fixture_b', { n: 2 }],
    ]);
    expect(memo.run(added, 'outer', outer)).toBe(2);
    expect(outerWalks).toBe(2);
  });

  it('lets a replayed get outrank a presence read in both orders', () => {
    for (const order of ['has-then-get', 'get-then-has'] as const) {
      const memo = new RegistryReadMemo();
      let outerWalks = 0;
      const hasChild = (registry: Registry) => registry.loot.has('fixture_desk');
      const getChild = (registry: Registry) => (registry.loot.get('fixture_desk') as { v: number } | undefined)?.v;
      const outer = (registry: Registry) => {
        outerWalks += 1;
        if (order === 'has-then-get') {
          const present = memo.run(registry, 'has', hasChild);
          const value = memo.run(registry, 'get', getChild);
          return `${present}:${value}`;
        }
        const value = memo.run(registry, 'get', getChild);
        const present = memo.run(registry, 'has', hasChild);
        return `${present}:${value}`;
      };

      const v1 = registryWith([['fixture_desk', { v: 1 }]]);
      // Prime both children so outer takes replayed hits in both orders.
      memo.run(v1, 'has', hasChild);
      memo.run(v1, 'get', getChild);
      expect(memo.run(v1, 'outer', outer)).toBe('true:1');
      expect(outerWalks).toBe(1);

      const v2 = registryWith([['fixture_desk', { v: 2 }]]);
      expect(memo.run(v2, 'outer', outer)).toBe('true:2');
      expect(outerWalks).toBe(2);
    }
  });

  it('propagates innermost reads across three levels in every mixed hit/miss order', () => {
    const innerKey = 'fixture_inner';
    const cases = [
      'all-miss',
      'outer-miss-middle-hit',
      'outer-miss-middle-miss-inner-hit',
      'prime-inner-then-middle-then-outer',
    ] as const;

    for (const mode of cases) {
      const memo = new RegistryReadMemo();
      let outerWalks = 0;
      const inner = (registry: Registry) => (registry.loot.get(innerKey) as { v: number } | undefined)?.v ?? -1;
      const middle = (registry: Registry) => memo.run(registry, 'inner', inner) * 10;
      const outer = (registry: Registry) => {
        outerWalks += 1;
        return memo.run(registry, 'middle', middle) + 1;
      };

      const v1 = registryWith([[innerKey, { v: 3 }]]);
      if (mode === 'outer-miss-middle-hit') {
        memo.run(v1, 'middle', middle);
      } else if (mode === 'outer-miss-middle-miss-inner-hit') {
        memo.run(v1, 'inner', inner);
      } else if (mode === 'prime-inner-then-middle-then-outer') {
        memo.run(v1, 'inner', inner);
        memo.run(v1, 'middle', middle);
      }

      expect(memo.run(v1, 'outer', outer), mode).toBe(31);
      expect(outerWalks, mode).toBe(1);
      // Same data hits outer cleanly.
      expect(memo.run(registryWith([[innerKey, { v: 3 }]]), 'outer', outer), mode).toBe(31);
      expect(outerWalks, mode).toBe(1);

      // Changing the row read only by inner must invalidate outer.
      const v2 = registryWith([[innerKey, { v: 7 }]]);
      expect(memo.run(v2, 'outer', outer), mode).toBe(71);
      expect(outerWalks, mode).toBe(2);
    }
  });
});
