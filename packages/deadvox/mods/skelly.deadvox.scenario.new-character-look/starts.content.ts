import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Three severed arteries bleed the character out within about a quarter of a minute, and the reentry carries the same
// wounds so the second character dies too.
const wounds = [
  { region: 'leftArm', bleeding: 'arterial' },
  { region: 'rightArm', bleeding: 'arterial' },
  { region: 'leftLeg', bleeding: 'arterial' },
];
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'newcharacterlook',
        site: 'testHouseNewCharacter',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        wounds,
        // The small radius keeps the moved spawn in view of the blocked one.
        reentry: { ...fixtureBase.reentry, wounds, blockedSpawnRadiusMetres: 5 },
      }),
    ),
  ],
};
