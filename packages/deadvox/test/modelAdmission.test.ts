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
  const rows = usedModels(released, [
    {
      items: [item],
      mapStyles: [{ model: 'fixture_unused' }],
      mapPieces: [{ model: 'fixture_unused' }],
      mapAssemblies: [{ model: 'fixture_unused' }],
      mapSites: [{ model: 'fixture_unused' }],
      mapPools: [{ model: 'fixture_unused' }],
    },
  ]);
  expect(rows.some(({ id }) => id === 'fixture_used')).toBe(true);
  expect(rows.some(({ id }) => id === 'fixture_unused')).toBe(false);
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
