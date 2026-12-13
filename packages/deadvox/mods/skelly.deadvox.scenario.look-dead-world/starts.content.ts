import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'look_dead_world',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        wounds: [
          { region: 'leftArm', bleeding: 'arterial' },
          { region: 'rightArm', bleeding: 'arterial' },
          { region: 'leftLeg', bleeding: 'arterial' },
        ],
      }),
    ),
  ],
};
