import type { StartKitEntry } from './reentry.ts';
import { day, fixture, fixtureBase, fromLayouts } from './start-kit.ts';

export const boardingBat: StartKitEntry = {
  id: 'bat',
  item: 'baseball_bat',
  condition: 1,
  destination: { kind: 'hand', role: 'dominant' },
};

export function buildingLookStarts(
  layouts: Parameters<typeof fromLayouts>[0],
  extraKit: readonly StartKitEntry[] = [],
) {
  return fromLayouts(layouts).map(({ id, site }) =>
    fixture({ id, site, startTimeGameTimeOfDay: day.noonGameTimeOfDay, kit: [...fixtureBase.kit, ...extraKit] }),
  );
}
