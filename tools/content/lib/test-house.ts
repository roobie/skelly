import { day, fixture, fixtureBase } from './start-kit.ts';

// Found generators start off, so looks that need the house lit at night switch the generator on.
// A literal world-block origin is safe: start admission refuses the row if the shed moves. See
// `packages/deadvox/mods/skelly.deadvox.scenario.test-house/layouts-test-house.jsonnet`, `test_house_shed`.
export const shedGenerator = { furniture: 'fuel_generator', at: [-9, 42, -13] } as const;

// Matching lamps let the look compare the hand scene's light with the world's.
export const carriedLampStart = (
  id: string,
  site: string,
  time: string,
  floorLamp: readonly [number, number, number],
) =>
  fixture({
    id,
    site,
    startTimeGameTimeOfDay: time,
    kit: [
      ...fixtureBase.kit,
      { id: 'heldlamp', item: 'oil_lamp', lit: true, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'floorlamp', item: 'oil_lamp', lit: true, destination: { kind: 'pile', pos: floorLamp } },
    ],
  });

export const lookStripStart = (id: string, site: string) =>
  fixture({
    id,
    site,
    startTimeGameTimeOfDay: day.noonGameTimeOfDay,
    kit: [
      ...fixtureBase.kit,
      { id: 'sledgehammer', item: 'sledgehammer', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
      { id: 'backpack', item: 'hiking_backpack', condition: 1, destination: { kind: 'worn' } },
      {
        id: 'spare_sledgehammer',
        item: 'sledgehammer',
        condition: 1,
        destination: { kind: 'pocket', parent: 'backpack', pocket: 0 },
      },
      {
        id: 'spare_bandages',
        item: 'bandage',
        count: 4,
        destination: { kind: 'pocket', parent: 'backpack', pocket: 1 },
      },
    ],
  });
