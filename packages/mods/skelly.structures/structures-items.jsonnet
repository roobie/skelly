(import 'tools/jsonnet/lib/item-policy.libsonnet').itemPack({
  items: [
    {
      id: 'hinge_set',
      name: 'Small hinge set',
      category: 'material',
      buoyancy: 'metal',
      size: [2, 1],
      model: 'hinge_set',
      salvageTimeGameMinutes: 5,
      salvage: [{ item: 'scrap_steel', count: 1 }, { item: 'fastener_pack', count: 1 }],
    },
  ],
})
