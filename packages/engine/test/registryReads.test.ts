import { describe, expect, it } from 'vitest';
import type { Registry } from '../src/core/content.ts';
import { RegistryReadMemo } from '../src/core/registryReads.ts';

// The memo reads a registry only through the fields a computation touches, so a registry of one field serves.
const registryWith = (loot: [string, unknown][]) => ({ loot: new Map(loot) }) as unknown as Registry;

describe('registry read memo', () => {
  it('reuses a lookup for existence across a changed entry, and walks again when the entry appears', () => {
    const memo = new RegistryReadMemo<boolean>();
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
});
