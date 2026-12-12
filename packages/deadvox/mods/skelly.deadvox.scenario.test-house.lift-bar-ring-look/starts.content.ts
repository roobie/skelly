import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The fixture's recipes include boarding up a door, so the door's ring holds Board up beside the bar lift.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'liftbarringlook',
        site: 'testHouseLiftBarRingLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'door_bar', item: 'door_bar', destination: { kind: 'hand', role: 'dominant' } },
        ],
      }),
    ),
  ],
};
