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
    const memo = new RegistryReadMemo();
    const rows = (registry: Registry) => JSON.stringify(registry.loot.get('fixture_desk'));
    const run = (row: unknown) => {
      const registry = registryWith([['fixture_desk', row]]);
      return memo.run(registry, 'id', rows);
    };
    const first = run({ rolls: [1, 2], tags: new Set(['a']), weights: new Map([['a', 1]]) });
    expect(run({ rolls: [1, 2], tags: new Set(['a']), weights: new Map([['a', 1]]) })).toBe(first);
    for (const changed of [
      { rolls: [1, 3] },
      { rolls: [2, 1] },
      { rolls: [1, 3], name: 'fixture' },
      { name: 'fixture', rolls: [1, 3] },
    ]) {
      expect(run(changed)).toBe(JSON.stringify(changed));
    }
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
