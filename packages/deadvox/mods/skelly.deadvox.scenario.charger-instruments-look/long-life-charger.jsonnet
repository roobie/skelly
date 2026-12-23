// The household charger with a cell that holds a hundred times a rechargeable AA's energy, so a charging job set up here
// is still running when a slow walkthrough reaches it; the real cell fills within minutes.
local household = import 'packages/mods/skelly.household-electrical/household-electrical-furniture.jsonnet';
local real = std.filter(function(piece) piece.id == 'battery_charger', household.furniture)[0];
local cell = 'charger_look_cell';
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [{
    id: cell, name: 'Long-life cell', category: 'battery', model: 'aa_battery', size: [1, 1], stack: 10,
    consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 720000000000 } },
  }],
  furniture: [real + { id: 'charger_look_charger', name: 'Battery charger', container+: { accepts: [cell] } }],
})
