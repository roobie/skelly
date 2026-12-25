import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// A wrench and a jack beside each car, in reach of its wheels and off the ground it lies on. Cells, two to the metre.
const beside = (car: string, [x, y, z]: [number, number, number]) =>
  ['wrench', 'scissor_jack'].map(
    (item) => ({ id: `${car}_${item}`, item, destination: { kind: 'pile', pos: [x, y, z] } }) as const,
  );

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'bellylook',
        site: 'bellyLook',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
        kit: [
          ...fixtureBase.kit,
          ...beside('hatchback', [-1, 42, -4]),
          ...beside('truck', [-1, 42, 17]),
          ...beside('crown', [59, 48, -45]),
        ],
      }),
    ),
  ],
};
