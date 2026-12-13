import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The wreck look's start: on the fixture street at noon, every skill at its top, no gear to check but eyes.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'gauntletwrecklook',
        site: 'gauntletStreetWrecks',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      }),
    ),
  ],
};
