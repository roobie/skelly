import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the player's back the tools are in reach at every wheel, and both hands are free.
const inPack = { kind: 'pocket', parent: 'pack', pocket: 0 } as const;
// Beside the front quarter of the saloon that lacks its gearbox, off the path it drives out by.
const besideSaloon = { kind: 'pile', pos: [3, 42, -13] } as const;
const saloonKit = ['gearbox_transaxle', 'wrench', 'scissor_jack'].map(
  (item) => ({ id: `beside_${item}`, item, destination: besideSaloon }) as const,
);

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'enginestartslook',
        site: 'engineStartsLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
          { id: 'wrench', item: 'wrench', destination: inPack },
          { id: 'jack', item: 'scissor_jack', destination: inPack },
          ...saloonKit,
        ],
      }),
    ),
  ],
};
