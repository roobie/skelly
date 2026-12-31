import { common } from '../../../../tools/content/lib/start-kit.ts';

// Terrain benchmark start: carries ordinary clothing and provisions without a crafting catalogue.
const kit = common.kit.filter((entry) => entry.id !== 'matches');

export default {
  starts: [
    {
      ...common,
      id: 'forest',
      site: 'forest',
      kit,
      recipes: [],
      reentry: { ...common.reentry, kit, recipes: [] },
    },
  ],
};
