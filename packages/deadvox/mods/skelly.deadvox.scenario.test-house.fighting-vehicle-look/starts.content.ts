import { day, fixture } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'fightingvehiclelook',
      site: 'testHouseFightingVehicleLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    }),
  ],
};
