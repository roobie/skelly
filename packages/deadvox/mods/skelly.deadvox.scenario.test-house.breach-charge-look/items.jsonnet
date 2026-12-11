local items = (import 'packages/mods/skelly.explosives/explosives-items.jsonnet').items;
local charge = { [item.id]: item for item in items }.breach_charge;
local crate = { [piece.id]: piece for piece in (import 'packages/mods/skelly.structures/structures-furniture.jsonnet').furniture }.crate;
local shambler = (import '../skelly.deadvox.actors/enemies.jsonnet').actors[0];
{
  items: [
    charge + { id: 'breach_charge_quick_look', name: 'Breach charge (short fuse)', explosive+: { fuseSimSeconds: 3 } },
    charge + { id: 'breach_charge_save_look', name: 'Breach charge (save check)', explosive+: { fuseSimSeconds: 30 } },
  ],
  furniture: [crate + { id: 'breach_charge_look_crate', massKg: 10 }],
  actors: [shambler + { agent+: { sight: 0.01, nightSight: 0.01, hearing: 0 } }],
}
