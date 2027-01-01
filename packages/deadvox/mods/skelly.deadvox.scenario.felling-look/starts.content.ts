import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The felling look; see `README.md` beside this file.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'fellinglook',
        site: 'fellingLook',
        seed: 13,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
          { id: 'saw', item: 'hand_saw', destination: { kind: 'pocket', parent: 'pack', pocket: 0 } },
          { id: 'food', item: 'canned_beans', count: 2, destination: { kind: 'pocket', parent: 'pack', pocket: 0 } },
          // Lies on the crown of the far young tree, so that tree is holding something up.
          { id: 'snagged', item: 'hiking_backpack', destination: { kind: 'pile', pos: [106, 53, 55] } },
        ],
      }),
    ),
  ],
};
