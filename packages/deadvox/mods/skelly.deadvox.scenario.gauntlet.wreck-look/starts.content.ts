import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Beside the hatchback that lacks its wheels: four that fit it, one to a cell since a pile holds few, and the tools.
const beside = (id: string, item: string, z: number) =>
  ({ id, item, destination: { kind: 'pile', pos: [-31, 42, z] } }) as const;

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'gauntletwrecklook',
        site: 'gauntletStreetWrecks',
        // The wrecks are drawn from the seed, so it is fixed to keep them as the layout chose them.
        seed: 7,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // Less ground to mesh and stream, so the look loads quickly.
        viewRadiusM: 64,
        kit: [
          ...fixtureBase.kit,
          ...[-12, -10, -8, -6].map((z, i) => beside(`wheel${i}`, 'wheel_205_55r16_steel', z)),
          beside('jack', 'scissor_jack', -4),
          beside('wrench', 'wrench', -2),
        ],
      }),
    ),
  ],
};
