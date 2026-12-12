import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';
import parts from './housing-slots.json' with { type: 'json' };

// The spare fits the empty slot and the pocketed part fits none, so both checks start from the spawn; the casing and
// winding craft the core that is the spare for either module's failed core, the bat deals the final blow to the worn
// modules, and the screwdriver and the fixture's top skills meet the serviced module's core service.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'housingslotslook',
        site: 'testHouseHousingSlots',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        recipes: [...fixtureBase.recipes, ...parts.recipes.map((recipe) => recipe.id)],
        kit: [
          ...fixtureBase.kit,
          { id: 'bat', item: 'baseball_bat', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
          { id: 'spare', item: 'fixture_housing_spare', condition: 1, destination: { kind: 'hand', role: 'off' } },
          { id: 'odd', item: 'fixture_housing_odd_part', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
          {
            id: 'casing',
            item: 'fixture_plant_core_casing',
            condition: 1,
            destination: { kind: 'pocket', parent: 'jeans', pocket: 1 },
          },
          {
            id: 'winding',
            item: 'fixture_plant_core_winding',
            condition: 1,
            destination: { kind: 'pocket', parent: 'jeans', pocket: 3 },
          },
          {
            id: 'screwdriver',
            item: 'screwdriver',
            condition: 1,
            destination: { kind: 'pocket', parent: 'hoodie', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
