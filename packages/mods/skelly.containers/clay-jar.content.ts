import { itemPack } from '../../../tools/content/lib/item-policy.ts';

// Water alone, so the first vessel made by hand is no way to carry or hoard fuel.
export default itemPack({
  items: [
    {
      id: 'clay_jar',
      name: 'Clay jar',
      category: 'misc',
      buoyancy: 'mineral',
      weight: 800,
      size: [2, 2],
      vessel: {
        capacityMicrolitres: 1_000_000,
        pour: { incrementMicrolitres: 100_000, microlitresPerSimSecond: 500_000 },
        accepts: ['water'],
        initialContents: { kind: 'empty' },
      },
    },
  ],
});
