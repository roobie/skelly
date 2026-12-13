import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Both lamps start lit on their plinths; the curtain starts closed, so the group sees only the one behind the gap.
// Piles are in blocks. The spare lamp lies at the player's feet.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'calmhorderelitlook',
        site: 'testHouseCalmHordeRelitLook',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'gap_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-14, 44, 54] } },
          { id: 'curtain_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-14, 44, 64] } },
          { id: 'spare_lamp', item: 'oil_lamp', destination: { kind: 'pile', pos: [-12, 42, 59] } },
        ],
      }),
    ),
  ],
};
