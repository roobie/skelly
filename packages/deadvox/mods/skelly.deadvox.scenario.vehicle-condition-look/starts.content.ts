import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the player's back the tools are in reach at every car, and both hands are free for a shaft or a wheel.
const inPack = { kind: 'pocket', parent: 'pack', pocket: 0 } as const;

// Not debug-only: the faults are judged as a player meets them, with debug off.
const { debugOnly: _, ...start } = notSiteDefault(
  fixture({
    id: 'vehicleconditionlook',
    site: 'vehicleConditionLook',
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    kit: [
      ...fixtureBase.kit,
      { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
      { id: 'wrench', item: 'wrench', destination: inPack },
      { id: 'jack', item: 'scissor_jack', destination: inPack },
    ],
  }),
);

export default { starts: [start] };
