local actors = (import '../skelly.deadvox.actors/enemies.jsonnet').actors;
local shambler = [actor for actor in actors if actor.id == 'shambler'][0];
local horde = [actor for actor in actors if actor.id == 'medic_shambler'][0];
local inventory = (import 'packages/mods/skelly.inventory/inventory.jsonnet').inventory[0];
{
  actors: [
    shambler + {
      capability: ['settlementWanderer'],
      agent:: null,
      regions: { [part]: 1 for part in std.objectFields(shambler.regions) },
    },
    // Retained layouts still need an agent-bearing horde provider.
    horde + { capability: ['settlementHorde'] },
  ],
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
