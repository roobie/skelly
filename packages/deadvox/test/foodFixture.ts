import type { ItemDef, Registry } from '@skelly/engine/content';
import { foodMillisecondsAt, projectFoodExposure } from '@skelly/engine/internal/core/food.ts';
import { gameSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
import type { Item } from '@skelly/engine/inventory';

export const fixtureFood: ItemDef = {
  id: 'fixture_food',
  name: 'Fixture food',
  category: 'food',
  weight: 1,
  size: [1, 1],
  stack: 10,
  workInProgress: false,
  food: {
    calories: 10,
    water: 2,
    consumeSimSeconds: simSeconds(1),
    rotsAfterGameHours: gameSeconds(20),
    goingOffFraction: 0.5,
    poisonHealth: 3,
  },
};

export const foodFixtureRegistry = (base: Registry): Registry => ({
  ...base,
  items: new Map(base.items)
    .set(fixtureFood.id, fixtureFood)
    .set('fixture_wrapped', {
      ...fixtureFood,
      id: 'fixture_wrapped',
      unpack: { item: fixtureFood.id, count: 2, simSeconds: simSeconds(1), qualities: {} },
    })
    .set('fixture_keeps', {
      ...fixtureFood,
      id: 'fixture_keeps',
      food: { calories: 2, water: 1, consumeSimSeconds: simSeconds(1) },
    })
    .set('fixture_sealed', {
      ...fixtureFood,
      id: 'fixture_sealed',
      food: undefined,
      unpack: { item: 'fixture_full', count: 1, simSeconds: simSeconds(1), qualities: {}, inPlace: true },
    })
    .set('fixture_empty', { ...fixtureFood, id: 'fixture_empty', food: undefined })
    .set('fixture_full', {
      ...fixtureFood,
      id: 'fixture_full',
      food: undefined,
      serving: { food: fixtureFood.id, empty: 'fixture_empty' },
    }),
});

/** An item's exposure at a calendar time, aging at the usual rate since it was last settled. */
export const agedTo = (item: Item, calendar: number) =>
  item.foodExposure && projectFoodExposure(item.foodExposure, foodMillisecondsAt(calendar));
