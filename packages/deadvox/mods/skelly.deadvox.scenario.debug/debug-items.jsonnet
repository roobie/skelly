// The debug-start kit has no scarcity row, recipe or loot reference: this opt-in pack is its only source.
local onTorso(model) = [{ model: model, overTorso: { jacket: model + '_jacket' }, frame: 'torso', pivot: [0, 0, 0], at: [0, 0, 0], turn: [0, 0, 0] }];
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    {
      id: 'bag_of_holding',
      name: 'Bag of holding',
      category: 'bag',
      model: 'hiking_backpack',
      figureModels: onTorso('hiking_backpack_worn'),
      size: [4, 5],
      wearable: { slot: 'back', encumbrance: 12 },
      debugStartKit: true,
      container: {
        stockpile: true,
        maxMassGrams: 1000000,
        pockets: [{ name: 'holding', layout: 'pile', handlingSimSeconds: 1.5 }],
      },
    },
  ],
})
