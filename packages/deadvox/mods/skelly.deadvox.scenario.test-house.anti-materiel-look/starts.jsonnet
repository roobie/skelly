local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The anti-materiel rifle by eye: held, with the fixed 4x prism on its receiver rail, to sight through and to
// see slung once stowed. The prism takes the place of the peep rear sight, which no certified fit keeps beside it.
// The gun is not yet loaded or fired, so it comes without a magazine.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'antimateriellook',
    site: 'testHouseAmalgam',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      {
        id: 'rifle', item: 'rifle_anti_materiel', condition: 1, destination: { kind: 'hand', role: 'dominant' },
        emptySlots: ['receiver.rail.1'],
      },
      { id: 'prism', item: 'optic_fixed_prism_4x', condition: 1, destination: { kind: 'slot', parent: 'rifle', slot: 'receiver.rail.6' } },
    ],
  }],
}
