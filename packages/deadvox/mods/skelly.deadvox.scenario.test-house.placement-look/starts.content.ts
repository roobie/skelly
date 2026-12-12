import { common, day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import placement from './placement.json' with { type: 'json' };

// The common kit already knows the construction recipes, so the by-eye look can drive the real kit's orders too;
// the fixture's own quick recipes let a browser stage finish a build without waiting on the kit's minutes.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'placementlook',
        site: 'testHousePlacementLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        recipes: [
          ...fixtureBase.recipes,
          ...placement.recipes.map((recipe) => recipe.id).filter((id) => !common.recipes.includes(id)),
        ],
        kit: [
          ...fixtureBase.kit,
          ...Array.from(
            { length: 3 },
            (_, i) =>
              ({
                id: `placement_planks_${i}`,
                item: 'wooden_plank',
                count: 6,
                destination: { kind: 'pile', pos: [-20 - i, 42, 32] },
              }) as const,
          ),
          { id: 'placement_nails', item: 'nails', count: 100, destination: { kind: 'pile', pos: [-20, 42, 32] } },
          { id: 'placement_hammer', item: 'hammer', destination: { kind: 'pile', pos: [-20, 42, 32] } },
          { id: 'placement_saw', item: 'hand_saw', destination: { kind: 'pile', pos: [-20, 42, 32] } },
        ],
      }),
    ),
  ],
};
