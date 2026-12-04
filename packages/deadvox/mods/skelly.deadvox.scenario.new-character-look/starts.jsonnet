local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// Three severed arteries bleed the character out within about a quarter of a minute, and the reentry carries the same
// wounds so the second character dies too.
local wounds = [
  { region: 'leftArm', bleeding: 'arterial' },
  { region: 'rightArm', bleeding: 'arterial' },
  { region: 'leftLeg', bleeding: 'arterial' },
];
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'newcharacterlook',
    site: 'testHouseNewCharacter',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    wounds: wounds,
    // The small radius keeps the moved spawn in view of the blocked one.
    reentry+: { wounds: wounds, blockedSpawnRadiusMetres: 5 },
  }],
}
