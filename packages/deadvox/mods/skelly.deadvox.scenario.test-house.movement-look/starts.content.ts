import wearables from '../../../../packages/mods/skelly.wearables/wearables-items.json' with { type: 'json' };
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

const vest = wearables.items.find((row) => row.id === 'utility_vest');
if (!vest) {
  throw new Error('Missing utility_vest');
}

const timingVest = {
  ...vest,
  id: 'movement_timing_vest',
  name: 'Movement vest',
  modifiers: [
    { effect: 'movement.speed', multiply: 1.4, while: 'worn' },
    { effect: 'movement.jumpSpeed', multiply: 1.3, while: 'worn' },
  ],
};

export default {
  items: [timingVest],
  starts: [
    fixture({
      id: 'movementlook',
      site: 'testHouseMovementLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'movement_vest', item: timingVest.id, condition: 1, destination: { kind: 'worn' } },
      ],
    }),
  ],
};
