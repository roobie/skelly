local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'rampslook',
    site: 'rampsLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    // Less ground to mesh and stream, so the features load quickly.
    viewRadiusM: 64,
    // Slopes are off in other starts until their triangle cost is measured; this start is where they are looked at.
    ramps: true,
    kit+: [
      // A heavy blow digs soil, so a dug hole shows beside the natural ones; the grenades blast craters into slopes.
      { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'frag_grenade', item: 'frag_grenade', count: 4, destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 } },
    ],
  }],
}
