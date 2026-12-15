import { common, day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The kit's recipes already include the crowbar repair, which stays out of the default Crafting list because no
// crowbar stands in reach, and the sharpening recipes, which start from a held blade. The plank repair is a terrain
// repair with no player-facing start, so the view shows its knowledge row only. All three show in the crafting tab's all-known view
// (`packages/deadvox/DESIGN.md`, "Repair ceiling").
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'allknownlook',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        recipes: [...common.recipes, 'repair_planks'],
      }),
    ),
  ],
};
