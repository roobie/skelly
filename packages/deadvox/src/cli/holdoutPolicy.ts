// Product-specific Holdout floor and zero-book guarantee policy (ADR 0017).
// Keeps product item, furniture, block, and skill IDs out of the generic engine policy checks.

import type { GuaranteePolicy } from '@skelly/engine/content';

export const HOLDOUT_GUARANTEE_POLICY: GuaranteePolicy = {
  floor: [
    {
      id: 'holdout-floor-sawing',
      kind: 'usableItem',
      item: 'hand_saw',
      quality: 'sawing',
      level: 1,
    },
    {
      id: 'holdout-floor-hammering',
      kind: 'quality',
      quality: 'hammering',
      level: 1,
    },
    {
      id: 'holdout-floor-plank',
      kind: 'plankYield',
      yieldItem: 'wooden_plank',
    },
    {
      id: 'holdout-floor-workbench',
      kind: 'craftedWithRetained',
      stationId: 'workbench',
      requiredStationQuality: 'clamping',
      retainedItem: 'hand_saw',
    },
  ],
  mandatoryMilestones: [
    {
      id: 'zero-book-witness-cordage',
      kind: 'craftedItem',
      item: 'rope',
    },
    {
      id: 'zero-book-witness-light',
      kind: 'craftedWithCapability',
      itemField: 'light',
    },
    {
      id: 'zero-book-witness-plank-wall',
      kind: 'craftedBlock',
      block: 'plank_wall',
    },
    {
      id: 'zero-book-witness-repair-kit',
      kind: 'craftedItem',
      item: 'repair_kit',
    },
    {
      id: 'zero-book-witness-workbench',
      kind: 'independentStation',
      stationId: 'workbench',
      requiredStationQuality: 'clamping',
    },
    {
      id: 'zero-book-witness-crafting-skill',
      kind: 'skillLevel',
      skill: 'crafting',
      level: 1,
    },
    {
      id: 'zero-book-witness-mechanics-skill',
      kind: 'skillLevel',
      skill: 'mechanics',
      level: 2,
    },
    {
      id: 'zero-book-witness-power-part',
      kind: 'powerParts',
    },
    {
      id: 'zero-book-witness-machine',
      kind: 'poweredMachine',
    },
  ],
  stages: [0, 1, 2, 3],
};
