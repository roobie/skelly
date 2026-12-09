local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local magazine = (import 'packages/skelly-assets/built/skelly.firearms/gungen/magazine_stanag_30.model.json').gun;
// Noon beside the holding pen's rail with a rifle in hand, a full magazine fitted and rounds pocketed for refills, so
// the check is a shot over the rail.
{
  starts: [kit.fixture + {
    id: 'holdoutholdingpenlook',
    site: 'holdoutHoldingPenLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'rifle', item: 'rifle_assault', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      {
        id: 'magazine', item: 'magazine_stanag_30', cartridges: std.repeat(['cartridge_5_d_56x45'], magazine.capacity),
        destination: { kind: 'slot', parent: 'rifle', slot: 'magazine' },
      },
      { id: 'rounds', item: 'cartridge_5_d_56x45', count: 60, destination: { kind: 'pocket', parent: 'jeans', pocket: 1 } },
    ],
  }],
}
