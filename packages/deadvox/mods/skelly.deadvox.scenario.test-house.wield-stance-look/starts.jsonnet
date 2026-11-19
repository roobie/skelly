local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// A one-handed weapon with the off hand free, so holding the right mouse button shows the doll's guard clip on the
// figure's upper body, off arm included. The bat fixture (`skelly.deadvox.scenario.with-magic.melee-look`) shows the
// two-handed guard.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'wieldstancelook',
    site: 'testHouse',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'crowbar', item: 'crowbar', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
    ],
  }],
}
