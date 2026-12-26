// The vehicle yard look's fixture site: the classic 4×4 and the military cargo truck parked side by side in front of
// the player, a second 4×4 standing open to show its seats, a saloon and an armoured carrier for walking up to their
// slanted shapes, a hatchback to give the saloon the wheel it lacks, and the military supply depot and vehicle shed
// behind them, whose plans hold the cargo truck's wreck.
import { sites } from '../skelly.deadvox.work-sites/military.ts';

const ground = 21;
// Sizes are in blocks, two to the metre.
const metres = (blocks: number) => Math.ceil(blocks / 2);
const sizeOf = (id: string): number[] => {
  const site = sites.find((candidate) => candidate.assembly.id === id);
  if (site === undefined) {
    throw new Error(`no ${id}`);
  }
  return site.assembly.size;
};
const depot = sizeOf('military_supply_depot');
const shed = sizeOf('military_vehicle_shed');
// Facing north puts each nose along world +x, so the builds stand side by side along z.
// Every build is fuelled, since an engine does not start on an empty tank.
const fuel = (liquid: string, litres: number, tank = 'fuel_tank') => ({
  [tank]: { liquid, volumeMicrolitres: litres * 1_000_000 },
});
const gasoline = fuel('gasoline', 30);
const parked = (blueprint: string, key: string, z: number, liquids: ReturnType<typeof fuel>, open: string[] = []) => ({
  blueprint,
  placementKey: `vehicleYardLook.${key}`,
  position: [6, ground, z],
  facing: 'n',
  liquids,
  ...(open.length > 0 ? { open } : {}),
});
const sitesX = 20;
// The donor's wheels read as used but sound: worth taking, and still not the saloon's factory ones by the dot beside
// each.
const donorWheelWear = Object.fromEntries(
  ['front_wheel_near', 'front_wheel_far', 'rear_wheel_near', 'rear_wheel_far'].map((wheel) => [wheel, 0.35]),
);

export default {
  layouts: [
    {
      id: 'vehicleYardLook',
      demo: true,
      // No authored markers, so the look goes to the builds and the plans, not to fighting.
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: {
        x0: -12,
        z0: -20,
        x1: sitesX + metres(Math.max(depot[0]!, shed[0]!)) + 12,
        z1: metres(depot[2]!) + metres(shed[2]!) + 12,
      },
      ground,
      terrain: [],
      // A hardstand under the builds and the player keeps their ground flat.
      tracks: [
        {
          points: [
            [-4, 0.5],
            [sitesX - 2, 0.5],
          ],
          width: 14,
          surface: 'asphalt',
        },
        // The outer two builds stand beyond its edges.
        // Wide enough that a wheel taken off either car beside it lands on it.
        {
          points: [
            [2, -11],
            [14, -11],
          ],
          width: 10,
          surface: 'asphalt',
        },
        {
          points: [
            [2, 10],
            [14, 10],
          ],
          width: 6,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [
        { template: 'military_supply_depot', position: [sitesX, ground, -8], rotation: 0 },
        { template: 'military_vehicle_shed', position: [sitesX, ground, metres(depot[2]!) - 2], rotation: 0 },
      ],
      vehicles: [
        parked('classic_4x4', 'classic4x4', 0, gasoline),
        parked('classic_4x4', 'classic4x4Open', -4, gasoline, [
          'front_door_near',
          'front_door_far',
          'front_seat_near',
          'front_seat_back_far',
          'rear_squab',
          'tailgate_upper',
          'tailgate_lower',
        ]),
        parked('military_cargo_truck', 'militaryCargoTruck', 4.5, fuel('diesel', 100)),
        // Short the front wheel on the hatchback's side.
        { ...parked('saloon', 'saloon', -8.5, gasoline), removed: ['front_wheel_far'] },
        { ...parked('hatchback', 'hatchback', -12.5, gasoline), wear: donorWheelWear },
        parked('cv9040', 'cv9040', 10, fuel('diesel', 100, 'fuel_tank_near')),
      ],
      actors: [],
      // Behind the shut 4×4, off the builds' levelled lots, so the look link's drive view takes it.
      player: { position: [-6, ground + 0.5, 0.5], bearing: 90 },
    },
  ],
};
