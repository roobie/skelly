import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

// One repair reaches the ceiling from this damage band, so the crack check needs no repeated work
// (`packages/deadvox/DESIGN.md`, "Damaged terrain cracks").
export default {
  starts: [
    fixture({
      id: 'cellrepairlook',
      site: 'testHouseCellRepairLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      blockDamage: [{ cell: [-22, 45, 28], damage: 240 }],
      kit: [
        ...fixtureBase.kit,
        { id: 'repair_kit', item: 'repair_kit', destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 } },
        { id: 'scrap_1', item: 'scrap_steel', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
        { id: 'scrap_2', item: 'scrap_steel', destination: { kind: 'pocket', parent: 'jeans', pocket: 1 } },
      ],
      recipes: [...fixtureBase.recipes, 'repair_brick', 'repair_planks'],
    }),
  ],
} as const;
