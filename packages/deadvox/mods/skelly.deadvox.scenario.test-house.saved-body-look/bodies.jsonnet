local shambler = [actor for actor in (import '../skelly.deadvox.actors/enemies.jsonnet').actors if actor.id == 'shambler'][0];
local inventory = (import 'packages/mods/skelly.inventory/inventory.jsonnet').inventory[0];
local passive = import 'tools/jsonnet/lib/passive-actor.libsonnet';
{
  actors: [passive.of(shambler, 'saved_body_shambler') + {
    regions: { [part]: 1 for part in std.objectFields(shambler.regions) },
  }],
  actorOutfits: [{
    id: 'saved_body_clothed',
    worn: {
      torso: { item: 'jacket', condition: 0.6 },
      legs: { item: 'cargo_pants', condition: 0.7 },
      feet: { item: 'rubber_boots', condition: 0.8 },
    },
    carried: { kind: 'fixed', items: [{ item: 'bandage', condition: 0.6 }] },
  }],
  outfitMixes: [{ id: 'saved_body_clothed', entries: [{ outfit: 'saved_body_clothed', weight: 1 }] }],
  // Look-only shortcut: production decay takes days; the look must not require that wait.
  inventory: [inventory + { deadBodies: inventory.deadBodies + { capacity: 4, rotSimSeconds: 30 } }],
}
