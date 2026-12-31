// The tie-downs look's fixture site: a military cargo truck with its factory space off, so its bed's floor is free to
// mark out, and the crane truck beside it with its places for load plates empty, both facing away from the player.

const ground = 21;
// Facing north puts each nose along world +x, so the builds stand side by side along z with their tails to the player.
const parked = (blueprint: string, key: string, z: number) => ({
  blueprint,
  placementKey: `tieDownsLook.${key}`,
  // Level with the open ground, so the player can stand right at a tail.
  position: [6, ground + 0.5, z],
  facing: 'n',
});

export default {
  layouts: [
    {
      id: 'tieDownsLook',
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
        { ...parked('military_cargo_truck', 'militaryCargoTruck', 0), open: ['tailgate'], removed: ['bed_cargo'] },
        parked('hoist', 'crane', 4.5),
      ],
      actors: [],
      // At the truck's lowered tailgate, near enough that its bed's floor is in reach.
      player: { position: [0.5, ground + 0.5, 0], bearing: 90 },
    },
  ],
};
