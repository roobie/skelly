// A dense block that only makes a pack heavy, so a load is prepacked rather than gathered item by item.
(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    { id: 'climbing_ballast', name: 'Ballast block', category: 'tool', size: [2, 2], weight: 10000 },
  ],
})
