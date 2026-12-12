import type { StartKitEntry } from '../../../../tools/content/lib/reentry.ts';
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

const stocks = [
  { id: 'start', pos: [-13, 43, 1] },
  { id: 'north_bank', pos: [-25, 43, 15] },
  { id: 'south_bank', pos: [-25, 43, 23] },
  { id: 'steel', pos: [-2, 42, 66] },
] as const;

const supplies = stocks.flatMap<StartKitEntry>(({ id, pos }) => {
  const parent = `beam_stock_${id}`;
  const destination = { kind: 'pocket', parent, pocket: 0 } as const;
  return [
    { id: parent, item: 'bag_of_holding', destination: { kind: 'pile', pos } },
    { id: `beam_planks_${id}`, item: 'wooden_plank', count: 64, destination },
    { id: `beam_nails_${id}`, item: 'nails', count: 128, destination },
    { id: `beam_hammer_${id}`, item: 'hammer', destination },
    { id: `beam_saw_${id}`, item: 'hand_saw', destination },
  ];
});

export default {
  starts: [
    fixture({
      id: 'beamlook',
      site: 'testHouseBeamLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      supportLoss: [[3, 47, 29]],
      kit: [...fixtureBase.kit, ...supplies],
    }),
  ],
};
