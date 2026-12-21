(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  wearSlots: [{
    id: 'finger',
    label: 'Finger',
    attachmentFrames: ['right_hand'],
    inventory: { visibility: 'occupied', order: -1 },
    selfView: 'frame',
  }],
  items: [
    {
      id: 'strength_ring',
      name: 'Strength ring',
      category: 'clothing',
      buoyancy: 'metal',
      size: [1, 1],
      model: 'storage_ring',
      description: 'While worn, it makes its wearer stronger.',
      wearable: { slot: 'finger', encumbrance: 0 },
      modifiers: [{ attribute: 'strength', multiply: 1.5, while: 'worn' }],
    },
    {
      id: 'crystal_wand',
      name: 'Crystal wand',
      category: 'tool',
      buoyancy: 'mineral',
      size: [1, 2],
      model: 'crystal_socket_wand',
      description: 'Held by one who knows the spell, it casts magic missiles.',
      casting: { ability: (import 'magic-missile.libsonnet').ability.id },
    },
  ],
})
