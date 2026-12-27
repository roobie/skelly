import { fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Blocks, two to the metre, on the hardstand at 21.5 m.
const pile = (x: number, z: number) => ({ kind: 'pile', pos: [x * 2, 43, z * 2] }) as const;

/** The condition that puts a part in each band, pristine first. */
const conditions = [1, 0.75, 0.45, 0.2, 0.05];
const bands = ['pristine', 'worn', 'damaged', 'badly', 'ruined'];

// One door, wheel and seat of each condition in front of the saloon of that condition; glass at both ends only.
const loose = conditions.flatMap((condition, index) => {
  const z = -14 + index * 6;
  return [
    { item: 'saloon_front_door', x: 12, z },
    { item: 'wheel_205_55r16', x: 12, z: z + 2 },
    { item: 'front_seat', x: 14, z },
    ...(index === 0 || index === 4 ? [{ item: 'saloon_windscreen', x: 14, z: z + 2 }] : []),
  ].map(({ item, x, z: at }) => ({
    id: `${item}_${bands[index]}`,
    item,
    condition,
    destination: pile(x, at),
  }));
});

// Beside the player: small spares, a factory-clean door, a part worn to nothing and the tools for work on the car
// there.
const nearby = [
  ...[1, 0.2, 0.05].map((condition, index) => ({
    id: `headlamp_${index}`,
    item: 'car_headlamp',
    condition,
    destination: pile(18, -4),
  })),
  { id: 'clean_door', item: 'saloon_front_door', condition: 1, destination: pile(19, -6) },
  // The same part and condition as the badly damaged one in the row.
  { id: 'twin_door', item: 'saloon_front_door', condition: 0.2, destination: pile(17, -6) },
  { id: 'spent_seat', item: 'front_seat', condition: 0, destination: pile(17, -4) },
  { id: 'wrench', item: 'wrench', condition: 1, destination: pile(21, -1) },
  { id: 'jack', item: 'scissor_jack', condition: 1, destination: pile(21, -1) },
];

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'partwearlook',
        site: 'partWearLook',
        // Mid-morning: the sun lights the row's east sides and leaves the west sides in shade.
        startTimeGameTimeOfDay: '09:00',
        kit: [
          ...fixtureBase.kit,
          ...loose,
          ...nearby,
          {
            // A spare light enough to throw.
            id: 'spare_lamp',
            item: 'car_headlamp',
            condition: 0.2,
            destination: { kind: 'hand', role: 'dominant' },
          },
        ],
      }),
    ),
  ],
};
