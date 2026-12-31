import { breaking } from '../../../tools/content/lib/furniture-breach.ts';
import { colliding } from '../../../tools/content/lib/furniture-shape.ts';
import { itemPack } from '../../../tools/content/lib/item-policy.ts';
import { reversibleFurniture, reversibleItem } from '../../../tools/content/lib/selective-composition.ts';

// Skill-rolled recovery share for Stage 1 timber workshop builds.
const timberRecoveryFractions = [0.5, 0.6, 0.7, 0.8, 0.9, 1] as const;

const doorBar = reversibleItem({
  item: {
    id: 'door_bar',
    name: 'Door bar',
    category: 'tool',
    buoyancy: 'wood',
    weight: 3000,
    size: [1, 6],
    twoHanded: true,
    description: 'A length of timber that drops across a shut door and bars it from the other side.',
    doorBar: { setSimSeconds: 3, liftSimSeconds: 2, look: { color: '#7a5532', thickness: 0.09 } },
  },
  recipe: {
    id: 'door_bar',
    category: 'fixtures',
    tags: ['wood', 'carpentry'],
    timeGameMinutes: 10,
    coreStage: 2,
    skillUnlock: { skill: 'crafting', level: 0 },
    skills: { crafting: 0 },
    qualities: { sawing: 1 },
    workstation: 'workbench',
  },
  fixedParts: [{ item: 'wooden_plank', count: 2 }],
  degradable: false,
  recovery: {
    timeGameMinutes: 5,
    skill: 'crafting',
    qualities: { hammering: 1 },
    fractions: timberRecoveryFractions,
    rounding: 'floor',
  },
});

const sawhorse = reversibleFurniture({
  furniture: {
    id: 'sawhorse',
    name: 'Sawhorse',
    size: [2, 2, 1],
    color: '#8f6b44',
    workstation: { id: 'sawhorse', qualities: { clamping: 1 }, workFactorBonus: 0.1 },
    shape: [
      { position: [0.05, 1.35, 0.3], size: [1.9, 0.2, 0.4] },
      { position: [0.15, 0, 0.12], size: [0.16, 1.35, 0.16] },
      { position: [0.15, 0, 0.72], size: [0.16, 1.35, 0.16] },
      { position: [1.69, 0, 0.12], size: [0.16, 1.35, 0.16] },
      { position: [1.69, 0, 0.72], size: [0.16, 1.35, 0.16] },
      { position: [0.15, 0.55, 0.28], size: [0.16, 0.12, 0.44] },
      { position: [1.69, 0.55, 0.28], size: [0.16, 0.12, 0.44] },
    ],
  },
  recipe: {
    id: 'build_sawhorse',
    category: 'fixtures',
    tags: ['wood', 'carpentry'],
    searchTerms: ['build', 'workshop'],
    placementReviewOrder: 'review-first',
    timeGameMinutes: 15,
    coreStage: 1,
    skillUnlock: { skill: 'crafting', level: 0 },
    skills: { crafting: 0 },
    qualities: { hammering: 1, sawing: 1 },
  },
  fixedParts: [
    { item: 'wooden_plank', count: 2 },
    { item: 'nails', count: 6, recoverable: 4 },
  ],
  degradable: true,
  recovery: {
    timeGameMinutes: 10,
    skill: 'crafting',
    qualities: { hammering: 1 },
    fractions: timberRecoveryFractions,
    rounding: 'floor',
  },
});

export default breaking(
  colliding(
    itemPack({
      items: [doorBar.item],
      furniture: [sawhorse.furniture],
      recipes: [doorBar.recipe, sawhorse.recipe],
    }),
  ),
);
