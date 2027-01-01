import { itemPack } from '../../../tools/content/lib/item-policy.ts';

// Plain weights and shapes: every model on hand would force a mass of its own.
export default itemPack({
  items: [
    {
      id: 'clay',
      name: 'Clay',
      category: 'material',
      buoyancy: 'mineral',
      weight: 1000,
      size: [1, 1],
      stack: 6,
    },
    // Lighter and handier than the logs it is fired from, never more fuel than they were.
    {
      id: 'charcoal',
      name: 'Charcoal',
      category: 'material',
      buoyancy: 'wood',
      weight: 1000,
      size: [1, 1],
      stack: 6,
      fuel: { kind: 'charcoal', burnTimeGameMinutes: 60 },
    },
  ],
});
