import { describe, expect, it } from 'vitest';
import { type SaveVersionComponents, versionDifferences } from '../src/core/saveFormat.ts';

const identity: SaveVersionComponents = {
  simulationHash: 'a'.repeat(64),
  schemaVersion: 1,
  generators: { fixture: 'one' },
  contentPacks: [{ id: 'fixture.mod', version: '1', canonicalHash: 'b'.repeat(64) }],
};

describe('save compatibility components', () => {
  it('accepts equal identities regardless of object key insertion order', () => {
    expect(versionDifferences(identity, structuredClone(identity))).toEqual([]);
    expect(
      versionDifferences(
        { ...identity, generators: { first: '1', second: '2' } },
        {
          ...identity,
          generators: { second: '2', first: '1' },
        },
      ),
    ).toEqual([]);
  });

  it.each([
    [{ ...identity, contentPacks: [] }, [{ kind: 'missing-mod', id: 'fixture.mod' }]],
    [
      { ...identity, contentPacks: [{ ...identity.contentPacks[0]!, version: '2' }] },
      [{ kind: 'different-mod', id: 'fixture.mod' }],
    ],
    [
      {
        ...identity,
        contentPacks: [...identity.contentPacks, { id: 'fixture.extra', version: '1', canonicalHash: 'c'.repeat(64) }],
      },
      [{ kind: 'additional-mod', id: 'fixture.extra' }],
    ],
    [{ ...identity, simulationHash: 'c'.repeat(64) }, [{ kind: 'simulation' }]],
    [{ ...identity, schemaVersion: 2 }, [{ kind: 'schema' }]],
    [{ ...identity, generators: { fixture: 'two' } }, [{ kind: 'generator', name: 'fixture' }]],
    [{ ...identity, generators: {} }, [{ kind: 'generator', name: 'fixture' }]],
  ] as const)('reports typed differences for %j', (running, differences) => {
    expect(versionDifferences(identity, running as SaveVersionComponents)).toEqual(differences);
  });
});
