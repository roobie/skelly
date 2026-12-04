local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local magazine = (import 'packages/skelly-assets/built/skelly.firearms/gungen/magazine_stanag_30.model.json').gun;
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'playerbodylook',
    site: 'testHouse',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [
      { id: 'rifle', item: 'rifle_assault', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      {
        id: 'magazine', item: 'magazine_stanag_30', cartridges: std.repeat(['cartridge_5_d_56x45'], magazine.capacity),
        destination: { kind: 'slot', parent: 'rifle', slot: 'magazine' },
      },
      { id: 'backpack', item: 'hiking_backpack', condition: 1, destination: { kind: 'worn' } },
      // The fitted gear: helmet, goggles and torso armour worn; the cap and the headlamp share the helmet's head slot,
      // so they ride in the backpack to swap in.
      { id: 'helmet', item: 'riot_helmet', condition: 1, destination: { kind: 'worn' } },
      { id: 'goggles', item: 'night_vision_goggles', condition: 1, destination: { kind: 'worn' } },
      { id: 'vest', item: 'stab_vest', condition: 1, destination: { kind: 'worn' } },
      { id: 'cap', item: 'baseball_cap', condition: 1, destination: { kind: 'pocket', parent: 'backpack', pocket: 0 } },
      { id: 'headlamp', item: 'headlamp', condition: 1, destination: { kind: 'pocket', parent: 'backpack', pocket: 0 } },
    ],
  }],
}
