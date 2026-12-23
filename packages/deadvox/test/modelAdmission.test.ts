import { buildRegistry } from '@skelly/engine/content';
import { expect, it } from 'vitest';
import { itemPack } from '../../../tools/content/lib/item-policy.ts';
import { usedModels } from '../../../tools/content/lib/used-models.ts';

const row = (id: string) => ({ id, file: `assets/models/${id}.glb` });
const released = [row('fixture_used'), row('fixture_unused')];
const item = { id: 'fixture_item', name: 'Fixture', category: 'misc', weight: 1, size: [1, 1], model: 'fixture_used' };
const missingItem = { ...item, model: 'fixture_missing' };

const consumers = [
  { items: [item] },
  { graphics: [{ gore: { chunks: { models: ['fixture_used'] } } }] },
  { figures: [{ body: { model: 'fixture_used' } }] },
  { powerDevices: [{ model: 'fixture_used' }] },
  { items: [{ figureModels: [{ model: 'fixture_other', overTorso: { jacket: 'fixture_used' } }] }] },
  { items: [{ wearable: { viewModel: { model: 'fixture_used' } } }] },
];

it('skips layout collections while admitting named item models', () => {
  // Layout places content by id, and a collection can cost more to walk than the rest of the pack.
  const unwalked = (name: string) => [
    {
      get model(): string {
        throw new Error(`${name} must not be walked`);
      },
    },
  ];
  const rows = usedModels(released, [
    {
      items: [item],
      mapStyles: unwalked('mapStyles'),
      mapPieces: unwalked('mapPieces'),
      mapAssemblies: unwalked('mapAssemblies'),
      mapSites: unwalked('mapSites'),
      mapPools: unwalked('mapPools'),
    },
  ]);
  expect(rows.map(({ id }) => id)).toEqual(['fixture_used']);
});

it('admits models from every consumer document in one call, each once', () => {
  const rows = usedModels(released, [
    { items: [item] },
    { figures: [{ body: { model: 'fixture_unused' } }] },
    { items: [item] },
  ]);
  expect(rows.map(({ id }) => id)).toEqual(['fixture_used', 'fixture_unused']);
});

it('does not walk object-valued entries of a models section for model references', () => {
  const rows = usedModels(released, [{ models: [{ id: 'fixture_other', model: 'fixture_unused' }, 'fixture_used'] }]);
  expect(rows.map(({ id }) => id)).toEqual(['fixture_used']);
});

it('admits named released rows from each model consumer without admitting unnamed catalogue rows', () => {
  for (const consumer of consumers) {
    const rows = usedModels(released, [consumer]);
    expect(rows.some(({ id }) => id === 'fixture_used')).toBe(true);
    expect(rows.some(({ id }) => id === 'fixture_unused')).toBe(false);
  }
  const content = itemPack({ items: [item], models: usedModels(released, [{ items: [item] }]) });
  const { registry, issues } = buildRegistry([{ source: 'fixture', data: content }]);
  expect(issues).toEqual([]);
  expect(registry.models.has('fixture_used')).toBe(true);
  expect(registry.models.has('fixture_unused')).toBe(false);
});

it('keeps a named missing release row as a validation error rather than dropping its consumer', () => {
  const content = itemPack({ items: [missingItem], models: usedModels(released, [{ items: [missingItem] }]) });
  const { issues } = buildRegistry([{ source: 'fixture', data: content }]);
  expect(issues).toEqual([
    expect.objectContaining({ source: 'fixture', path: 'items[0].model', message: 'no model "fixture_missing"' }),
  ]);
});
