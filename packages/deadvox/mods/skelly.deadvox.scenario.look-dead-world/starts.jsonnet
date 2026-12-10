local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'look_dead_world',
    site: 'testHouse',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    wounds: [
      { region: 'leftArm', bleeding: 'arterial' },
      { region: 'rightArm', bleeding: 'arterial' },
      { region: 'leftLeg', bleeding: 'arterial' },
    ],
  }],
}
