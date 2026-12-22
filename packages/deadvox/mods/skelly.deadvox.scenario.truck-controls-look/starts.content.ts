import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'truckcontrolslook',
        site: 'vehicleYardLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      }),
    ),
  ],
};
