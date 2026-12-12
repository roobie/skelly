import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'furniturebatchlook',
        site: 'testHouseFurnitureBatchLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'door_bar', item: 'door_bar', destination: { kind: 'hand', role: 'dominant' } },
        ],
      }),
    ),
  ],
};
