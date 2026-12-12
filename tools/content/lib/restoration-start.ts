import restoration from '../../../packages/deadvox/mods/skelly.deadvox.scenario.holdout.restoration/restoration.json' with {
  type: 'json',
};
import type { StartKitEntry } from './reentry.ts';
import { day, fixture, fixtureBase, notSiteDefault } from './start-kit.ts';

export const restorationStart = (id: string, carried: readonly StartKitEntry[]) =>
  notSiteDefault(
    fixture({
      id,
      site: restoration.scenarios[0]!.id,
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [...fixtureBase.kit, ...carried],
    }),
  );
