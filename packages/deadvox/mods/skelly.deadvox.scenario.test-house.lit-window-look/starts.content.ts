import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Midnight isolates the lamp stimulus. It starts unlit because fitting a cover is timed work:
// a bare lit lamp would draw the shambler before the tester could compare covers.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'litwindowlook',
        site: 'testHouseLitWindowLook',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'hammer', item: 'hammer', destination: { kind: 'hand', role: 'dominant' } },
          { id: 'roomlamp', item: 'oil_lamp', destination: { kind: 'pile', pos: [-17, 44, 36] } },
          { id: 'saw', item: 'hand_saw', destination: { kind: 'pile', pos: [-18, 42, 37] } },
          { id: 'planks', item: 'wooden_plank', count: 4, destination: { kind: 'pile', pos: [-17, 42, 37] } },
          { id: 'planks_spare', item: 'wooden_plank', count: 4, destination: { kind: 'pile', pos: [-16, 42, 37] } },
          { id: 'nails', item: 'nails', count: 40, destination: { kind: 'pile', pos: [-18, 42, 37] } },
          { id: 'sheet', item: 'sheet_steel', destination: { kind: 'pile', pos: [-18, 42, 37] } },
          { id: 'rags', item: 'rag', count: 6, destination: { kind: 'pile', pos: [-18, 42, 37] } },
          { id: 'cord', item: 'nylon_cord', destination: { kind: 'pile', pos: [-18, 42, 37] } },
        ],
      }),
    ),
  ],
};
