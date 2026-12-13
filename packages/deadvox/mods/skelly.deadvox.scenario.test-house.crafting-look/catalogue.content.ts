import type { InferInput } from 'valibot';
import type { ContentFileSchema, ItemDef } from '../../../engine/src/core/schema/files.ts';
import type { RecipeSchema } from '../../../engine/src/core/schema/recipes.ts';

export const fibre = 'craft_look_fibre';
export const wood = 'craft_look_wood';

const samples = Array.from({ length: 3072 }, (_, index) => {
  const i = index + 1;
  return { i, id: `craft_look_result_${i}` };
});
const root = 'craft_look';
const categoryCount = 24;
const tagCount = 16;
const category = (i: number) => `craft_look_category_${i}`;
const tag = (i: number) => `craft_look_tag_${i}`;

const material = (id: string, name: string, side: number): ItemDef => ({
  id,
  workInProgress: false,
  name,
  category: 'material',
  size: [side, side],
  weight: 1,
});

export default {
  items: [
    material(fibre, 'Fibre look', 1),
    material(wood, 'Wood look', 1),
    ...samples.map(({ i, id }) => material(id, `${String(i).padStart(4, '0')} Catalogue sample`, 2)),
  ],
  recipeCategories: [
    { id: root, label: 'Catalogue look', order: 0 },
    ...Array.from({ length: categoryCount }, (_, i) => ({
      id: category(i),
      label: `Branch ${i}`,
      parent: root,
      order: i,
    })),
  ],
  recipeTags: Array.from({ length: tagCount }, (_, i) => ({
    id: tag(i),
    label: `Tag ${i}`,
    searchTerms: [`facet ${i}`],
  })),
  recipes: [
    // World repair counts damage points, so the amount is a large share of the chair's durability: one repair lifts
    // the look's worn chair by a condition band.
    {
      id: 'craft_look_chair_repair',
      kind: 'repair',
      category: root,
      tags: [],
      searchTerms: [],
      result: { item: wood, count: 1 },
      repair: { entity: 'chair', skill: 'crafting', amount: 30, perSkill: 0 },
      timeGameMinutes: 5,
      skills: {},
      qualities: {},
      components: [
        [
          { item: wood, count: 2 },
          { item: fibre, count: 1 },
        ],
      ],
    },
    ...samples.map<InferInput<typeof RecipeSchema>>(({ i, id }) => ({
      id,
      category: category(i % categoryCount),
      tags: [tag(i % tagCount)],
      searchTerms: ['synthetic', `sample ${i}`],
      result: { item: id, count: 1 },
      timeGameMinutes: 1,
      skills: {},
      qualities: i === 2 ? { opening: 5 } : {},
      components: [
        [
          { item: fibre, count: 1 },
          { item: wood, count: 1 },
        ],
        [{ item: fibre, count: 1 }],
        [{ liquid: 'lamp_fuel', volumeMicrolitres: 10_000 }],
      ],
    })),
  ],
} satisfies InferInput<typeof ContentFileSchema>;
