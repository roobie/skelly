local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local start = (import '../skelly.deadvox.scenario.test-house.stance-look/starts.jsonnet').starts[0];
local hoodie = std.filter(function(row) row.id == 'hoodie', (import 'packages/mods/skelly.wearables/wearables-items.jsonnet').items)[0];
{
  items: [hoodie + {
    id: 'stance_timing_hoodie', name: 'Timing hoodie',
    modifiers: [{ effect: 'movement.stanceChangeSimSeconds', multiply: 0.05, while: 'worn' }],
  }],
  starts: [start + kit.notSiteDefault + {
    id: 'stancefastlook',
    kit: [row + (if row.id == 'hoodie' then { item: 'stance_timing_hoodie' } else {}) for row in start.kit],
  }],
}
