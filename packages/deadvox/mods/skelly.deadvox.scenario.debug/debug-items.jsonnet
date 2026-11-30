// The debug-start kit has no scarcity row, recipe or loot reference: this opt-in pack is its only source.
local containers = (import 'packages/mods/skelly.containers/containers-items.jsonnet').items;
local item(rows, id) = std.filter(function(row) row.id == id, rows)[0];
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    item(containers, 'hiking_backpack') + {
      id: 'bag_of_holding',
      name: 'Bag of holding',
      debugStartKit: true,
      container: {
        stockpile: true,
        maxMassGrams: 1000000,
        pockets: [{ name: 'holding', layout: 'pile', handlingSimSeconds: 1.5 }],
      },
    },
  ],
})
