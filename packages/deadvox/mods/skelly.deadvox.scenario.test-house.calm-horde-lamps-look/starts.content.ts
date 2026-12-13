import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'calmhordelampslook',
        site: 'testHouseCalmHordeLampsLook',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'near_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-41, 42, 64] } },
          { id: 'far_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-51, 42, 64] } },
          { id: 'fenced_lamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: [-56, 42, 55] } },
        ],
      }),
    ),
  ],
};
