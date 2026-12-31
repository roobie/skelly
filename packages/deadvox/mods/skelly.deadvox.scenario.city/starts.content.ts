import { common } from '../../../../tools/content/lib/start-kit.ts';

// Stress-test city benchmark start: carries ordinary clothing and provisions without a crafting catalogue.
const kit = common.kit.filter((entry) => entry.id !== 'matches');

export default {
  starts: [
    {
      ...common,
      id: 'city',
      site: 'city',
      kit,
      recipes: [],
      reentry: { ...common.reentry, kit, recipes: [] },
    },
  ],
};
