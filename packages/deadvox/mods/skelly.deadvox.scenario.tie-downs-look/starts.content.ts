import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// On the ground beside the player, so the hands stay free for a load. A pile holds two plates.
const laidOut = (
  [
    ['cargo_space', 1, 0, 'ties'],
    ['nylon_cord', 4, 0, 'cord'],
    ['adjustable_pliers', 1, 0, 'pliers'],
    ['mounting_plate', 2, -1, 'left_plate'],
    ['mounting_plate', 2, 1, 'right_plate'],
  ] as const
).flatMap(([item, count, beside, name]) =>
  Array.from({ length: count }, (_, at) => ({
    id: `${name}_${at}`,
    item,
    destination: { kind: 'pile', pos: [1, 43, beside] } as const,
  })),
);

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'tiedownslook',
        site: 'tieDownsLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [...fixtureBase.kit, ...laidOut],
      }),
    ),
  ],
};
