// The cargo spaces look's fixture site: the military cargo truck with its empty factory space, and the light tactical
// vehicle beside it with a mixed load packed in its own, both facing away from the player.

const ground = 21;
// Facing north puts each nose along world +x, so the builds stand side by side along z with their tails to the player.
const parked = (blueprint: string, key: string, z: number, tank: string) => ({
  blueprint,
  placementKey: `cargoSpacesLook.${key}`,
  // Level with the open ground, so the player can stand right at a tail.
  position: [6, ground + 0.5, z],
  facing: 'n',
  // Fuelled, since an engine does not start on an empty tank.
  liquids: { [tank]: { liquid: 'diesel', volumeMicrolitres: 50_000_000 } },
  open: ['tailgate'],
});

export default {
  layouts: [
    {
      id: 'cargoSpacesLook',
      demo: true,
      // No authored markers, so the look goes to the builds and not to fighting.
      authoredMarkers: false,
      lootContext: { usage: [], tier: 'Tier1' },
      bounds: { x0: -12, z0: -16, x1: 28, z1: 20 },
      ground,
      terrain: [],
      // A hardstand under the builds and the player keeps their ground flat.
      tracks: [
        {
          points: [
            [-4, 2],
            [18, 2],
          ],
          width: 14,
          surface: 'asphalt',
        },
      ],
      woodlands: [],
      buildings: [],
      vehicles: [
        parked('military_cargo_truck', 'militaryCargoTruck', 0, 'fuel_tank'),
        {
          ...parked('light_tactical_vehicle', 'lightTacticalVehicle', 4.5, 'fuel_tank'),
          // Under what two hands may lift, so the space comes off loaded.
          stock: {
            bed_cargo: [
              { item: 'car_battery' },
              { item: 'wrench' },
              { item: 'flashlight' },
              { item: 'bandage', count: 3 },
              { item: 'canned_beans' },
              { item: 'canned_beans' },
            ],
          },
        },
      ],
      actors: [],
      // At the truck's lowered tailgate, near enough that its cargo floor is in reach.
      player: { position: [0.5, ground + 0.5, 0], bearing: 90 },
    },
  ],
};
