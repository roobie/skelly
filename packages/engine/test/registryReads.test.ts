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
});
