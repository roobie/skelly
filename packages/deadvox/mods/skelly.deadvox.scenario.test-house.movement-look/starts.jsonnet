local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local vest = std.filter(function(row) row.id == 'utility_vest', (import 'packages/mods/skelly.wearables/wearables-items.jsonnet').items)[0];
{
  items: [vest + {
    id: 'movement_timing_vest', name: 'Movement vest',
    modifiers: [
      { effect: 'movement.speed', multiply: 1.4, while: 'worn' },
      { effect: 'movement.jumpSpeed', multiply: 1.3, while: 'worn' },
    ],
  }],
  starts: [kit.fixture + {
    id: 'movementlook', site: 'testHouseMovementLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [{ id: 'movement_vest', item: 'movement_timing_vest', condition: 1, destination: { kind: 'worn' } }],
  }],
}
