local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The fixture's recipes include boarding up a door, so the door's ring holds Board up beside the bar lift.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'liftbarringlook',
    site: 'testHouseLiftBarRingLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit: kit.fixture.kit + [
      { id: 'door_bar', item: 'door_bar', destination: { kind: 'hand', role: 'dominant' } },
    ],
  }],
}
