import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

const lying = (id: string, item: string, x: number, z: number) =>
  ({ id, item, destination: { kind: 'pile', pos: [x, 43, z] } }) as const;
// On the player's back the tools are in reach wherever they stand about a car.
const inPack = { kind: 'pocket', parent: 'pack', pocket: 0 } as const;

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
          { id: 'pack', item: 'school_backpack', destination: { kind: 'worn' } },
          { id: 'wrench', item: 'wrench', destination: inPack },
          { id: 'jack', item: 'scissor_jack', destination: inPack },
          // Beside the hatchback that lacks its wheels: four that fit it, one to a cell since a pile holds few.
          ...[-10, -9, -8, -7].map((z, i) => lying(`wheel${i}`, 'wheel_205_55r16_steel', -32, z)),
          // Beside the saloon that lacks its battery.
          lying('battery', 'car_battery', -14, -8),
        ],
      }),
    ),
  ],
};
